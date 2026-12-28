import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ORCHESTRATOR_SETTINGS,
  floatToPcm16,
  REALTIME_SEND_TOOL,
  VOICE_SAMPLE_RATE,
  type OrchestratorEvent,
  type OrchestratorRealtimeProvider,
  type OrchestratorSettings,
  type RealtimeVoiceEvent,
  type VoiceEvent,
} from '@oide/protocol';
import { allowListEnv } from '@oide/agent-core';
import { MemorySecretStore, secretKeys } from '@oide/store';
import { ConfirmationService } from '../../services/orchestrator-approvals.js';
import type { Transcriber } from '../sherpa.js';
import { VoiceInService } from '../voice-in.js';
import { startFakeRealtimeServer, type FakeConnection, type FakeRealtimeServer } from './fake-realtime-server.fixtures.js';
import { RealtimeVoiceService, type RealtimeLink } from './realtime-voice.js';

/**
 * The cloud realtime voice (ADR 0059 Decision 10, wiki realtime-voice.md) against a fake provider on localhost: the
 * real WebSocket client, the real wire formats, no network.
 */

const KEY = 'sk-test-realtime-0123456789abcdef';
const GEMINI_KEY = 'AIza-test-realtime-0123456789';

let server: FakeRealtimeServer;
beforeEach(async () => {
  server = await startFakeRealtimeServer();
  server.validKeys.add(KEY);
  server.validKeys.add(GEMINI_KEY);
});
afterEach(async () => {
  await server.close();
});

/** A 100 ms chunk of loud audio (speech, for the local VAD) or quiet. */
const loud = (ms = 100) => new Float32Array((VOICE_SAMPLE_RATE * ms) / 1000).map((_, i) => 0.3 * Math.sin(i / 3));
const quiet = (ms = 100) => new Float32Array((VOICE_SAMPLE_RATE * ms) / 1000);
const pcm = (a: Float32Array) => Buffer.from(floatToPcm16(a)).toString('base64');
const tick = () => new Promise((r) => setTimeout(r, 15));

function setup(o: { provider?: OrchestratorRealtimeProvider; key?: string | null; settings?: Partial<OrchestratorSettings>; endpoint?: { ws: string; http: string }; paused?: () => boolean } = {}) {
  const provider = o.provider ?? 'openai-realtime';
  const secrets = new MemorySecretStore();
  const key = o.key === undefined ? (provider === 'openai-realtime' ? KEY : GEMINI_KEY) : o.key;
  if (key) secrets.set(secretKeys.realtimeVoice(provider), key);
  const get = vi.spyOn(secrets, 'get');
  const emitted: RealtimeVoiceEvent[] = [];
  const voiceEvents: VoiceEvent[] = [];
  const logs: unknown[][] = [];
  const tracked: unknown[] = [];
  const spoken: string[] = [];
  const heard: string[] = [];
  const send = vi.fn(async (_text: string) => {});
  const confirmEvents: OrchestratorEvent[] = [];
  const confirmations = new ConfirmationService({ emit: (e) => confirmEvents.push(e), seconds: () => 15, hasWindow: () => true });
  const settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, voiceMode: provider, ...o.settings };
  const service = new RealtimeVoiceService({
    settings: () => settings,
    secrets,
    send,
    orchestratorBusy: () => false,
    ...(o.paused ? { paused: o.paused } : {}),
    emit: (e) => {
      emitted.push(e);
      if (e.kind === 'speak-locally') spoken.push(e.text);
    },
    voiceEvent: (e) => voiceEvents.push(e),
    heard: (t) => {
      heard.push(t);
      confirmations.hear(t);
    },
    track: (p) => tracked.push(p),
    log: (...a) => logs.push(a),
    endpoints: { [provider]: o.endpoint ?? server.endpoint },
  });
  const link = { fallback: vi.fn<RealtimeLink['fallback']>(), ended: vi.fn<RealtimeLink['ended']>() };
  /** Everything oIDE produced that is not the wire to the provider: none of it may hold the key. */
  const everythingButTheWire = () => JSON.stringify({ emitted, voiceEvents, logs, tracked, spoken, heard, confirmEvents, sent: send.mock.calls });
  return { service, secrets, get, emitted, voiceEvents, logs, tracked, spoken, heard, send, confirmations, confirmEvents, link, settings, everythingButTheWire };
}

