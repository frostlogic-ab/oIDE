import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, VOICE_PRESS_LINES, VOICE_PRESS_LINES_WEB, type OrchestratorSettings, type VoiceEvent, type VoiceModelStatus } from '@oide/protocol';
import type { ListedMicrophone } from './chooseMicrophone';
import type { MicrophoneStream } from './microphone';
import { LEFT_THE_PAGE, MIC_DISCONNECTED, MIC_NOT_OPENED, MIC_OPEN_MS, MIC_REOPEN_MS, MIC_STILL_OPENING, OPENED_TOO_LATE, OPENING_MAX_MS, OTHER_TAB_LISTENS, TAP_MS, useVoiceIn, VOICE_NOT_SET_UP, VoiceInController, WAKE_FOCUS_MS, WAKE_STOPPED } from './voiceIn';
import { connectionLost, VOICE_LOST, VOICE_MAYBE_LOST } from '../web/voiceQueue';

/**
 * Voice in, the window's side (ADR 0060): push-to-talk start and stop, a tap that toggles, Esc, and the wake word:
 * off, the microphone is never open between pushes; on, one microphone stream serves the wake word and the pushes.
 */

const MODEL: VoiceModelStatus = { model: 'whisper-base', label: 'Whisper base', bytes: 160_609_290, installed: true };

function setup(o: { settings?: Partial<OrchestratorSettings>; /** False: settings are not loaded until `load()`. */ loaded?: boolean; installed?: boolean; devices?: ListedMicrophone[]; web?: boolean; needsHttps?: boolean; prepareAudio?: () => AudioContext } = {}) {
  let t = 0;
  let settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, ...o.settings };
  let loaded = o.loaded ?? true;
  const calls: Array<{ command: string; input: unknown }> = [];
  let listener: ((e: VoiceEvent) => void) | undefined;
  let next = 1;
  const invoke = vi.fn(async (command: string, input: unknown) => {
    calls.push({ command, input });
    switch (command) {
      case 'voice.status':
        return { available: true, model: { ...MODEL, installed: o.installed ?? true } };
      case 'voice.open':
        return { sessionId: `v${next++}` };
      default:
        return { ok: true };
    }
  });
  /** Microphones opened and not closed yet. */
  const open = new Set<{ emit(s: Float32Array): void; end(): void }>();
  /** While set, `openMicrophone` waits: each entry lets one call answer. */
  let held: Array<() => void> | undefined;
  const opened = vi.fn();
  let closed = 0;
  /** The connected microphones (unset: they cannot be listed, and any id opens). */
  let devices = o.devices;
  const openMicrophone = vi.fn(async ({ deviceId }: { deviceId?: string } = {}): Promise<MicrophoneStream> => {
    opened();
    if (devices && !devices.length) throw Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    // As Chromium: no message.
    if (devices && deviceId && !devices.some((d) => d.deviceId === deviceId)) throw Object.assign(new Error(''), { name: 'OverconstrainedError' });
    if (held) await new Promise<void>((resolve) => held!.push(resolve));
    const subs = new Set<(s: Float32Array) => void>();
    const ends = new Set<() => void>();
    const mic = {
      emit: (s: Float32Array) => subs.forEach((cb) => cb(s)),
      onAudio: (cb: (s: Float32Array) => void) => {
        subs.add(cb);
        return () => subs.delete(cb);
      },
      onEnded: (cb: () => void) => {
        ends.add(cb);
        return () => ends.delete(cb);
      },
      end: () => [...ends].forEach((cb) => cb()),
      level: 0,
      close: () => {
        if (open.delete(mic)) closed++;
        subs.clear();
        ends.clear();
      },
    };
    open.add(mic);
    return mic;
  });
  const c = new VoiceInController({
    bridge: {
      invoke: invoke as never,
      on: ((event: string, cb: (e: VoiceEvent) => void) => {
        if (event === 'voice.event') listener = cb;
        return () => (listener = undefined);
      }) as never,
    },
    settings: () => (loaded ? settings : null),
    openMicrophone,
    listMicrophones: async () => devices ?? [],
    isMac: false,
    ...(o.web ? { web: true, needsHttps: () => o.needsHttps ?? false } : {}),
    ...(o.prepareAudio ? { prepareAudio: o.prepareAudio } : {}),
    now: () => t,
  });
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  return {
    c,
    calls,
    invoke,
    open,
    opened,
    openMicrophone,
    flush,
    advance: (ms: number) => (t += ms),
    emit: (e: VoiceEvent) => listener?.(e),
    sent: (command: string) => calls.filter((x) => x.command === command),
    load: () => (loaded = true),
    setSettings: (p: Partial<OrchestratorSettings>) => (settings = { ...settings, ...p }),
    /** From now on the microphone does not open until `answer()`. */
    hang: () => (held = []),
    /** Every call that waits gets its stream; later calls answer at once. */
    answer: async () => {
      const waiting = held ?? [];
      held = undefined;
      waiting.forEach((resolve) => resolve());
      await flush();
    },
    /** Only the first call that waits gets its stream. */
    answerFirst: async () => {
      held?.shift()?.();
      await flush();
    },
    /** How many streams were closed. */
    closed: () => closed,
    unplug: async () => {
      [...open].forEach((m) => m.end());
      await flush();
    },
    connected: (d: ListedMicrophone[]) => (devices = d),
    /** The device each call asked for; '' = the system default. */
    asked: () => openMicrophone.mock.calls.map(([x]) => x?.deviceId ?? ''),
    speak: () => [...open].forEach((m) => m.emit(new Float32Array(2048).fill(0.2))),
  };
}

beforeEach(() => useVoiceIn.setState({ state: 'idle', opening: false, pressed: false, partial: '', pressSends: false, spoken: 0, notices: [], last: null, level: 0, model: null, needsModel: false, declined: false, waiting: false, error: null, micNotice: null }));
afterEach(() => vi.useRealTimers());

describe('VoiceInController: keys pressed in an iframe (main sends them)', () => {
  it('held: press opens one push session, release sends it', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.emit({ kind: 'press' });
    await h.flush();
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'push' } }]);
    h.advance(TAP_MS + 500);
    h.emit({ kind: 'release' });
    // The key-up may also reach the page, when the focus moved there during the hold.
    h.c.push(false);
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: false } }]);
    expect(h.sent('voice.open')).toHaveLength(1);
    expect(h.open.size).toBe(0);
  });

  it('tapped: keeps listening until the next press', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.emit({ kind: 'press' });
    await h.flush();
    h.advance(100);
    h.emit({ kind: 'release' });
    await h.flush();
    expect(h.sent('voice.tap')).toHaveLength(1);
    expect(h.open.size).toBe(1);
    h.emit({ kind: 'press' });
    h.emit({ kind: 'release' });
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: false } }]);
    expect(h.sent('voice.open')).toHaveLength(1);
  });

  it('cancel (Esc) drops what was heard, and does nothing with no session', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.emit({ kind: 'cancel' });
    await h.flush();
    expect(h.sent('voice.close')).toHaveLength(0);
    h.emit({ kind: 'press' });
    await h.flush();
    h.emit({ kind: 'cancel' });
    h.emit({ kind: 'release' });
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: true } }]);
  });

  it('press does nothing with the orchestrator off', async () => {
    const h = setup({ settings: { enabled: false } });
    h.c.connect();
    await h.flush();
    h.emit({ kind: 'press' });
    await h.flush();
    expect(h.openMicrophone).not.toHaveBeenCalled();
  });
});

