import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, type OrchestratorSettings, type VoiceEvent, type VoiceModelStatus } from '@oide/protocol';
import type { MicrophoneStream } from './microphone';
import { TAP_MS, useVoiceIn, VOICE_NOT_SET_UP, VoiceInController } from './voiceIn';

/**
 * Voice in, the window's side (ADR 0060): push-to-talk start and stop, a tap that toggles, Esc, and the wake word:
 * off, the microphone is never open between pushes; on, one microphone stream serves the wake word and the pushes.
 */

const MODEL: VoiceModelStatus = { model: 'whisper-base', label: 'Whisper base', bytes: 160_609_290, installed: true };

function setup(o: { settings?: Partial<OrchestratorSettings>; installed?: boolean } = {}) {
  let t = 0;
  let settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true, ...o.settings };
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
  const open = new Set<{ emit(s: Float32Array): void }>();
  const opened = vi.fn();
  const openMicrophone = vi.fn(async (): Promise<MicrophoneStream> => {
    opened();
    const subs = new Set<(s: Float32Array) => void>();
    const mic = {
      emit: (s: Float32Array) => subs.forEach((cb) => cb(s)),
      onAudio: (cb: (s: Float32Array) => void) => {
        subs.add(cb);
        return () => subs.delete(cb);
      },
      level: 0,
      close: () => {
        open.delete(mic);
        subs.clear();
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
    settings: () => settings,
    openMicrophone,
    isMac: false,
    now: () => t,
  });
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  return {
    c,
    calls,
    open,
    opened,
    openMicrophone,
    flush,
    advance: (ms: number) => (t += ms),
    emit: (e: VoiceEvent) => listener?.(e),
    sent: (command: string) => calls.filter((x) => x.command === command),
    setSettings: (p: Partial<OrchestratorSettings>) => (settings = { ...settings, ...p }),
    speak: () => [...open].forEach((m) => m.emit(new Float32Array(2048).fill(0.2))),
  };
}

beforeEach(() => useVoiceIn.setState({ state: 'idle', partial: '', last: null, level: 0, model: null, needsModel: false, declined: false, waiting: false, error: null }));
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
    h.emit({ kind: 'final', text: 'Create a design for this brief.', sent: true });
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