/** Open a session and answer the setup like the provider does; resolves with the server's side of the connection. */
async function connected(t: ReturnType<typeof setup>, provider: OrchestratorRealtimeProvider = 'openai-realtime'): Promise<FakeConnection> {
  t.service.open('v1', t.link);
  const conn = await server.waitFor(() => server.connections.find((c) => c.received.length > 0));
  conn.send(provider === 'openai-realtime' ? { type: 'session.updated', session: {} } : { setupComplete: {} });
  await server.waitFor(() => t.emitted.some((e) => e.kind === 'connection' && e.state === 'open'));
  return conn;
}

describe('RealtimeVoiceService: OpenAI Realtime', () => {
  it('offers exactly one tool, orchestrator_send, and nothing else of oIDE; the key goes only in the handshake', async () => {
    const t = setup();
    const conn = await connected(t);
    const update = conn.received[0] as { type: string; session: { tools: Array<{ name: string }>; instructions: string } };
    expect(update.type).toBe('session.update');
    expect(update.session.tools.map((x) => x.name)).toEqual([REALTIME_SEND_TOOL]);
    expect(update.session.instructions).toMatch(/only tool is `orchestrator_send`/);
    // The key travels in the subprotocol of the upgrade, and in no message.
    expect(conn.protocols).toContain(`openai-insecure-api-key.${KEY}`);
    expect(JSON.stringify(conn.received)).not.toContain(KEY);
    expect(conn.url).toContain('model=gpt-realtime');
  });

  it('hands the text of orchestrator_send to the orchestrator and answers the call', async () => {
    const t = setup();
    const conn = await connected(t);
    conn.send({ type: 'response.created' });
    conn.send({ type: 'response.function_call_arguments.done', call_id: 'call_1', name: REALTIME_SEND_TOOL, arguments: JSON.stringify({ text: 'Create a design for the login page.' }) });
    await server.waitFor(() => t.send.mock.calls.length > 0);
    expect(t.send).toHaveBeenCalledWith('Create a design for the login page.');
    const output = await server.waitFor(() => conn.received.find((m) => (m.item as { type?: string } | undefined)?.type === 'function_call_output'));
    expect(output).toMatchObject({ type: 'conversation.item.create', item: { call_id: 'call_1' } });
    // A response is asked for only once the running one is done (OpenAI refuses two at once).
    expect(conn.received.some((m) => m.type === 'response.create')).toBe(false);
    conn.send({ type: 'response.done' });
    await server.waitFor(() => conn.received.some((m) => m.type === 'response.create'));
  });

  it('refuses any other tool name without acting', async () => {
    const t = setup();
    const conn = await connected(t);
    conn.send({ type: 'response.function_call_arguments.done', call_id: 'call_2', name: 'oide_invoke', arguments: JSON.stringify({ command: 'agents.stopAll' }) });
    const output = await server.waitFor(() => conn.received.find((m) => (m.item as { type?: string } | undefined)?.type === 'function_call_output'));
    expect(JSON.stringify(output)).toMatch(/Unknown tool/);
    expect(t.send).not.toHaveBeenCalled();
  });

  it('a spoken "stop" in the input transcript cancels a running countdown, in oIDE, with no model turn', async () => {
    const t = setup();
    const conn = await connected(t);
    const outcome = t.confirmations.confirm({ for: 'command', label: 'Merge the login branch' });
    conn.send({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'item_1', delta: 'Stop' });
    await expect(outcome).resolves.toBe('cancelled');
    expect(t.heard).toEqual(['Stop']);
    expect(t.send).not.toHaveBeenCalled();
    expect(t.voiceEvents).toContainEqual({ kind: 'partial', text: 'Stop' });
  });

  it("speaks the orchestrator's replies through the model while connected, and plays its voice", async () => {
    const t = setup();
    const conn = await connected(t);
    expect(t.service.relay('The login design is ready.')).toBe(true);
    const item = await server.waitFor(() => conn.received.find((m) => m.type === 'conversation.item.create'));
    expect(JSON.stringify(item)).toContain('The login design is ready.');
    await server.waitFor(() => conn.received.some((m) => m.type === 'response.create'));
    conn.send({ type: 'response.output_audio.delta', delta: pcm(loud()) });
    await server.waitFor(() => t.emitted.some((e) => e.kind === 'audio'));
    expect(t.emitted.find((e) => e.kind === 'audio')).toMatchObject({ rate: 24_000 });
  });

  it('relay takes a reply only once the connection is ready; a reply it took but never said is said with local voice', async () => {
    const t = setup();
    t.service.open('v1', t.link);
    // Still connecting: local voice says it.
    expect(t.service.relay('An earlier reply.')).toBe(false);
    const conn = await server.waitFor(() => server.connections.find((c) => c.received.length > 0));
    conn.send({ type: 'session.updated' });
    await server.waitFor(() => t.emitted.some((e) => e.kind === 'connection' && e.state === 'open'));
    // The model is still speaking: the reply waits behind its response, then the connection breaks.
    conn.send({ type: 'response.created' });
    await tick();
    expect(t.service.relay('The board is open.')).toBe(true);
    conn.close(1011, 'server error');
    await server.waitFor(() => t.spoken.includes('The board is open.'));
  });

  it("hands the model a reply without oIDE's internal ids, and says it without them with local voice too", async () => {
    const t = setup();
    const conn = await connected(t);
    expect(t.service.relay('Approved the sign-in card (c_mebex13qc1), 1 of 20. Agent agt-dd46ee21-3637-4d03-9384-5d8d8b4ad229 is on it.')).toBe(true);
    const item = await server.waitFor(() => conn.received.find((m) => m.type === 'conversation.item.create'));
    expect(JSON.stringify(item)).toContain('Approved the sign-in card, 1 of 20. Agent is on it.');
    expect(JSON.stringify(conn.received)).not.toMatch(/c_mebex13qc1|agt-|dd46ee21/);
    // Nothing but an id: nothing to say.
    expect(t.service.relay('45255dff-70ef-474f-a289-24a0266cdf70')).toBe(false);

    conn.send({ type: 'response.created' });
    await tick();
    expect(t.service.relay('The board 45255dff-70ef-474f-a289-24a0266cdf70 is open.')).toBe(true);
    conn.close(1011, 'server error');
    await server.waitFor(() => t.spoken.includes('The board is open.'));
  });

  it('Esc twice (closeAll) drops what it had not said yet: the person asked for quiet', async () => {
    const t = setup();
    const conn = await connected(t);
    conn.send({ type: 'response.created' });
    await tick();
    expect(t.service.relay('A long answer.')).toBe(true);
    t.service.closeAll();
    expect(t.spoken).toEqual([]);
    expect(t.emitted).toContainEqual({ kind: 'audio-stop' });
  });

  it('barge-in: the provider hearing the person stops playback in the window', async () => {
    const t = setup();
    const conn = await connected(t);
    conn.send({ type: 'input_audio_buffer.speech_started' });
    await server.waitFor(() => t.emitted.some((e) => e.kind === 'audio-stop'));
  });

  describe('while notifications are paused (Do not disturb)', () => {
    it('plays nothing and hands the model no reply, and a request from the person still reaches the orchestrator', async () => {
      let paused = true;
      const t = setup({ paused: () => paused });
      const conn = await connected(t);
      expect(t.service.relay('The login design is ready.')).toBe(false);
      conn.send({ type: 'response.created' });
      conn.send({ type: 'response.output_audio.delta', delta: pcm(loud()) });
      conn.send({ type: 'response.function_call_arguments.done', call_id: 'call_1', name: REALTIME_SEND_TOOL, arguments: JSON.stringify({ text: 'Open the board.' }) });
      conn.send({ type: 'response.done' });
      await server.waitFor(() => t.send.mock.calls.length > 0);
      expect(t.send).toHaveBeenCalledWith('Open the board.');
      // The call is still answered, so the model is ready for the person's next words.
      await server.waitFor(() => conn.received.some((m) => m.type === 'response.create'));
      expect(t.emitted.some((e) => e.kind === 'audio' || e.kind === 'speak-locally')).toBe(false);
      expect(JSON.stringify(conn.received)).not.toContain('The login design is ready.');

      // The pause ran out: replies are said again.
      paused = false;
      expect(t.service.relay('The board is open.')).toBe(true);
      conn.send({ type: 'response.output_audio.delta', delta: pcm(loud()) });
      await server.waitFor(() => t.emitted.some((e) => e.kind === 'audio'));
    });

    it('starting one sends audio-stop and drops the replies that wait; the connection stays open', async () => {
      let paused = false;
      const t = setup({ paused: () => paused });
      const conn = await connected(t);
      conn.send({ type: 'response.created' });
      await tick();
      expect(t.service.relay('A long answer.')).toBe(true);
      t.service.ask('Open the board.', () => undefined);
      paused = true;
      t.service.pause();
      expect(t.emitted.at(-1)).toEqual({ kind: 'audio-stop' });
      expect(t.service.active).toBe(true);
      conn.send({ type: 'response.done' });
      // The person's own words still go to the model; the reply does not, also not with local voice later.
      await server.waitFor(() => JSON.stringify(conn.received).includes('Open the board.'));
      expect(JSON.stringify(conn.received)).not.toContain('A long answer.');
      conn.close(1011, 'server error');
      await server.waitFor(() => !t.service.active);
      expect(t.spoken).toEqual([]);
    });

    it('a fallback still shows its toast and hands the audio back, with no spoken line', async () => {
      const t = setup({ key: null, paused: () => true });
      t.service.open('v1', t.link, [loud()]);
      expect(t.link.fallback).toHaveBeenCalledWith([expect.any(Float32Array)], 'missing-key');
      expect(t.emitted).toEqual([{ kind: 'fallback', provider: 'openai-realtime', reason: 'missing-key' }]);
    });
  });

  it('streams audio once ready (16 kHz in, 24 kHz to OpenAI) and closes the turn when the person stops', async () => {
    const t = setup();
    t.service.open('v1', t.link);
    // Audio while connecting is held, then sent.
    t.service.audio('v1', loud());
    const conn = await server.waitFor(() => server.connections.find((c) => c.received.length > 0));
    conn.send({ type: 'session.updated' });
    const appended = await server.waitFor(() => conn.received.find((m) => m.type === 'input_audio_buffer.append'));
    expect(Buffer.from(String(appended.audio), 'base64').length).toBe(((VOICE_SAMPLE_RATE * 0.1 * 24) / 16) * 2);
    t.service.close('v1', false);
    expect(t.link.ended).toHaveBeenCalled();
    expect(t.service.active).toBe(true);
    // Esc twice: the connection closes at once and the voice stops.
    t.service.closeAll();
    expect(t.service.active).toBe(false);
    expect(t.emitted.at(-2)).toEqual({ kind: 'audio-stop' });
    expect(t.service.relay('late reply')).toBe(false);
  });

  it('a refused key falls back to local voice: the audio comes back, with a toast, a spoken line and telemetry', async () => {
    const t = setup({ key: 'sk-wrong-key-000000000' });
    t.service.open('v1', t.link);
    t.service.audio('v1', loud());
    await server.waitFor(() => t.link.fallback.mock.calls.length > 0);
    const [buffered, reason] = t.link.fallback.mock.calls[0]!;
    expect(reason).toBe('refused');
    expect(buffered).toHaveLength(1);
    expect(t.emitted).toContainEqual({ kind: 'fallback', provider: 'openai-realtime', reason: 'refused' });
    expect(t.tracked).toEqual([{ provider: 'openai-realtime', reason: 'refused' }]);
    expect(t.spoken[0]).toMatch(/using local voice/);
    // Until the key changes, sessions go straight to local voice.
    expect(t.service.provider()).toBeUndefined();
    t.service.keyChanged('openai-realtime');
    expect(t.service.provider()).toBe('openai-realtime');
    expect(t.everythingButTheWire()).not.toContain('sk-wrong-key-000000000');
  });

  it('a missing key falls back at once, without connecting', async () => {
    const t = setup({ key: null });
    t.service.open('v1', t.link, [loud()]);
    expect(t.link.fallback).toHaveBeenCalledWith([expect.any(Float32Array)], 'missing-key');
    expect(server.connections).toHaveLength(0);
    expect(server.requests).toHaveLength(0);
    expect(t.tracked).toEqual([{ provider: 'openai-realtime', reason: 'missing-key' }]);
  });

  it('an unreachable provider falls back as unreachable and is tried again later', async () => {
    const dead = await startFakeRealtimeServer();
    const endpoint = dead.endpoint;
    await dead.close();
    const t = setup({ endpoint });
    t.service.open('v1', t.link);
    await server.waitFor(() => t.link.fallback.mock.calls.length > 0, 6000);
    expect(t.link.fallback.mock.calls[0]![1]).toBe('unreachable');
    expect(t.emitted).toContainEqual({ kind: 'fallback', provider: 'openai-realtime', reason: 'unreachable' });
  });
});