describe('VoiceInController: push-to-talk', () => {
  it('held: opens the microphone and a push session, streams audio, and stops when let go', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.c.push(true);
    await h.flush();
    expect(h.openMicrophone).toHaveBeenCalledTimes(1);
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'push' } }]);
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(1);
    expect(h.sent('voice.audio')[0]!.input).toMatchObject({ sessionId: 'v1', pcm: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/) });
    h.advance(TAP_MS + 500);
    h.c.push(false);
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: false } }]);
    expect(h.open.size).toBe(0);
    // Audio after the stop goes nowhere.
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(1);
  });

  it('tapped: keeps listening (toggle) until main ends it at a pause, or the next press', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.c.push(true);
    await h.flush();
    h.advance(100);
    h.c.push(false);
    await h.flush();
    expect(h.sent('voice.tap')).toEqual([{ command: 'voice.tap', input: { sessionId: 'v1' } }]);
    expect(h.sent('voice.close')).toHaveLength(0);
    expect(h.open.size).toBe(1);
    // Main sent it at the pause and closed the session: the microphone closes.
    h.emit({ kind: 'closed', sessionId: 'v1', reason: 'ended' });
    await h.flush();
    expect(h.open.size).toBe(0);

    // Tap again, then a second press ends it (and sends).
    h.c.push(true);
    await h.flush();
    h.c.push(false);
    await h.flush();
    h.c.push(true);
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v2', cancel: false } }]);
    h.c.push(false);
    await h.flush();
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.open')).toHaveLength(2);
  });

  it('a tap that comes before main answered still reaches it', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.c.push(true);
    h.c.push(false);
    await h.flush();
    expect(h.sent('voice.tap')).toEqual([{ command: 'voice.tap', input: { sessionId: 'v1' } }]);
  });

  it('Esc cancels: nothing is sent', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.c.push(true);
    await h.flush();
    expect(h.c.onKey({ type: 'keydown', key: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false })).toBe(true);
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: true } }]);
    expect(h.open.size).toBe(0);
  });

  it('the shortcut keys (default Ctrl+Space) start and stop it; other keys are left alone', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    const key = { key: ' ', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false };
    expect(h.c.onKey({ type: 'keydown', key: 'k', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })).toBe(false);
    expect(h.c.onKey({ type: 'keydown', ...key })).toBe(true);
    // Auto-repeat while held does not start another session.
    expect(h.c.onKey({ type: 'keydown', ...key, repeat: true })).toBe(true);
    await h.flush();
    h.advance(800);
    expect(h.c.onKey({ type: 'keyup', ...key, ctrlKey: false })).toBe(true);
    await h.flush();
    expect(h.sent('voice.open')).toHaveLength(1);
    expect(h.sent('voice.close')).toHaveLength(1);
  });

  it('with the orchestrator off, the shortcut does nothing', async () => {
    const h = setup({ settings: { enabled: false } });
    h.c.connect();
    await h.flush();
    expect(h.c.onKey({ type: 'keydown', key: ' ', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })).toBe(false);
    h.c.push(true);
    await h.flush();
    expect(h.openMicrophone).not.toHaveBeenCalled();
  });

  it('with no speech model yet, a press offers the download and never opens the microphone', async () => {
    const h = setup({ installed: false });
    h.c.connect();
    await h.flush();
    h.c.push(true);
    await h.flush();
    expect(h.openMicrophone).not.toHaveBeenCalled();
    expect(useVoiceIn.getState().needsModel).toBe(true);
  });

  it('after Not now on that offer (voice setup asked first), a later press says where to set voice up and offers nothing', async () => {
    const h = setup({ installed: false });
    h.c.connect();
    await h.flush();
    h.c.push(true);
    h.c.push(false);
    await h.flush();
    h.c.dismissModelPrompt();
    h.c.push(true);
    h.c.push(false);
    await h.flush();
    expect(useVoiceIn.getState().needsModel).toBe(false);
    expect(useVoiceIn.getState().error).toBe(VOICE_NOT_SET_UP);
    expect(h.openMicrophone).not.toHaveBeenCalled();
  });

  it('while the speech model downloads (voice setup), a press opens a session: main keeps it and sends it once the model is ready', async () => {
    const h = setup({ installed: false });
    h.c.connect();
    await h.flush();
    h.emit({ kind: 'model', status: { ...MODEL, installed: false, download: { received: 10, total: MODEL.bytes } } });
    h.c.push(true);
    await h.flush();
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'push' } }]);
    expect(useVoiceIn.getState().needsModel).toBe(false);
    h.advance(TAP_MS + 500);
    h.c.push(false);
    await h.flush();
    h.emit({ kind: 'waiting', sessionId: 'v1' });
    expect(useVoiceIn.getState().waiting).toBe(true);
    h.emit({ kind: 'final', sessionId: 'v1', text: 'Create a design for this brief.', sent: true });
    expect(useVoiceIn.getState()).toMatchObject({ waiting: false, last: { text: 'Create a design for this brief.', sent: true } });
  });

  it('with a cloud realtime voice, a press needs no local model: the session opens and main streams it to the provider', async () => {
    const h = setup({ installed: false, settings: { voiceMode: 'openai-realtime' } });
    h.c.connect();
    await h.flush();
    h.c.push(true);
    await h.flush();
    expect(h.openMicrophone).toHaveBeenCalledTimes(1);
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'push' } }]);
    expect(useVoiceIn.getState().needsModel).toBe(false);
  });

  it("the global shortcut's toggle starts and stops it", async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.emit({ kind: 'toggle' });
    await h.flush();
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'toggle' } }]);
    h.emit({ kind: 'toggle' });
    await h.flush();
    expect(h.sent('voice.close')).toHaveLength(1);
    expect(h.open.size).toBe(0);
  });
});

describe('VoiceInController: a press while the last request is being transcribed', () => {
  const view = () => useVoiceIn.getState();
  const closes = (h: ReturnType<typeof setup>) => h.sent('voice.close').map((x) => x.input);
  const opens = (h: ReturnType<typeof setup>) => h.sent('voice.open').map((x) => x.input);

  /** A tapped request (`v1`) whose pause has passed: main turns it into text. */
  async function transcribing(settings: Partial<OrchestratorSettings> = {}) {
    const h = setup({ settings });
    h.c.connect();
    await h.flush();
    h.c.push(true);
    await h.flush();
    h.c.push(false);
    await h.flush();
    expect(view().state).toBe('listening');
    h.emit({ kind: 'partial', text: 'Open the board' });
    h.emit({ kind: 'state', sessionId: 'v1', state: 'transcribing' });
    expect(view().state).toBe('transcribing');
    return h;
  }

  /** What main sends for `v1` when it is replaced during the decode, and then when its text has gone out. */
  function lateEvents(h: ReturnType<typeof setup>) {
    h.emit({ kind: 'state', sessionId: 'v1', state: 'idle' });
    h.emit({ kind: 'closed', sessionId: 'v1', reason: 'replaced' });
    h.emit({ kind: 'closed', sessionId: 'v1', reason: 'ended' });
    h.emit({ kind: 'final', sessionId: 'v1', text: 'Open the board.', sent: true });
  }

  it.each(['the shortcut', "the global shortcut's toggle"])('%s opens a new session that listens; the earlier one is not cancelled', async (by) => {
    const h = await transcribing();
    if (by === 'the shortcut') {
      h.c.push(true);
      h.c.push(false);
    } else h.emit({ kind: 'toggle' });
    await h.flush();
    expect(opens(h)).toHaveLength(2);
    expect(closes(h)).toEqual([{ sessionId: 'v1', cancel: false }]);
    expect(view()).toMatchObject({ state: 'listening', partial: '' });
    expect(h.open.size).toBe(1);
    h.speak();
    expect(h.sent('voice.audio').at(-1)!.input).toMatchObject({ sessionId: 'v2' });

    // Now it listens: the next press ends and sends it, as always.
    if (by === 'the shortcut') h.c.push(true);
    else h.emit({ kind: 'toggle' });
    await h.flush();
    expect(closes(h)).toEqual([
      { sessionId: 'v1', cancel: false },
      { sessionId: 'v2', cancel: false },
    ]);
    expect(opens(h)).toHaveLength(2);
    expect(h.open.size).toBe(0);
  });

  it('late events of the earlier session leave the new one, its microphone and its text alone', async () => {
    const h = await transcribing();
    h.c.push(true);
    h.c.push(false);
    await h.flush();
    h.emit({ kind: 'partial', text: 'Create a design' });
    lateEvents(h);
    await h.flush();
    expect(view()).toMatchObject({ state: 'listening', partial: 'Create a design', last: { text: 'Open the board.', sent: true } });
    expect(h.open.size).toBe(1);
    h.speak();
    expect(h.sent('voice.audio').at(-1)!.input).toMatchObject({ sessionId: 'v2' });
    // Its own events still end it.
    h.emit({ kind: 'state', sessionId: 'v2', state: 'transcribing' });
    h.emit({ kind: 'final', sessionId: 'v2', text: 'Create a design.', sent: true });
    expect(view()).toMatchObject({ partial: '', last: { text: 'Create a design.', sent: true } });
    h.emit({ kind: 'state', sessionId: 'v2', state: 'idle' });
    h.emit({ kind: 'closed', sessionId: 'v2', reason: 'ended' });
    await h.flush();
    expect(view().state).toBe('idle');
    expect(h.open.size).toBe(0);
  });

  it('also when they arrive before voice.open has answered', async () => {
    const h = await transcribing();
    let answer!: () => void;
    h.invoke.mockImplementationOnce(async () => ({ ok: true })); // voice.close of v1
    h.invoke.mockImplementationOnce(() => new Promise((r) => (answer = () => r({ sessionId: 'v2' }))));
    h.c.push(true);
    h.c.push(false);
    await h.flush();
    expect(h.invoke).toHaveBeenLastCalledWith('voice.open', { trigger: 'push' });
    lateEvents(h);
    await h.flush();
    expect(h.open.size).toBe(1);
    h.speak();
    answer();
    await h.flush();
    expect(view().state).toBe('listening');
    expect(h.open.size).toBe(1);
    // What was said before the answer reached the new session.
    expect(h.sent('voice.audio').map((x) => x.input)).toEqual([expect.objectContaining({ sessionId: 'v2' })]);
  });

  it('a new session that cannot open leaves nothing on the pill but the reason', async () => {
    const h = await transcribing();
    h.invoke.mockImplementationOnce(async () => ({ ok: true })); // voice.close of v1
    h.invoke.mockImplementationOnce(async () => Promise.reject(new Error('[unavailable] Voice stopped.')));
    h.c.push(true);
    h.c.push(false);
    lateEvents(h);
    await h.flush();
    expect(view()).toMatchObject({ state: 'idle', error: 'Voice stopped.' });
    expect(h.open.size).toBe(0);
  });

  it("with a cloud voice a turn's text still clears what was heard so far", async () => {
    const h = setup({ settings: { voiceMode: 'openai-realtime' } });
    h.c.connect();
    await h.flush();
    h.emit({ kind: 'toggle' });
    await h.flush();
    h.emit({ kind: 'partial', text: 'Open the' });
    h.emit({ kind: 'final', text: 'Open the board.', sent: true });
    expect(view()).toMatchObject({ partial: '', last: { text: 'Open the board.', sent: true } });
  });

  it('let go before the microphone opened, while an earlier request finishes: the pill does not stay on Listening', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.c.push(true);
    await h.flush();
    h.advance(1000);
    h.c.push(false);
    await h.flush();
    expect(view().state).toBe('transcribing');
    h.hang();
    h.c.push(true);
    lateEvents(h);
    h.advance(1000);
    h.c.push(false);
    expect(view().state).toBe('idle');
    await h.answer();
    expect(view().state).toBe('idle');
    expect(opens(h)).toHaveLength(1);
    expect(h.open.size).toBe(0);
  });
});

