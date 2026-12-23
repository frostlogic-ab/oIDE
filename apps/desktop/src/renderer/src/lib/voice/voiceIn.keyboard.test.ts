// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, type OrchestratorSettings } from '@oide/protocol';
import type { MicrophoneStream } from './microphone';
import { useVoiceIn, VoiceInController } from './voiceIn';

/**
 * Push-to-talk with real KeyboardEvents, as the window's capture handler passes them. Their key and modifier fields
 * are prototype getters, not own properties, so a handler that spreads the event loses them (it threw on every key).
 */

function setup() {
  const settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true };
  const sent: string[] = [];
  let next = 1;
  const invoke = vi.fn(async (command: string) => {
    sent.push(command);
    if (command === 'voice.status') return { available: true, model: { model: 'whisper-base', label: 'Whisper base', bytes: 1, installed: true } };
    if (command === 'voice.open') return { sessionId: `v${next++}` };
    return { ok: true };
  });
  const openMicrophone = vi.fn(
    async (): Promise<MicrophoneStream> => ({ onAudio: () => () => undefined, onEnded: () => () => undefined, level: 0, close: () => undefined }) as unknown as MicrophoneStream,
  );
  let t = 0;
  const c = new VoiceInController({
    bridge: { invoke: invoke as never, on: (() => () => undefined) as never },
    settings: () => settings,
    openMicrophone,
    listMicrophones: async () => [],
    isMac: false,
    now: () => t,
  });
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  return { c, sent, flush, advance: (ms: number) => (t += ms) };
}

describe('VoiceInController: real KeyboardEvents', () => {
  it('Ctrl+Space held then released opens and closes a session without throwing', async () => {
    useVoiceIn.setState({ state: 'idle', needsModel: false, declined: false, waiting: false, error: null });
    const h = setup();
    h.c.connect();
    await h.flush();
    expect(h.c.onKey(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true }))).toBe(false);
    expect(h.c.onKey(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))).toBe(false);
    expect(h.c.onKey(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true }))).toBe(true);
    expect(h.c.onKey(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, repeat: true }))).toBe(true);
    await h.flush();
    h.advance(800);
    expect(h.c.onKey(new KeyboardEvent('keyup', { key: ' ', code: 'Space', ctrlKey: true }))).toBe(true);
    await h.flush();
    expect(h.sent.filter((s) => s === 'voice.open')).toHaveLength(1);
    expect(h.sent.filter((s) => s === 'voice.close')).toHaveLength(1);
  });

  it('releasing the modifier first also ends the hold', async () => {
    const h = setup();
    h.c.connect();
    await h.flush();
    expect(h.c.onKey(new KeyboardEvent('keydown', { key: ' ', ctrlKey: true }))).toBe(true);
    await h.flush();
    h.advance(800);
    expect(h.c.onKey(new KeyboardEvent('keyup', { key: 'Control' }))).toBe(false);
    await h.flush();
    expect(h.sent.filter((s) => s === 'voice.close')).toHaveLength(1);
  });
});
