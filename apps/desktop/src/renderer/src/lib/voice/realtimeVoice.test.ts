import { afterEach, describe, expect, it, vi } from 'vitest';
import { floatToPcm16, type RealtimeVoiceEvent } from '@oide/protocol';
import { pcmToSamples, RealtimeVoicePlayer, useRealtimeVoice } from './realtimeVoice';
import { useVoiceOut, type OutputState } from './voiceOut';

/** The cloud realtime voice, the window's side (wiki realtime-voice.md): play in order, stop on barge-in, toast on fallback. */

function fakeAudio(web: boolean) {
  const sources: Array<{ start: number; stopped: boolean; ended(): void }> = [];
  const outputs = new Set<(state: OutputState) => void>();
  const audio = {
    currentTime: 1,
    play: (samples: Float32Array, rate: number, at: number, onEnded: () => void) => {
      const s = { start: at, stopped: false, ended: onEnded };
      sources.push(s);
      return { duration: samples.length / rate, stop: () => void (s.stopped = true) };
    },
    earcon: () => undefined,
    ...(web ? { output: () => state, onOutput: (fn: (s: OutputState) => void) => (outputs.add(fn), () => outputs.delete(fn)) } : {}),
  };
  let state: OutputState = 'starting';
  const setOutput = (next: OutputState) => {
    state = next;
    for (const fn of outputs) fn(next);
  };
  return { audio, sources, setOutput };
}

const b64 = (n: number) => btoa(String.fromCharCode(...floatToPcm16(new Float32Array(n).fill(0.25))));

function setup(web = false) {
  const { audio, sources, setOutput } = fakeAudio(web);
  let listener: ((e: RealtimeVoiceEvent) => void) | undefined;
  const toast = vi.fn();
  const speaking = vi.fn();
  const level = vi.fn<(level: number) => void>();
  const player = new RealtimeVoicePlayer({
    bridge: { on: ((event: string, cb: (e: RealtimeVoiceEvent) => void) => ((listener = event === 'realtime.event' ? cb : listener), () => (listener = undefined))) as never },
    audio,
    toast,
    speaking,
    level,
  });
  const off = player.connect();
  return { emit: (e: RealtimeVoiceEvent) => listener!(e), audio, setOutput, player, sources, toast, speaking, level, off };
}

describe('RealtimeVoicePlayer', () => {
  afterEach(() => void vi.useRealTimers());

  it('decodes 16-bit PCM', () => {
    expect(Array.from(pcmToSamples(b64(3)))).toEqual([0.25, 0.25, 0.25].map((x) => Math.round(x * 0x7fff) / 0x8000));
  });

  it("plays the model's voice back to back and stops it all on barge-in", () => {
    const h = setup();
    h.emit({ kind: 'audio', pcm: b64(2400), rate: 24_000 });
    h.emit({ kind: 'audio', pcm: b64(2400), rate: 24_000 });
    expect(h.sources).toHaveLength(2);
    expect(h.sources[1]!.start).toBeCloseTo(h.sources[0]!.start + 0.1, 5);
    expect(h.speaking).toHaveBeenLastCalledWith(true);
    h.emit({ kind: 'audio-stop' });
    expect(h.sources.every((s) => s.stopped)).toBe(true);
    expect(h.speaking).toHaveBeenLastCalledWith(false);
  });

  it('shows a toast when the cloud voice falls back to local voice', () => {
    const h = setup();
    h.emit({ kind: 'fallback', provider: 'gemini-live', reason: 'refused' });
    expect(h.toast).toHaveBeenCalledWith('Using local voice: Gemini Live refused your API key.');
  });

  it('reports how loud the voice is while it plays, then 0 with no timer left, at the end and on a stop', () => {
    vi.useFakeTimers();
    const h = setup();
    const run = (ms: number) => {
      h.level.mockClear();
      for (let t = 0; t < ms; t += 10) {
        h.audio.currentTime += 0.01;
        vi.advanceTimersByTime(10);
      }
      return h.level.mock.calls.map(([l]) => l);
    };
    const chunk = () => h.emit({ kind: 'audio', pcm: b64(4800), rate: 24_000 });

    chunk();
    chunk();
    const during = run(400);
    expect(during).toHaveLength(8);
    expect(during.every((l) => l > 0 && l <= 1)).toBe(true);
    h.sources[0]!.ended();
    expect(vi.getTimerCount()).toBe(1);
    h.sources[1]!.ended();
    expect(h.level).toHaveBeenLastCalledWith(0);
    expect(vi.getTimerCount()).toBe(0);

    chunk();
    expect(run(100).at(-1)).toBeGreaterThan(0);
    h.emit({ kind: 'audio-stop' });
    expect(h.level).toHaveBeenLastCalledWith(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(run(200)).toEqual([]);
  });

  describe('in a browser tab', () => {
    const chunk = { kind: 'audio', pcm: b64(2400), rate: 24_000 } as const;
    afterEach(() => useVoiceOut.setState({ blocked: false }));

    it('keeps what comes while the sound starts, and plays it in order once it is on', () => {
      const h = setup(true);
      h.emit(chunk);
      h.emit(chunk);
      expect(h.sources).toEqual([]);
      h.setOutput('ready');
      expect(h.sources.map((s) => s.start.toFixed(2))).toEqual(['1.03', '1.13']);
      expect(useVoiceOut.getState().blocked).toBe(false);
    });

    it('drops what the browser blocks and says so; after an input it plays again', () => {
      const h = setup(true);
      h.emit(chunk);
      h.setOutput('blocked');
      h.emit(chunk);
      expect(h.sources).toEqual([]);
      expect(useVoiceOut.getState().blocked).toBe(true);
      h.setOutput('ready');
      expect(h.sources).toEqual([]);
      expect(useVoiceOut.getState().blocked).toBe(false);
      h.emit(chunk);
      expect(h.sources).toHaveLength(1);
    });

    it('falls silent when the connection to the server drops, and no longer counts as connected', () => {
      const h = setup(true);
      h.setOutput('ready');
      h.emit({ kind: 'connection', provider: 'gemini-live', state: 'open' });
      h.emit(chunk);
      expect(useRealtimeVoice.getState().active).toBe(true);
      h.player.disconnected();
      expect(h.sources[0]!.stopped).toBe(true);
      expect(h.speaking).toHaveBeenLastCalledWith(false);
      expect(useRealtimeVoice.getState().active).toBe(false);
    });
  });
});