describe('VoiceInController: a microphone that is slow, hangs or goes away', () => {
  const ESC = { type: 'keydown', key: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
  const error = () => useVoiceIn.getState().error;
  async function connected(o: Parameters<typeof setup>[0] = {}) {
    const h = setup(o);
    h.c.connect();
    await h.flush();
    return h;
  }

  it('never opens: says so after the time limit, and the next press asks again', async () => {
    vi.useFakeTimers();
    const h = await connected();
    h.hang();
    h.c.push(true);
    await vi.advanceTimersByTimeAsync(MIC_OPEN_MS - 1);
    expect(error()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(error()).toBe(MIC_NOT_OPENED);
    h.advance(MIC_OPEN_MS);
    h.c.push(false);
    expect(error()).toBe(MIC_NOT_OPENED);
    expect(h.sent('voice.open')).toHaveLength(0);

    h.c.push(true);
    await h.flush();
    expect(h.openMicrophone).toHaveBeenCalledTimes(2);
    expect(error()).toBeNull();
  });

  it('a stream that arrives after the time limit is closed and never used, also while a new press waits', async () => {
    vi.useFakeTimers();
    const h = await connected();
    h.hang();
    h.c.push(true);
    await vi.advanceTimersByTimeAsync(MIC_OPEN_MS);
    h.c.push(false);
    // The second press waits for its own stream when the first one comes in.
    h.c.push(true);
    await h.flush();
    expect(h.openMicrophone).toHaveBeenCalledTimes(2);
    await h.answerFirst();
    expect(h.opened).toHaveBeenCalledTimes(2);
    expect(h.closed()).toBe(1);
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.open')).toHaveLength(0);
    await h.answer();
    expect(h.open.size).toBe(1);
    expect(h.sent('voice.open')).toHaveLength(1);
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(1);
  });

  it('a held key let go before it opened: says so, and no microphone or session is left once it does', async () => {
    const h = await connected();
    h.hang();
    h.c.push(true);
    h.advance(TAP_MS + 200);
    h.c.push(false);
    await h.flush();
    expect(error()).toBe(MIC_STILL_OPENING);
    await h.answer();
    expect(h.opened).toHaveBeenCalledTimes(1);
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.open')).toHaveLength(0);
  });

  it('Esc before it opened: no message, and no microphone or session is left once it does', async () => {
    vi.useFakeTimers();
    const h = await connected();
    h.hang();
    h.c.push(true);
    h.advance(TAP_MS + 200);
    expect(h.c.onKey(ESC)).toBe(true);
    h.c.push(false);
    await h.answer();
    expect(h.opened).toHaveBeenCalledTimes(1);
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.open')).toHaveLength(0);
    expect(error()).toBeNull();

    // Also when it never opens.
    h.hang();
    h.c.push(true);
    h.c.onKey(ESC);
    await vi.advanceTimersByTimeAsync(MIC_OPEN_MS);
    expect(error()).toBeNull();
  });

  it('let go while main opens the session: the microphone closes and the late session is dropped', async () => {
    const h = await connected();
    h.hang();
    h.c.push(true);
    h.advance(TAP_MS + 200);
    // The microphone answers; the key goes up before main's answer does.
    const answered = h.answer();
    while (!h.sent('voice.open').length) await Promise.resolve();
    h.c.push(false);
    await answered;
    await h.flush();
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: true } }]);
    // It never listened, so it says so.
    expect(error()).toBe(MIC_STILL_OPENING);
  });

  it('a quick tap before it opened still starts listening', async () => {
    const h = await connected();
    h.hang();
    h.c.push(true);
    h.advance(100);
    h.c.push(false);
    await h.flush();
    expect(error()).toBeNull();
    await h.answer();
    expect(h.open.size).toBe(1);
    expect(h.sent('voice.tap')).toEqual([{ command: 'voice.tap', input: { sessionId: 'v1' } }]);
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(1);
  });

  it('unplugged: the session ends with a message and the next press opens a new stream', async () => {
    const h = await connected();
    h.c.push(true);
    await h.flush();
    await h.unplug();
    expect(error()).toBe(MIC_DISCONNECTED);
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: true } }]);
    expect(h.openMicrophone).toHaveBeenCalledTimes(1);
    h.advance(1000);
    h.c.push(false);
    await h.flush();
    expect(error()).toBe(MIC_DISCONNECTED);

    h.c.push(true);
    await h.flush();
    expect(h.openMicrophone).toHaveBeenCalledTimes(2);
    expect(error()).toBeNull();
    h.speak();
    expect(h.sent('voice.audio').at(-1)!.input).toMatchObject({ sessionId: 'v2' });
  });

  it('wake word on: a held key let go early leaves the one stream to the wake word, and the message stays', async () => {
    const h = await connected();
    h.setSettings({ wakeWord: true });
    h.hang();
    void h.c.syncWake();
    h.c.push(true);
    h.advance(TAP_MS + 200);
    h.c.push(false);
    await h.answer();
    expect(h.openMicrophone).toHaveBeenCalledTimes(1);
    expect(h.open.size).toBe(1);
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'wake' } }]);
    expect(error()).toBe(MIC_STILL_OPENING);
  });

  it('wake word on: a disconnect reopens once, not in a loop', async () => {
    const h = await connected({ settings: { wakeWord: true } });
    await h.c.syncWake();
    expect(h.openMicrophone).toHaveBeenCalledTimes(1);
    h.advance(5000);
    await h.unplug();
    expect(h.openMicrophone).toHaveBeenCalledTimes(2);
    expect(h.sent('voice.open').at(-1)!.input).toEqual({ trigger: 'wake' });
    expect(error()).toBe(MIC_DISCONNECTED);
    // The new stream ends too, soon after: no second try.
    h.advance(MIC_REOPEN_MS - 1);
    await h.unplug();
    expect(h.openMicrophone).toHaveBeenCalledTimes(2);
    expect(h.open.size).toBe(0);
    // A press still works, and gives the stream back to the wake word.
    h.c.push(true);
    await h.flush();
    h.advance(1000);
    h.c.push(false);
    await h.flush();
    expect(h.openMicrophone).toHaveBeenCalledTimes(3);
    expect(h.sent('voice.open').at(-1)!.input).toEqual({ trigger: 'wake' });
    // Another disconnect, much later, is a new one.
    h.advance(MIC_REOPEN_MS);
    await h.unplug();
    expect(h.openMicrophone).toHaveBeenCalledTimes(4);
  });

  it('wake word on: a reopen that fails is not tried again', async () => {
    const h = await connected({ settings: { wakeWord: true } });
    await h.c.syncWake();
    h.openMicrophone.mockRejectedValueOnce(new Error('Requested device not found'));
    await h.unplug();
    expect(h.openMicrophone).toHaveBeenCalledTimes(2);
    expect(error()).toMatch(/^No microphone was found/);
    expect(h.open.size).toBe(0);
  });
});

