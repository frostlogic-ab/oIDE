import { afterEach, describe, expect, it, vi } from 'vitest';
import { floatToPcm16, type RealtimeVoiceEvent } from '@oide/protocol';
import { pcmToSamples, RealtimeVoicePlayer, type PlayerAudio } from './realtimeVoice';

/** The cloud realtime voice, the window's side (wiki realtime-voice.md): play in order, stop on barge-in, toast on fallback. */

function fakeAudio() {
  const sources: Array<{ start: number; stopped: boolean; duration: number; onended: (() => void) | null }> = [];
  const audio: PlayerAudio = {
    currentTime: 1,
    destination: {},
    createBuffer: (_c, length, rate) => {
      const data = new Float32Array(length);
      return { getChannelData: () => data, duration: length / rate };
    },
    createBufferSource: () => {
      const s = { start: -1, stopped: false, duration: 0, onended: null as (() => void) | null };
      sources.push(s);
      return {
        buffer: null as unknown,
        connect: () => undefined,
        start(when: number) {
          s.start = when;
          s.duration = (this.buffer as { duration: number }).duration;
        },
        stop: () => (s.stopped = true),
        set onended(fn: (() => void) | null) {
          s.onended = fn;
        },
        get onended() {
          return s.onended;
        },
      };
    },
  };
  return { audio, sources };
}

const b64 = (n: number) => btoa(String.fromCharCode(...floatToPcm16(new Float32Array(n).fill(0.25))));

function setup() {
  const { audio, sources } = fakeAudio();
  let listener: ((e: RealtimeVoiceEvent) => void) | undefined;
  const toast = vi.fn();
  const speaking = vi.fn();
  const level = vi.fn<(level: number) => void>();
  const player = new RealtimeVoicePlayer({
    bridge: { on: ((event: string, cb: (e: RealtimeVoiceEvent) => void) => ((listener = event === 'realtime.event' ? cb : listener), () => (listener = undefined))) as never },
    audio: () => audio,
    toast,
    speaking,
    level,
  });
  const off = player.connect();
  return { emit: (e: RealtimeVoiceEvent) => listener!(e), audio: audio as { currentTime: number }, sources, toast, speaking, level, off };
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
    h.sources[0]!.onended!();
    expect(vi.getTimerCount()).toBe(1);
    h.sources[1]!.onended!();
    expect(h.level).toHaveBeenLastCalledWith(0);
    expect(vi.getTimerCount()).toBe(0);

    chunk();
    expect(run(100).at(-1)).toBeGreaterThan(0);
    h.emit({ kind: 'audio-stop' });
    expect(h.level).toHaveBeenLastCalledWith(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(run(200)).toEqual([]);
  });
});
