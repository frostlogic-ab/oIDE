import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, floatToPcm16, realtimeFallbackMessage, REALTIME_SEND_TOOL, type OrchestratorRealtimeProvider, type OrchestratorSettings, type RealtimeVoiceEvent } from '@oide/protocol';
import { MemorySecretStore, secretKeys } from '@oide/store';
import type { MainContext } from '../main/context.js';
import { registerVoiceHandlers } from '../main/handlers/voice.js';
import { createEmitter } from '../main/ipc/emit.js';
import { IpcRouter } from '../main/ipc/router.js';
import type { Services } from '../main/services/index.js';
import { voiceAvailability } from '../main/voice/index.js';
import { startFakeRealtimeServer, type FakeConnection, type FakeRealtimeServer } from '../main/voice/realtime/fake-realtime-server.fixtures.js';
import { RealtimeVoiceService } from '../main/voice/realtime/realtime-voice.js';
import { VoiceInService } from '../main/voice/voice-in.js';
import { readWav } from '../main/voice/wav.js';
import { createWebServer, type WebServer } from './http.js';

/**
 * The cloud realtime voice with several browser tabs (wiki realtime-voice.md › Which window hears it): the real web server,
 * `voice.*` handlers, voice services and WebSocket client, against a fake provider on localhost.
 */

const TOKEN = 'test-token-0123456789';
const KEY = 'test-realtime-key-0123456789';
const A = 'tab-aaaaaaaa';
const B = 'tab-bbbbbbbb';
const silent = { debug() {}, warn() {}, error() {}, info() {} };
const SPEECH = readWav(readFileSync(join(import.meta.dirname, '../main/voice/fixtures/create-a-design.wav'))).samples;
/** Some of the model's voice (base64 PCM). */
const VOICE = Buffer.from(floatToPcm16(new Float32Array(240).fill(0.25))).toString('base64');

let provider: FakeRealtimeServer;
let web: WebServer;
let base: string;
let realtime: RealtimeVoiceService;
let secrets: MemorySecretStore;
let settings: OrchestratorSettings;
const send = vi.fn(async (_text: string, _tab?: string) => {});
const strays: RealtimeVoiceEvent[] = [];

beforeEach(async () => {
  send.mockClear();
  strays.length = 0;
  provider = await startFakeRealtimeServer();
  provider.validKeys.add(KEY);
  secrets = new MemorySecretStore();
  settings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, voiceMode: 'openai-realtime' };
  const router = new IpcRouter();
  web = createWebServer({
    router,
    rendererDir: 'none',
    runtimeFile: 'none',
    artifacts: () => {
      throw new Error('not used');
    },
    extensionUi: () => undefined,
    openDialogs: () => [],
    platform: 'linux',
    allowedHosts: null,
    log: silent,
    token: TOKEN,
  });
  const emit = createEmitter(() => web.targets());
  const ctx = { emit, activeTab: (prefer?: string) => web.activeTab(prefer) } as unknown as MainContext;
  realtime = new RealtimeVoiceService({
    settings: () => settings,
    secrets,
    send,
    orchestratorBusy: () => false,
    emit: (e) => strays.push(e),
    voiceEvent: (e) => emit('voice.event', e),
    heard: () => {},
    endpoints: { 'openai-realtime': provider.endpoint, 'gemini-live': provider.endpoint },
  });
  const service = new VoiceInService({
    settings: () => settings,
    model: { isInstalled: async () => true, paths: () => ({ encoder: 'e', decoder: 'd', tokens: 't' }) },
    transcriber: async () => ({ transcribe: async (s) => (s.some((x) => Math.abs(x) > 0.05) ? 'Open the board.' : '') }),
    send,
    activeTab: () => web.activeTab(),
    emit: (e) => emit('voice.event', e),
    realtime,
  });
  registerVoiceHandlers(router, { voiceAvailable: voiceAvailability(), voice: { service } } as unknown as Services, ctx);
  await new Promise<void>((ok) => web.server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(web.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  realtime.dispose();
  web.closeClients();
  web.server.closeAllConnections();
  await new Promise<void>((ok) => web.server.close(() => ok()));
  await provider.close();
  // Every event had a tab to go to.
  expect(strays).toEqual([]);
});

const store = (p: OrchestratorRealtimeProvider, key: string) => secrets.set(secretKeys.realtimeVoice(p), key);

/** A connected tab: the `realtime.event`s it gets, its voice commands, and closing it. */
async function openTab(id: string) {
  const ac = new AbortController();
  const stream = await fetch(`${base}/_oide/events?token=${TOKEN}&tab=${id}`, { signal: ac.signal });
  const events: RealtimeVoiceEvent[] = [];
  void (async () => {
    let text = '';
    for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const messages = text.split('\n\n');
      text = messages.pop()!;
      for (const m of messages) {
        const data = /^data: (.*)$/m.exec(m)?.[1];
        const { event, payload } = data ? (JSON.parse(data) as { event?: string; payload?: RealtimeVoiceEvent }) : {};
        if (event === 'realtime.event') events.push(payload!);
      }
    }
  })().catch(() => undefined);
  const invoke = async (command: string, input: unknown) =>
    (await (
      await fetch(`${base}/_oide/invoke`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-oide-token': TOKEN, 'x-oide-tab': id }, body: JSON.stringify({ command, input }) })
    ).json()) as { ok: boolean; value: { sessionId: string } };
  return {
    events,
    kinds: () => events.map((e) => (e.kind === 'connection' ? e.state : e.kind)),
    press: async () => (await invoke('voice.open', { trigger: 'push' })).value.sessionId,
    speak: async (sessionId: string) => {
      for (let i = 0; i < SPEECH.length; i += 16_000) await invoke('voice.audio', { sessionId, pcm: Buffer.from(floatToPcm16(SPEECH.subarray(i, i + 16_000))).toString('base64') });
    },
    letGo: (sessionId: string) => invoke('voice.close', { sessionId, cancel: false }),
    close: async () => {
      const open = web.clientCount();
      ac.abort();
      await expect.poll(() => web.clientCount()).toBe(open - 1);
    },
  };
}

/** What each provider sends: it is ready, it speaks. */
const WIRE = {
  'openai-realtime': { ready: { type: 'session.updated', session: {} }, voice: { type: 'response.output_audio.delta', delta: VOICE }, heard: 'input_audio_buffer.append' },
  'gemini-live': { ready: { setupComplete: {} }, voice: { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: VOICE } }] } } }, heard: 'realtimeInput' },
} as const;