describe('VoiceInController: what came of each press', () => {
  const ESC = { type: 'keydown', key: 'Escape', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
  const view = () => useVoiceIn.getState();
  const presses = (h: ReturnType<typeof setup>) => h.sent('voice.pressed').map((x) => Object.values(x.input as object).join(' '));
  async function connected(o: Parameters<typeof setup>[0] = {}) {
    const h = setup(o);
    h.c.connect();
    await h.flush();
    return h;
  }
  const named = (name: string, message: string) => Object.assign(new Error(message), { name });

  it('shows that the microphone opens from the press until it listens, and reports it once', async () => {
    const h = await connected();
    h.hang();
    h.c.push(true);
    expect(view().opening).toBe(true);
    await h.flush();
    expect(view().opening).toBe(true);
    expect(presses(h)).toEqual([]);
    await h.answer();
    expect(view()).toMatchObject({ opening: false, state: 'listening' });
    h.advance(1000);
    h.c.push(false);
    await h.flush();
    expect(presses(h)).toEqual(['key listening']);
  });

  it('names how it was pressed; the press that ends a tapped session is one of its own', async () => {
    const h = await connected();
    h.c.hold(true);
    await h.flush();
    h.c.hold(false);
    h.emit({ kind: 'toggle' });
    await h.flush();
    h.emit({ kind: 'toggle' });
    await h.flush();
    expect(presses(h)).toEqual(['button listening', 'global listening', 'global ended']);
    expect(view().error).toBeNull();
  });

  it.each([
    [named('NotAllowedError', 'Permission denied'), 'mic-blocked'],
    [named('NotFoundError', 'Requested device not found'), 'no-mic'],
    [named('OverconstrainedError', ''), 'no-mic'],
    [named('NotReadableError', 'Could not start audio source'), 'mic-not-opened'],
  ] as const)('%s: %s, with its own line', async (err, outcome) => {
    const h = await connected();
    h.openMicrophone.mockRejectedValueOnce(err);
    h.emit({ kind: 'toggle' });
    await h.flush();
    expect(presses(h)).toEqual([`global ${outcome}`]);
    expect(view()).toMatchObject({ opening: false, error: VOICE_PRESS_LINES[outcome] });
  });

  it('a microphone that never opens', async () => {
    vi.useFakeTimers();
    const h = await connected();
    h.hang();
    h.c.push(true);
    await vi.advanceTimersByTimeAsync(MIC_OPEN_MS);
    h.advance(MIC_OPEN_MS);
    h.c.push(false);
    expect(presses(h)).toEqual(['key mic-not-opened']);
    expect(view()).toMatchObject({ opening: false, error: MIC_NOT_OPENED });
  });

  it('main refuses the session: failed, with what main said, or a line when it said nothing', async () => {
    const h = await connected();
    for (const [message, line] of [
      ['[internal] EACCES: permission denied', 'EACCES: permission denied'],
      ['[internal] ', VOICE_PRESS_LINES.failed],
    ] as const) {
      h.invoke.mockImplementationOnce(async () => Promise.reject(new Error(message)));
      h.c.push(true);
      await h.flush();
      h.c.push(false);
      expect(view()).toMatchObject({ opening: false, error: line });
    }
    expect(presses(h)).toEqual(['key failed', 'key failed']);
  });

  it('no speech model: the offer, then after Not now the line; before its status is known, a line too', async () => {
    const h = await connected({ installed: false });
    h.emit({ kind: 'toggle' });
    expect(view()).toMatchObject({ needsModel: true, error: null });
    h.c.dismissModelPrompt();
    h.emit({ kind: 'toggle' });
    expect(view()).toMatchObject({ needsModel: false, error: VOICE_NOT_SET_UP });
    expect(presses(h)).toEqual(['global needs-model', 'global not-set-up']);

    useVoiceIn.setState({ declined: false, model: null });
    h.invoke.mockImplementationOnce(async () => Promise.reject(new Error('[needs_model] Download the speech model first.')));
    h.emit({ kind: 'toggle' });
    await h.flush();
    expect(view()).toMatchObject({ needsModel: false, error: VOICE_PRESS_LINES['needs-model'] });
    expect(presses(h)).toHaveLength(3);
  });

  it('let go, given up on (Esc, a second tap) or unplugged before it listened: one outcome each', async () => {
    const h = await connected();
    h.hang();
    h.c.push(true);
    h.advance(TAP_MS + 200);
    h.c.push(false);
    expect(view()).toMatchObject({ opening: false, error: MIC_STILL_OPENING });
    h.c.push(true);
    h.c.onKey(ESC);
    h.c.push(false);
    expect(view()).toMatchObject({ opening: false, error: null });
    h.emit({ kind: 'toggle' });
    h.emit({ kind: 'toggle' });
    expect(view()).toMatchObject({ opening: false, error: null });
    await h.answer();
    expect(presses(h)).toEqual(['key released-early', 'key cancelled', 'global cancelled', 'global ended']);

    h.invoke.mockImplementationOnce(() => new Promise(() => undefined)); // voice.open
    h.c.push(true);
    await h.flush();
    await h.unplug();
    expect(view()).toMatchObject({ opening: false, error: MIC_DISCONNECTED });
    expect(presses(h).at(-1)).toBe('key failed');
    expect(presses(h)).toHaveLength(5);
  });

  it('the orchestrator is off: the button says so, and turning it on clears the line', async () => {
    const h = await connected({ settings: { enabled: false } });
    h.c.hold(true);
    h.c.hold(false);
    expect(presses(h)).toEqual(['button off']);
    expect(view().error).toBe(VOICE_PRESS_LINES.off);
    h.setSettings({ enabled: true });
    await h.c.syncWake();
    expect(view().error).toBeNull();
  });

  it('the wake word is not a press', async () => {
    const h = await connected({ settings: { wakeWord: true } });
    await h.c.syncWake();
    expect(h.sent('voice.open')).toHaveLength(1);
    expect(presses(h)).toEqual([]);
    expect(view().opening).toBe(false);
  });
});

describe('VoiceInController: what main says after the key was let go', () => {
  const view = () => useVoiceIn.getState();
  async function letGo() {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.c.push(true);
    await h.flush();
    h.advance(1000);
    h.c.push(false);
    await h.flush();
    return h;
  }

  it('a failed transcription shows its error', async () => {
    const h = await letGo();
    h.emit({ kind: 'error', sessionId: 'v1', message: 'The speech engine stopped.' });
    expect(view().error).toBe('The speech engine stopped.');
  });

  it('nothing heard shows so', async () => {
    const h = await letGo();
    h.emit({ kind: 'final', sessionId: 'v1', text: '', sent: false });
    expect(view().last).toEqual({ text: '', sent: false });
  });

  it("another window's session shows neither, also while this one listens", async () => {
    const h = await letGo();
    const others = () => {
      h.emit({ kind: 'error', sessionId: 'v9', message: 'Not yours.' });
      h.emit({ kind: 'final', sessionId: 'v9', text: '', sent: false });
      h.emit({ kind: 'waiting', sessionId: 'v9' });
      expect(view()).toMatchObject({ error: null, last: null, waiting: false });
    };
    others();
    h.c.push(true);
    await h.flush();
    others();
  });

  it('a request kept for the speech model still waits when a later press hears nothing', async () => {
    const h = await letGo();
    h.emit({ kind: 'waiting', sessionId: 'v1' });
    h.c.push(true);
    await h.flush();
    h.advance(1000);
    h.c.push(false);
    h.emit({ kind: 'final', sessionId: 'v2', text: '', sent: false });
    expect(view().waiting).toBe(true);
    h.emit({ kind: 'error', sessionId: 'v1', message: 'The speech model did not download.' });
    expect(view()).toMatchObject({ waiting: false, error: 'The speech model did not download.' });
  });
});

describe('VoiceInController: main ends the session', () => {
  it('a timed-out tap closes the microphone', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    h.emit({ kind: 'toggle' });
    await h.flush();
    expect(h.open.size).toBe(1);
    h.emit({ kind: 'closed', sessionId: 'v1', reason: 'ended' });
    await h.flush();
    expect(h.open.size).toBe(0);
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(0);
  });

  it('replaced by another window: closes its microphone and does not take the wake word back', async () => {
    const h = setup({ settings: { wakeWord: true } });
    h.c.connect();
    await h.flush();
    await h.c.syncWake();
    await h.flush();
    expect(h.open.size).toBe(1);
    h.emit({ kind: 'closed', sessionId: 'v1', reason: 'replaced' });
    await h.flush();
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.open')).toHaveLength(1);
    // A closed event for a session that is not this window's is ignored.
    h.c.push(true);
    await h.flush();
    h.emit({ kind: 'closed', sessionId: 'v9', reason: 'replaced' });
    await h.flush();
    expect(h.open.size).toBe(1);
  });
});