describe('RealtimeVoiceService: Gemini Live', () => {
  it('offers exactly one tool, orchestrator_send, and its call reaches the orchestrator', async () => {
    const t = setup({ provider: 'gemini-live' });
    const conn = await connected(t, 'gemini-live');
    const setupMsg = conn.received[0] as { setup: { tools: Array<{ functionDeclarations: Array<{ name: string }> }>; model: string } };
    expect(setupMsg.setup.tools).toHaveLength(1);
    expect(setupMsg.setup.tools[0]!.functionDeclarations.map((f) => f.name)).toEqual([REALTIME_SEND_TOOL]);
    expect(setupMsg.setup.model).toMatch(/^models\//);
    conn.send({ toolCall: { functionCalls: [{ id: 'fc1', name: REALTIME_SEND_TOOL, args: { text: 'Open the board.' } }] } });
    await server.waitFor(() => t.send.mock.calls.length > 0);
    expect(t.send).toHaveBeenCalledWith('Open the board.');
    await server.waitFor(() => conn.received.find((m) => 'toolResponse' in m));
  });

  it('a "no" in the input transcript cancels the countdown; interrupted stops playback', async () => {
    const t = setup({ provider: 'gemini-live' });
    const conn = await connected(t, 'gemini-live');
    const outcome = t.confirmations.confirm({ for: 'permission', label: 'Allow git push' });
    conn.send({ serverContent: { inputTranscription: { text: 'No, wait' } } });
    await expect(outcome).resolves.toBe('cancelled');
    conn.send({ serverContent: { interrupted: true } });
    await server.waitFor(() => t.emitted.some((e) => e.kind === 'audio-stop'));
  });

  it('a refused key (closed with 1008 after the upgrade) falls back; the key is scrubbed from everything but the wire', async () => {
    server.refuse = 'close';
    const t = setup({ provider: 'gemini-live', key: 'AIza-wrong-key-00000000' });
    t.service.open('v1', t.link);
    await server.waitFor(() => t.link.fallback.mock.calls.length > 0);
    expect(t.link.fallback.mock.calls[0]![1]).toBe('refused');
    expect(t.everythingButTheWire()).not.toContain('AIza-wrong-key-00000000');
  });
});

describe('the realtime voice key', () => {
  it('is read from the secrets store by the realtime service only, and never reaches an agent environment', async () => {
    const t = setup();
    await connected(t);
    expect(t.get).toHaveBeenCalledWith(secretKeys.realtimeVoice('openai-realtime'));
    // An agent's environment is built from an allow-list: a provider key in main's own env would not pass either.
    const env = allowListEnv({ ...process.env, OPENAI_API_KEY: KEY, GEMINI_API_KEY: GEMINI_KEY, GOOGLE_API_KEY: GEMINI_KEY });
    expect(JSON.stringify(env)).not.toContain(KEY);
    expect(JSON.stringify(env)).not.toContain(GEMINI_KEY);
    expect(t.everythingButTheWire()).not.toContain(KEY);
  });
});

describe('VoiceInService with the cloud realtime voice', () => {
  function voiceIn(t: ReturnType<typeof setup>, o: { installed?: boolean; text?: string } = {}) {
    const events: VoiceEvent[] = [];
    const send = vi.fn(async (_text: string) => {});
    const modes: string[] = [];
    const transcriber: Transcriber = { transcribe: async (a) => (a.some((x) => Math.abs(x) > 0.05) ? (o.text ?? 'Open the board.') : '') };
    const service = new VoiceInService({
      settings: () => t.settings,
      model: { isInstalled: async () => o.installed ?? true, paths: () => ({ encoder: 'e', decoder: 'd', tokens: 't' }) },
      transcriber: async () => transcriber,
      send,
      emit: (e) => events.push(e),
      realtime: t.service,
      trackMode: (m) => modes.push(m),
    });
    return { service, events, send, modes };
  }

  it('a push streams to the provider, which ends the session when it is let go', async () => {
    const t = setup();
    const v = voiceIn(t);
    const { sessionId } = await v.service.open('push');
    const conn = await server.waitFor(() => server.connections.find((c) => c.received.length > 0));
    conn.send({ type: 'session.updated' });
    for (let i = 0; i < 5; i++) v.service.audio(sessionId, pcm(loud()));
    await server.waitFor(() => conn.received.filter((m) => m.type === 'input_audio_buffer.append').length >= 5);
    await v.service.close(sessionId);
    await server.waitFor(() => v.events.some((e) => e.kind === 'closed'));
    expect(v.send).not.toHaveBeenCalled();
    expect(v.modes).toEqual(['openai-realtime']);
  });

  it('a refused key falls back to local voice: what was said is transcribed on the device and sent', async () => {
    const t = setup({ key: 'sk-wrong-key-111111111' });
    const v = voiceIn(t);
    const { sessionId } = await v.service.open('push');
    for (let i = 0; i < 8; i++) v.service.audio(sessionId, pcm(loud()));
    for (let i = 0; i < 3; i++) v.service.audio(sessionId, pcm(quiet()));
    await server.waitFor(() => v.modes.includes('local'));
    await tick();
    await v.service.close(sessionId);
    await server.waitFor(() => v.send.mock.calls.length > 0);
    expect(v.send).toHaveBeenCalledWith('Open the board.');
    expect(v.modes).toEqual(['openai-realtime', 'local']);
    expect(t.emitted).toContainEqual({ kind: 'fallback', provider: 'openai-realtime', reason: 'refused' });
    // The next session goes straight to local voice.
    await v.service.open('push');
    expect(server.connections).toHaveLength(0);
  });

  it('"Hey oIDE, open the board" in one breath: transcribed here, and only the words after the wake word reach the provider, as text', async () => {
    const t = setup();
    const v = voiceIn(t, { text: 'Hey oIDE, open the board.' });
    const { sessionId } = await v.service.open('wake');
    for (let i = 0; i < 10; i++) v.service.audio(sessionId, pcm(loud()));
    for (let i = 0; i < 12; i++) v.service.audio(sessionId, pcm(quiet()));
    const conn = await server.waitFor(() => server.connections.find((c) => c.received.length > 0));
    conn.send({ type: 'session.updated' });
    const item = await server.waitFor(() => conn.received.find((m) => m.type === 'conversation.item.create'));
    expect(item).toMatchObject({ item: { role: 'user', content: [{ type: 'input_text', text: 'open the board.' }] } });
    await server.waitFor(() => conn.received.some((m) => m.type === 'response.create'));
    // No audio of the wake word (or anything else) went to the provider, and the words did not skip the model.
    expect(conn.received.some((m) => m.type === 'input_audio_buffer.append')).toBe(false);
    expect(v.send).not.toHaveBeenCalled();
    expect(v.events).toContainEqual(expect.objectContaining({ kind: 'state', state: 'spotting' }));
  });

  it('after the wake word with the provider down, the words go to the orchestrator directly', async () => {
    const t = setup({ key: null });
    const v = voiceIn(t, { text: 'Hey oIDE, open the board.' });
    const { sessionId } = await v.service.open('wake');
    for (let i = 0; i < 10; i++) v.service.audio(sessionId, pcm(loud()));
    for (let i = 0; i < 12; i++) v.service.audio(sessionId, pcm(quiet()));
    await server.waitFor(() => v.send.mock.calls.length > 0);
    expect(v.send).toHaveBeenCalledWith('open the board.');
    expect(t.emitted).toContainEqual({ kind: 'fallback', provider: 'openai-realtime', reason: 'missing-key' });
  });

  it('a fallback with no speech model on this computer says so and ends the session', async () => {
    const t = setup({ key: null });
    const v = voiceIn(t, { installed: false });
    await v.service.open('push');
    await server.waitFor(() => v.events.some((e) => e.kind === 'closed'));
    expect(v.events).toContainEqual(expect.objectContaining({ kind: 'error', message: expect.stringMatching(/download it in Settings/) }));
  });
});