/** The provider's side of the connection, ready. */
async function ready(p: OrchestratorRealtimeProvider = 'openai-realtime', n = 0): Promise<FakeConnection> {
  const conn = await provider.waitFor(() => (provider.connections[n]?.received.length ? provider.connections[n] : undefined));
  conn.send(WIRE[p].ready);
  return conn;
}

describe('the cloud voice in browser tabs', () => {
  it.each(['openai-realtime', 'gemini-live'] as const)('%s: what is said in one tab is answered in that tab only', async (p) => {
    settings = { ...settings, voiceMode: p };
    store(p, KEY);
    const a = await openTab(A);
    const b = await openTab(B);
    const id = await a.press();
    const conn = await ready(p);
    await a.speak(id);
    await provider.waitFor(() => conn.received.some((m) => m.type === WIRE[p].heard || WIRE[p].heard in m));
    await a.letGo(id);
    // B is the tab used last by now: the answer still goes to the one that asked.
    await fetch(`${base}/_oide/tab`, { method: 'POST', headers: { 'x-oide-token': TOKEN, 'x-oide-tab': B } });
    conn.send(WIRE[p].voice);
    await expect.poll(() => a.events).toContainEqual({ kind: 'audio', pcm: VOICE, rate: 24_000 });
    expect(a.kinds()).toEqual(['connecting', 'open', 'audio']);
    expect(b.events).toEqual([]);
  });

  it('a request the model hands on names the tab it was said in', async () => {
    store('openai-realtime', KEY);
    const a = await openTab(A);
    await a.press();
    const conn = await ready();
    conn.send({ type: 'response.function_call_arguments.done', call_id: 'c1', name: REALTIME_SEND_TOOL, arguments: '{"text":"Open the board."}' });
    await expect.poll(() => send.mock.calls).toEqual([['Open the board.', A]]);
  });

  it('the connection closes when its tab goes, while the person talks and while it stays to say the answer', async () => {
    store('openai-realtime', KEY);
    const b = await openTab(B);
    const talking = await openTab(A);
    await talking.speak(await talking.press());
    const first = await ready();
    await expect.poll(() => talking.kinds()).toContain('open');
    expect(first.closed).toBe(false);
    await talking.close();
    await expect.poll(() => first.closed).toBe(true);

    const waiting = await openTab(A);
    const id = await waiting.press();
    const second = await ready('openai-realtime', 1);
    await waiting.speak(id);
    await waiting.letGo(id);
    expect(second.closed).toBe(false);
    await waiting.close();
    await expect.poll(() => second.closed).toBe(true);
    expect(realtime.active).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(b.events).toEqual([]);
  });

  it('a press in another tab moves the voice there; the rest of the old answer is heard in neither', async () => {
    store('openai-realtime', KEY);
    const a = await openTab(A);
    const b = await openTab(B);
    const id = await a.press();
    const conn = await ready();
    await a.speak(id);
    await a.letGo(id);
    conn.send({ type: 'response.created' });
    conn.send(WIRE['openai-realtime'].voice);
    await expect.poll(() => a.kinds()).toContain('audio');

    await b.press();
    await expect.poll(() => a.kinds().slice(-2)).toEqual(['audio-stop', 'closed']);
    conn.send(WIRE['openai-realtime'].voice);
    conn.send({ type: 'response.done' });
    conn.send({ type: 'response.created' });
    conn.send(WIRE['openai-realtime'].voice);
    await expect.poll(() => b.kinds()).toEqual(['open', 'audio']);
    expect(a.kinds()).toEqual(['connecting', 'open', 'audio', 'audio-stop', 'closed']);
    // The tab it moved away from no longer holds it open.
    await a.close();
    expect(conn.closed).toBe(false);
    expect(provider.connections).toHaveLength(1);
  });

  it.each([
    ['missing-key', undefined],
    ['refused', 'a-wrong-key-0123456789'],
  ] as const)('%s: local voice takes over, and only the tab that talked says so', async (reason, key) => {
    if (key) store('openai-realtime', key);
    const a = await openTab(A);
    const b = await openTab(B);
    const id = await a.press();
    await a.speak(id);
    await a.letGo(id);
    await expect.poll(() => send.mock.calls).toEqual([['Open the board.', A]]);
    expect(a.events).toContainEqual({ kind: 'fallback', provider: 'openai-realtime', reason });
    expect(a.events).toContainEqual({ kind: 'speak-locally', text: realtimeFallbackMessage('openai-realtime', reason).spoken });
    expect(b.events).toEqual([]);
  });
});