describe('VoiceInController: wake word', () => {
  it('at launch, settings first: the answer of voice.status starts it, once', async () => {
    const h = setup({ settings: { wakeWord: true } });
    h.c.connect();
    expect(h.sent('voice.status')).toHaveLength(1);
    expect(h.openMicrophone).not.toHaveBeenCalled();
    await h.flush();
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'wake' } }]);
    expect(h.openMicrophone).toHaveBeenCalledTimes(1);
    expect(h.open.size).toBe(1);
    expect(useVoiceIn.getState().state).toBe('spotting');
  });

  it('at launch, voice.status first: the settings start it, once', async () => {
    const h = setup({ settings: { wakeWord: true }, loaded: false });
    h.c.connect();
    await h.flush();
    expect(useVoiceIn.getState().model?.installed).toBe(true);
    expect(h.openMicrophone).not.toHaveBeenCalled();
    h.load();
    await h.c.syncWake();
    await h.flush();
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'wake' } }]);
    expect(h.openMicrophone).toHaveBeenCalledTimes(1);
    expect(h.open.size).toBe(1);
  });

  it.each([
    ['the wake word off', { settings: { wakeWord: false } }],
    ['the orchestrator off', { settings: { wakeWord: true, enabled: false } }],
    ['the model not installed', { settings: { wakeWord: true }, installed: false }],
  ])('at launch with %s: the answer of voice.status opens no microphone', async (_, o) => {
    const h = setup(o);
    h.c.connect();
    await h.flush();
    expect(useVoiceIn.getState().model).not.toBeNull();
    expect(h.openMicrophone).not.toHaveBeenCalled();
    expect(h.sent('voice.open')).toHaveLength(0);
  });

  it('stopped before voice.status answers: no microphone opens afterwards', async () => {
    const h = setup({ settings: { wakeWord: true } });
    const stop = h.c.connect();
    stop();
    await h.flush();
    expect(useVoiceIn.getState().model).not.toBeNull();
    expect(h.openMicrophone).not.toHaveBeenCalled();
    expect(h.sent('voice.open')).toHaveLength(0);
  });

  it('off (the default): the microphone is never open between pushes', async () => {
    const h = setup();
    expect(DEFAULT_ORCHESTRATOR_SETTINGS.wakeWord).toBe(false);
    h.c.connect();
    await h.flush();
    await h.c.syncWake();
    expect(h.openMicrophone).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) {
      h.c.push(true);
      await h.flush();
      expect(h.open.size).toBe(1);
      h.advance(1000);
      h.c.push(false);
      await h.flush();
      // Between pushes: no stream, no session, and settings changes that are not the wake word open nothing.
      expect(h.open.size).toBe(0);
      h.setSettings({ startOnPartial: i % 2 === 0 });
      await h.c.syncWake();
      expect(h.open.size).toBe(0);
    }
    expect(h.openMicrophone).toHaveBeenCalledTimes(3);
    expect(h.sent('voice.open').map((x) => (x.input as { trigger: string }).trigger)).toEqual(['push', 'push', 'push']);
  });

  it('on: one microphone stream serves the wake word and the pushes; turning it off closes it', async () => {
    const h = setup({ settings: { wakeWord: true } });
    h.c.connect();
    await h.flush();
    await h.c.syncWake();
    await h.flush();
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'wake' } }]);
    expect(h.open.size).toBe(1);
    h.c.push(true);
    await h.flush();
    // The push takes over from the wake session on the same microphone.
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: true } }]);
    expect(h.sent('voice.open')[1]!.input).toEqual({ trigger: 'push' });
    h.advance(1000);
    h.c.push(false);
    await h.flush();
    expect(h.sent('voice.open')[2]!.input).toEqual({ trigger: 'wake' });
    expect(h.openMicrophone).toHaveBeenCalledTimes(1);
    expect(h.open.size).toBe(1);
    h.setSettings({ wakeWord: false });
    await h.c.syncWake();
    await h.flush();
    expect(h.open.size).toBe(0);
  });
});

describe('VoiceInController: which microphone', () => {
  const HEADSET = { deviceId: 'h1', label: 'Headset' };
  const USB = { deviceId: 'u1', label: 'USB microphone' };
  const DEFAULT = { deviceId: 'default', label: 'Default - Headset' };
  const CHOSEN = { microphoneId: 'u1', microphoneLabel: 'USB microphone' };
  const NOTICE = "USB microphone isn't connected. Listening with Headset instead.";
  type H = ReturnType<typeof setup>;
  const flush = async (h: H) => {
    for (let i = 0; i < 4; i++) await h.flush();
  };
  const down = async (h: H) => {
    h.c.push(true);
    await flush(h);
  };
  const up = async (h: H) => {
    h.advance(1000);
    h.c.push(false);
    await flush(h);
  };
  const start = async (o: Parameters<typeof setup>[0]) => {
    const h = setup(o);
    h.c.connect();
    await flush(h);
    await h.c.syncWake();
    await flush(h);
    return h;
  };
  const view = () => useVoiceIn.getState();

  it('connected: opens the chosen one, says nothing and saves nothing', async () => {
    const h = await start({ settings: CHOSEN, devices: [DEFAULT, HEADSET, USB] });
    await down(h);
    expect(h.asked()).toEqual(['u1']);
    expect(view()).toMatchObject({ micNotice: null, error: null });
    expect(h.sent('settings.update')).toEqual([]);
  });

  it('settings of 1.11.0 (an id, no name): opens it and saves its name', async () => {
    const h = await start({ settings: { microphoneId: 'u1' }, devices: [DEFAULT, HEADSET, USB] });
    await down(h);
    expect(h.asked()).toEqual(['u1']);
    expect(h.sent('settings.update').map((x) => x.input)).toEqual([{ patch: { orchestrator: CHOSEN } }]);
  });

  it('a new id under the same name: that device is used with no message, and its id is saved', async () => {
    const h = await start({ settings: { ...CHOSEN, wakeWord: true }, devices: [DEFAULT, HEADSET, { ...USB, deviceId: 'u2' }] });
    expect(h.asked()).toEqual(['u2']);
    expect(view()).toMatchObject({ micNotice: null, error: null });
    expect(h.sent('settings.update').map((x) => x.input)).toEqual([{ patch: { orchestrator: { microphoneId: 'u2', microphoneLabel: 'USB microphone' } } }]);
    // The saved id coming back from settings does not open it again.
    h.setSettings({ microphoneId: 'u2' });
    await h.c.syncMicrophone();
    expect(h.asked()).toEqual(['u2']);
  });

  it('two connected ones share the name: it does not guess, falls back and says so', async () => {
    const h = await start({ settings: CHOSEN, devices: [DEFAULT, HEADSET, { ...USB, deviceId: 'u2' }, { ...USB, deviceId: 'u3' }] });
    await down(h);
    expect(h.asked()).toEqual(['']);
    expect(view().micNotice).toBe('More than one connected microphone is called USB microphone. Listening with Headset; pick yours in Settings › Orchestrator.');
    expect(h.sent('settings.update')).toEqual([]);
  });

  it('missing: a press listens with a connected one, says so once per disappearance, and the choice stays', async () => {
    const h = await start({ settings: CHOSEN, devices: [DEFAULT, HEADSET] });
    await down(h);
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(1);
    expect(h.asked()).toEqual(['']);
    expect(view()).toMatchObject({ micNotice: NOTICE, error: null });
    await up(h);
    useVoiceIn.setState({ micNotice: null });
    await down(h);
    expect(h.asked()).toEqual(['', '']);
    expect(view().micNotice).toBeNull();
    await up(h);
    // Back: the next press uses it. Gone again: said again.
    h.connected([DEFAULT, HEADSET, USB]);
    await down(h);
    expect(h.asked().at(-1)).toBe('u1');
    await up(h);
    h.connected([DEFAULT, HEADSET]);
    await down(h);
    expect(view().micNotice).toBe(NOTICE);
    expect(h.sent('settings.update')).toEqual([]);
  });

  it('missing with no name saved', async () => {
    const h = await start({ settings: { microphoneId: 'gone' }, devices: [DEFAULT, HEADSET] });
    await down(h);
    expect(view().micNotice).toBe("Your chosen microphone isn't connected. Listening with Headset instead.");
  });

  it('wake word on a stand-in: a press keeps its stream while the chosen one is away, and switches once it is back', async () => {
    const h = await start({ settings: { ...CHOSEN, wakeWord: true }, devices: [DEFAULT, HEADSET] });
    expect(h.asked()).toEqual(['']);
    await down(h);
    await up(h);
    expect(h.asked()).toEqual(['']);
    expect(h.open.size).toBe(1);
    h.connected([DEFAULT, HEADSET, USB]);
    await down(h);
    expect(h.asked()).toEqual(['', 'u1']);
    expect(h.open.size).toBe(1);
    expect(view().micNotice).toBeNull();
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(1);
  });

  it('let go and pressed again while it looks for the chosen one: the new press still gets a microphone', async () => {
    const h = await start({ settings: CHOSEN, devices: [DEFAULT, HEADSET] });
    await down(h);
    h.emit({ kind: 'state', sessionId: 'v1', state: 'transcribing' });
    h.advance(1000);
    h.c.push(false);
    h.c.push(true);
    h.advance(1000);
    h.c.push(false);
    h.c.push(true);
    await flush(h);
    expect(h.open.size).toBe(1);
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(1);
  });

  it('wake word on: another microphone picked in Settings replaces the open stream, in the same session', async () => {
    const h = await start({ settings: { ...CHOSEN, wakeWord: true }, devices: [DEFAULT, HEADSET, USB] });
    h.setSettings({ microphoneId: 'h1', microphoneLabel: 'Headset' });
    await h.c.syncMicrophone();
    expect(h.asked()).toEqual(['u1', 'h1']);
    expect(h.open.size).toBe(1);
    expect(h.closed()).toBe(1);
    expect(h.sent('voice.open')).toHaveLength(1);
    h.speak();
    expect(h.sent('voice.audio')).toHaveLength(1);
    // System default.
    h.setSettings({ microphoneId: undefined, microphoneLabel: undefined });
    await h.c.syncMicrophone();
    expect(h.asked()).toEqual(['u1', 'h1', '']);
    expect(h.open.size).toBe(1);
  });

  it('a change in Settings opens nothing while no microphone is open', async () => {
    const h = await start({ settings: CHOSEN, devices: [DEFAULT, HEADSET, USB] });
    h.setSettings({ microphoneId: 'h1' });
    await h.c.syncMicrophone();
    expect(h.openMicrophone).not.toHaveBeenCalled();
  });

  it('no microphone at all: says so', async () => {
    const h = await start({ settings: CHOSEN, devices: [] });
    await down(h);
    expect(view()).toMatchObject({ error: 'No microphone was found.', micNotice: null });
    expect(h.sent('voice.open')).toEqual([]);
  });

  it('an error with an empty message still shows a line', async () => {
    const h = await start({});
    for (const [name, line] of [
      ['OverconstrainedError', 'No microphone was found.'],
      ['NotAllowedError', 'oIDE may not use the microphone. Allow it in your system settings, then try again.'],
      ['AbortError', MIC_NOT_OPENED],
    ] as const) {
      h.openMicrophone.mockRejectedValueOnce(Object.assign(new Error(''), { name }));
      await down(h);
      expect(view().error).toBe(line);
      await up(h);
    }
  });
});

describe('VoiceInController: "When I tap to talk, send" › "When I press again"', () => {
  const press = { tapSend: 'press' } as const;
  const view = () => useVoiceIn.getState();
  async function connected(o: Parameters<typeof setup>[0] = {}) {
    const h = setup({ ...o, settings: { ...press, ...o.settings } });
    h.c.connect();
    await h.flush();
    return h;
  }

  it('a tap says that the next press sends, the next press ends it; a hold and "When I pause" do not say so', async () => {
    const h = await connected();
    h.c.push(true);
    await h.flush();
    expect(view().pressSends).toBe(false);
    h.c.push(false);
    await h.flush();
    expect(view().pressSends).toBe(true);
    expect(h.sent('voice.tap')).toHaveLength(1);
    h.c.push(true);
    h.c.push(false);
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: false } }]);
    // The global shortcut opens a toggle at once.
    h.c.toggle();
    await h.flush();
    expect(h.sent('voice.open').at(-1)!.input).toEqual({ trigger: 'toggle' });
    expect(view().pressSends).toBe(true);
    h.c.toggle();
    await h.flush();
    expect(h.sent('voice.close')).toHaveLength(2);
    h.setSettings({ tapSend: 'pause' });
    h.c.toggle();
    await h.flush();
    expect(view().pressSends).toBe(false);
  });

  it('shows the time spoken and what went wrong with this message, until the next press', async () => {
    const h = await connected();
    h.c.toggle();
    await h.flush();
    h.emit({ kind: 'spoken', sessionId: 'v1', seconds: 31 });
    h.emit({ kind: 'spoken', sessionId: 'v9', seconds: 99 });
    h.emit({ kind: 'notice', sessionId: 'v1', notice: 'gap' });
    h.emit({ kind: 'notice', sessionId: 'v1', notice: 'gap' });
    h.emit({ kind: 'notice', sessionId: 'v9', notice: 'length' });
    expect(view()).toMatchObject({ spoken: 31, notices: ['gap'] });
    h.emit({ kind: 'notice', sessionId: 'v1', notice: 'quiet' });
    h.emit({ kind: 'state', sessionId: 'v1', state: 'idle' });
    h.emit({ kind: 'closed', sessionId: 'v1', reason: 'ended' });
    await h.flush();
    expect(view()).toMatchObject({ spoken: 0, notices: ['gap', 'quiet'] });
    expect(h.open.size).toBe(0);
    h.c.toggle();
    await h.flush();
    expect(view().notices).toEqual([]);
    // Nothing was sent: there is no message with a mark in it.
    h.emit({ kind: 'notice', sessionId: 'v2', notice: 'gap' });
    h.emit({ kind: 'error', sessionId: 'v2', message: 'The speech helper exited.' });
    expect(view()).toMatchObject({ notices: [], error: 'The speech helper exited.' });
  });

  it('Esc still drops the message while it is transcribed after the key was let go', async () => {
    const h = await connected();
    h.c.push(true);
    await h.flush();
    h.advance(TAP_MS + 5000);
    let done!: () => void;
    h.invoke.mockImplementationOnce(async (command: string, input: unknown) => {
      h.calls.push({ command, input });
      await new Promise<void>((r) => (done = r));
      return { ok: true };
    });
    h.c.push(false);
    h.emit({ kind: 'state', sessionId: 'v1', state: 'transcribing' });
    expect(view().state).toBe('transcribing');
    expect(h.c.cancel()).toBe(true);
    expect(h.sent('voice.close').map((x) => x.input)).toEqual([
      { sessionId: 'v1', cancel: false },
      { sessionId: 'v1', cancel: true },
    ]);
    done();
    await h.flush();
    expect(h.c.cancel()).toBe(false);
    expect(h.open.size).toBe(0);
  });

  describe('with a cloud voice', () => {
    const settings = { voiceMode: 'openai-realtime' } as const;

    it('main hears that a press is a hold once it is longer than a tap, and never for a tap', async () => {
      vi.useFakeTimers();
      const h = await connected({ settings });
      h.c.push(true);
      await h.flush();
      vi.advanceTimersByTime(TAP_MS - 1);
      expect(h.sent('voice.hold')).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(h.sent('voice.hold')).toEqual([{ command: 'voice.hold', input: { sessionId: 'v1' } }]);
      h.advance(TAP_MS + 500);
      h.c.push(false);
      await h.flush();
      h.c.push(true);
      await h.flush();
      h.c.push(false);
      vi.advanceTimersByTime(TAP_MS * 2);
      await h.flush();
      expect(h.sent('voice.tap')).toHaveLength(1);
      expect(h.sent('voice.hold')).toHaveLength(1);
      h.c.dispose();
    });

    it('a hold that is known before main answered reaches it after that', async () => {
      vi.useFakeTimers();
      const h = await connected({ settings });
      h.hang();
      h.c.push(true);
      await h.flush();
      vi.advanceTimersByTime(TAP_MS);
      expect(h.sent('voice.hold')).toEqual([]);
      await h.answer();
      expect(h.sent('voice.hold')).toEqual([{ command: 'voice.hold', input: { sessionId: 'v1' } }]);
      h.c.dispose();
    });

    it('without the speech model a tap offers its download', async () => {
      const h = await connected({ settings, installed: false });
      h.c.push(true);
      await h.flush();
      h.invoke.mockRejectedValueOnce(new Error('[needs_model] Download the speech model first.'));
      h.c.push(false);
      await h.flush();
      h.emit({ kind: 'closed', sessionId: 'v1', reason: 'ended' });
      await h.flush();
      expect(view().needsModel).toBe(true);
      expect(h.open.size).toBe(0);
    });
  });
});

describe('VoiceInController: web mode', () => {
  const settings = { wakeWord: true } as const;
  const web = async (o: Parameters<typeof setup>[0] = {}) => {
    const h = setup({ web: true, ...o });
    h.c.connect();
    await h.flush();
    return h;
  };
  /** From now on this command fails like this. */
  const failing = (h: ReturnType<typeof setup>, command: string, err: () => Error) => {
    const real = h.invoke.getMockImplementation()!;
    h.invoke.mockImplementation(async (c, input) => {
      const value = await real(c, input);
      if (c === command) throw err();
      return value;
    });
  };
  const closes = (h: ReturnType<typeof setup>) => h.sent('voice.close').map((x) => x.input);
  const pressed = (h: ReturnType<typeof setup>) => h.sent('voice.pressed').map((x) => (x.input as { outcome: string }).outcome);

  it('on a page without HTTPS a press only says so, and the wake word stays off', async () => {
    const h = await web({ needsHttps: true, settings });
    expect(useVoiceIn.getState().error).toBeNull();
    for (const down of [true, false]) h.c.push(down);
    await h.flush();
    expect(useVoiceIn.getState()).toMatchObject({ state: 'idle', opening: false, error: VOICE_PRESS_LINES['mic-needs-https'] });
    expect(pressed(h)).toEqual(['mic-needs-https']);
    expect(h.openMicrophone).not.toHaveBeenCalled();
    expect(h.sent('voice.open')).toEqual([]);
  });

  it("a refused permission points to the browser's site settings", async () => {
    const h = await web();
    h.openMicrophone.mockRejectedValueOnce(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }));
    h.c.push(true);
    await h.flush();
    expect(useVoiceIn.getState().error).toBe(VOICE_PRESS_LINES_WEB['mic-blocked']);
    expect(useVoiceIn.getState().error).toMatch(/browser/);
    expect(pressed(h)).toEqual(['mic-blocked']);
    expect(h.sent('voice.open')).toEqual([]);
  });

  it('audio that did not get through ends the session: said once, cancelled, and letting go sends nothing', async () => {
    const h = await web();
    h.c.push(true);
    await h.flush();
    failing(h, 'voice.audio', () => connectionLost(VOICE_LOST));
    h.speak();
    h.speak();
    await h.flush();
    expect(useVoiceIn.getState()).toMatchObject({ state: 'idle', error: VOICE_LOST });
    expect(h.open.size).toBe(0);
    h.advance(TAP_MS + 1000);
    h.c.push(false);
    await h.flush();
    expect(closes(h)).toEqual([{ sessionId: 'v1', cancel: true }]);
  });

  it('a dropped event stream ends what is being said, and the next press starts again', async () => {
    const h = await web();
    h.c.push(true);
    await h.flush();
    h.c.disconnected();
    await h.flush();
    expect(useVoiceIn.getState()).toMatchObject({ state: 'idle', error: VOICE_LOST });
    expect(closes(h)).toEqual([{ sessionId: 'v1', cancel: true }]);
    expect(h.open.size).toBe(0);
    h.c.push(false);
    h.c.push(true);
    await h.flush();
    expect(h.sent('voice.open')).toHaveLength(2);
    expect(useVoiceIn.getState()).toMatchObject({ state: 'listening', error: null });
  });

  it('one that drops while the words are being sent says that they may not have arrived', async () => {
    const h = await web();
    h.c.push(true);
    await h.flush();
    const real = h.invoke.getMockImplementation()!;
    h.invoke.mockImplementation((c, input) => (c === 'voice.close' && !(input as { cancel: boolean }).cancel ? (real(c, input), new Promise(() => undefined)) : real(c, input)) as never);
    h.advance(TAP_MS + 1000);
    h.c.push(false);
    await h.flush();
    h.c.disconnected();
    expect(useVoiceIn.getState().error).toBe(VOICE_MAYBE_LOST);
    expect(closes(h)).toEqual([{ sessionId: 'v1', cancel: false }, { sessionId: 'v1', cancel: true }]);
  });

  it('a dropped stream stops the wake word without a word; it listens again when the stream is back', async () => {
    const h = await web({ settings });
    expect(h.sent('voice.open')).toHaveLength(1);
    h.c.disconnected();
    await h.flush();
    expect(useVoiceIn.getState().error).toBeNull();
    expect(h.open.size).toBe(0);
    await h.c.reconnected();
    expect(h.sent('voice.open')).toHaveLength(2);
    expect(h.open.size).toBe(1);
  });

  it('wake word audio that does not get through is tried once more, never in a loop', async () => {
    const h = await web({ settings });
    h.advance(MIC_REOPEN_MS);
    failing(h, 'voice.audio', () => connectionLost(VOICE_LOST));
    for (let i = 0; i < 5; i++) {
      h.speak();
      await h.flush();
    }
    expect(h.sent('voice.open')).toHaveLength(2);
    expect(h.open.size).toBe(0);
    expect(useVoiceIn.getState().error).toBe(WAKE_STOPPED);
  });

  it('while another tab listens for the wake word, this one is quiet and its microphone off, until it is used', async () => {
    const h = setup({ web: true, settings });
    const real = h.invoke.getMockImplementation()!;
    let other = true;
    h.invoke.mockImplementation(async (c, input) => {
      const value = await real(c, input);
      if (c === 'voice.open' && other) throw new Error('[conflict] Another tab is listening.');
      return value;
    });
    h.c.connect();
    await h.flush();
    expect(h.sent('voice.open')).toHaveLength(1);
    expect(h.open.size).toBe(0);
    expect(useVoiceIn.getState()).toMatchObject({ state: 'idle', error: null });
    other = false;
    await h.c.syncWake();
    expect(useVoiceIn.getState().state).toBe('spotting');
    expect(h.open.size).toBe(1);
  });

  it('a tab that gets the focus while its request for the wake word is being refused asks once more', async () => {
    const h = setup({ web: true, settings });
    const real = h.invoke.getMockImplementation()!;
    let refusals = 0;
    h.invoke.mockImplementation(async (c, input) => {
      const value = await real(c, input);
      if (c !== 'voice.open' || refusals === 2) return value;
      // The focus comes while the server answers, before it knows of it.
      if (++refusals === 1) void h.c.syncWake();
      throw new Error('[conflict] Another tab is listening.');
    });
    h.c.connect();
    await h.flush();
    await h.flush();
    // Refused twice, and asked again only for the focus: never in a loop.
    expect(h.sent('voice.open')).toHaveLength(2);
    expect(h.open.size).toBe(0);
    await h.c.syncWake();
    expect(useVoiceIn.getState().state).toBe('spotting');
  });

  it('another tab that takes the microphone from a press is named; from the wake word it is not', async () => {
    const h = await web();
    h.c.push(true);
    await h.flush();
    h.emit({ kind: 'closed', sessionId: 'v1', reason: 'replaced' });
    expect(useVoiceIn.getState().error).toBe(OTHER_TAB_LISTENS);
    expect(h.open.size).toBe(0);
    h.c.dispose();

    const w = await web({ settings });
    useVoiceIn.setState({ error: null });
    w.emit({ kind: 'closed', sessionId: 'v1', reason: 'replaced' });
    expect(useVoiceIn.getState().error).toBeNull();
    expect(w.open.size).toBe(0);
  });

  it('a session whose end came before the answer to its start does not listen', async () => {
    const h = await web();
    const real = h.invoke.getMockImplementation()!;
    h.invoke.mockImplementation(async (c, input) => {
      const value = await real(c, input);
      if (c === 'voice.open') h.emit({ kind: 'closed', sessionId: 'v1', reason: 'replaced' });
      return value;
    });
    h.c.push(true);
    await h.flush();
    expect(useVoiceIn.getState()).toMatchObject({ state: 'idle', opening: false, error: OTHER_TAB_LISTENS });
    expect(h.open.size).toBe(0);
  });

  it("Cancel's answer that arrives after the event that ended the download does not bring the download back", async () => {
    const h = await web({ installed: false });
    const none = { ...MODEL, installed: false };
    h.invoke.mockImplementationOnce(async () => {
      h.emit({ kind: 'model', status: none });
      return { available: true, model: { ...none, download: { received: 1, total: 2 } } } as never;
    });
    await h.c.cancelDownload();
    expect(useVoiceIn.getState().model).toEqual(none);
  });

  it('a server that takes too long to start the session: what was said is dropped whole, never its start or end', async () => {
    const h = await web();
    const real = h.invoke.getMockImplementation()!;
    let answer!: () => void;
    h.invoke.mockImplementation(async (c, input) => {
      if (c === 'voice.open') await new Promise<void>((r) => (answer = r));
      return real(c, input);
    });
    h.c.push(true);
    await h.flush();
    // 2048 samples a time at 16 kHz.
    for (let ms = 0; ms <= OPENING_MAX_MS; ms += 128) h.speak();
    expect(useVoiceIn.getState()).toMatchObject({ state: 'idle', opening: false, error: OPENED_TOO_LATE });
    answer();
    await h.flush();
    expect(h.sent('voice.audio')).toEqual([]);
    expect(closes(h)).toEqual([{ sessionId: 'v1', cancel: true }]);
  });
});

describe('VoiceInController: another tab takes the wake word', () => {
  const replaced = async (h: ReturnType<typeof setup>, sessionId: string) => {
    h.emit({ kind: 'closed', sessionId, reason: 'replaced' });
    await h.flush();
  };

  it('just as this one gets the focus: it asks once more, never in a loop', async () => {
    const h = setup({ web: true, settings: { wakeWord: true } });
    h.c.connect();
    await h.flush();
    h.advance(60_000);
    await h.c.focused();
    await replaced(h, 'v1');
    expect(h.sent('voice.open')).toHaveLength(2);
    expect(h.open.size).toBe(1);
    await replaced(h, 'v2');
    expect(h.sent('voice.open')).toHaveLength(2);
    expect(h.open.size).toBe(0);
  });

  it('long after its focus: it leaves the slot to the other tab', async () => {
    const h = setup({ web: true, settings: { wakeWord: true } });
    h.c.connect();
    await h.flush();
    await h.c.focused();
    h.advance(WAKE_FOCUS_MS);
    await replaced(h, 'v1');
    expect(h.sent('voice.open')).toHaveLength(1);
    expect(h.open.size).toBe(0);
  });
});

describe('VoiceInController: the microphone button', () => {
  const view = () => useVoiceIn.getState();
  const pressed = (h: ReturnType<typeof setup>) => h.sent('voice.pressed').map((x) => x.input);
  const ready = async (o: Parameters<typeof setup>[0] = {}) => {
    const h = setup(o);
    h.c.connect();
    await h.flush();
    return h;
  };
  const listening = async (o: Parameters<typeof setup>[0] = {}) => {
    const h = await ready(o);
    h.c.tap();
    await h.flush();
    return h;
  };

  it('one tap listens with no hold, and the pause ends it as for a tapped shortcut', async () => {
    const h = await ready();
    h.c.tap();
    expect(view()).toMatchObject({ opening: true, pressed: true });
    await h.flush();
    expect(h.sent('voice.open')).toEqual([{ command: 'voice.open', input: { trigger: 'toggle' } }]);
    expect(view()).toMatchObject({ state: 'listening', opening: false, pressed: true, pressSends: false });
    expect(pressed(h)).toEqual([{ source: 'button', outcome: 'listening' }]);
    // No key is down: losing the focus ends nothing.
    h.c.push(false);
    expect(h.open.size).toBe(1);
    h.emit({ kind: 'closed', sessionId: 'v1', reason: 'ended' });
    await h.flush();
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.close')).toHaveLength(0);
  });

  it('"When I press again" counts for the button too', async () => {
    await listening({ settings: { tapSend: 'press' } });
    expect(view().pressSends).toBe(true);
  });

  it.each(['tap', 'send'] as const)('%s ends it and sends it once, and the view says so at once', async (how) => {
    const h = await listening();
    h.c[how]();
    expect(view().state).toBe('transcribing');
    h.c.send();
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: false } }]);
    expect(h.sent('voice.open')).toHaveLength(1);
    expect(h.open.size).toBe(0);
    expect(pressed(h).at(-1)).toEqual({ source: 'button', outcome: 'ended' });
  });

  it('Send never starts to listen', async () => {
    const h = await ready();
    h.c.send();
    await h.flush();
    expect(h.sent('voice.open')).toHaveLength(0);
    expect(pressed(h)).toEqual([]);
  });

  it('Cancel drops it, also while the microphone still opens', async () => {
    const h = await listening();
    h.c.cancel();
    expect(view()).toMatchObject({ state: 'idle', opening: false });
    await h.flush();
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: true } }]);

    h.hang();
    h.c.tap();
    await h.flush();
    expect(view().opening).toBe(true);
    h.c.cancel();
    expect(view().opening).toBe(false);
    await h.answer();
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.open')).toHaveLength(1);
  });

  it('makes the audio context in the press itself, before anything is waited for, and not for the wake word', async () => {
    const close = vi.fn(async () => undefined);
    const prepareAudio = vi.fn(() => ({ close }) as unknown as AudioContext);
    // A chosen microphone: the devices are listed before it opens.
    const h = await ready({ prepareAudio, settings: { wakeWord: true, microphoneId: 'usb', microphoneLabel: 'USB' }, devices: [{ deviceId: 'usb', label: 'USB' }] });
    expect(h.open.size).toBe(1);
    expect(prepareAudio).not.toHaveBeenCalled();
    h.setSettings({ wakeWord: false });
    await h.c.syncWake();
    h.c.tap();
    expect(prepareAudio).toHaveBeenCalledTimes(1);
    await h.flush();
    // This microphone did not take it: it does not stay open.
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('without HTTPS it only says so', async () => {
    const h = await listening({ web: true, needsHttps: true });
    expect(view()).toMatchObject({ opening: false, error: VOICE_PRESS_LINES['mic-needs-https'] });
    expect(VOICE_PRESS_LINES['mic-needs-https']).toContain('https://');
    expect(h.opened).not.toHaveBeenCalled();
    expect(pressed(h)).toEqual([{ source: 'button', outcome: 'mic-needs-https' }]);
  });
});

describe('VoiceInController: a touch device leaves the page', () => {
  const view = () => useVoiceIn.getState();
  async function left(o: Parameters<typeof setup>[0], before: (h: ReturnType<typeof setup>) => void | Promise<void>) {
    const h = setup(o);
    h.c.connect();
    await h.flush();
    await before(h);
    await h.flush();
    h.c.leave();
    // At once: the page may be frozen before anything answers.
    expect(h.open.size).toBe(0);
    await h.flush();
    return h;
  }

  it('closes the microphone, drops what was said and says so', async () => {
    const h = await left({}, (x) => x.c.tap());
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: true } }]);
    await h.c.comeBack();
    expect(view()).toMatchObject({ state: 'idle', error: LEFT_THE_PAGE });
    expect(h.open.size).toBe(0);
  });

  it('while the microphone still opens: it is closed when it comes', async () => {
    const h = await left({}, (x) => {
      x.hang();
      x.c.tap();
    });
    await h.answer();
    expect(h.open.size).toBe(0);
    expect(h.sent('voice.open')).toHaveLength(0);
    expect(view().error).toBe(LEFT_THE_PAGE);
    expect(h.sent('voice.pressed').map((x) => x.input)).toEqual([{ source: 'button', outcome: 'cancelled' }]);
  });

  it('a request that was complete is still sent', async () => {
    const h = await left({}, async (x) => {
      x.c.tap();
      await x.flush();
      x.emit({ kind: 'state', sessionId: 'v1', state: 'transcribing' });
    });
    expect(h.sent('voice.close')).toEqual([{ command: 'voice.close', input: { sessionId: 'v1', cancel: false } }]);
    expect(view().error).toBeNull();
  });

  it('the wake word stops quietly, does not start in the background, and is back on return', async () => {
    const h = await left({ settings: { wakeWord: true } }, () => undefined);
    expect(h.sent('voice.open')).toHaveLength(1);
    expect(view().error).toBeNull();
    await h.c.syncWake();
    expect(h.sent('voice.open')).toHaveLength(1);
    await h.c.comeBack();
    expect(h.sent('voice.open')).toHaveLength(2);
    expect(h.open.size).toBe(1);
  });

  it('with the wake word on, the line about the dropped request stays when it listens again', async () => {
    const h = await left({ settings: { wakeWord: true } }, (x) => x.c.tap());
    await h.c.comeBack();
    expect(h.open.size).toBe(1);
    expect(view()).toMatchObject({ state: 'spotting', pressed: false, error: LEFT_THE_PAGE });
  });
});
