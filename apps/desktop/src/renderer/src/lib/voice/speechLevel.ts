/**
 * How loud the orchestrator's voice is right now, so its circle moves with it (wiki orchestrator.md › The top bar button).
 * Both players (voiceOut.ts, realtimeVoice.ts) hold the samples they schedule, so the loudness is worked out here, in the
 * window; it is never sent or stored.
 */

/** The length of one loudness slice, and how often a player reports the level. */
export const SPEECH_SLICE_MS = 50;

/** The RMS shown as level 1. Kokoro's loud syllables measure 0.09 to 0.12; the cloud voices are somewhat louder. */
const FULL_RMS = 0.125;

interface Slice {
  from: number;
  to: number;
  level: number;
}

/** The loudness of scheduled audio over time (seconds on the audio clock). */
export class SpeechLevel {
  private slices: Slice[] = [];

  /** Add a piece of audio that starts at `at`. Pieces are added in the order they play. */
  add(samples: Float32Array, sampleRate: number, at: number): void {
    const size = Math.max(1, Math.round((sampleRate * SPEECH_SLICE_MS) / 1000));
    for (let start = 0; start < samples.length; start += size) {
      const end = Math.min(start + size, samples.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += samples[i]! ** 2;
      const rms = Math.sqrt(sum / (end - start));
      this.slices.push({ from: at + start / sampleRate, to: at + end / sampleRate, level: Math.min(1, rms / FULL_RMS) });
    }
  }

  /** The level (0..1) at `time`, 0 in a gap. The clock only goes forward: slices that ended by then are dropped. */
  levelAt(time: number): number {
    const next = this.slices.findIndex((s) => s.to > time);
    this.slices.splice(0, next < 0 ? this.slices.length : next);
    const slice = this.slices[0];
    return slice && slice.from <= time ? slice.level : 0;
  }

  clear(): void {
    this.slices = [];
  }
}

/** Reports the level of what a player plays every `SPEECH_SLICE_MS`, from the first `add` until `stop`. */
export class SpeechLevelReporter {
  private readonly levels = new SpeechLevel();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    /** The audio clock, in seconds. */
    private readonly clock: () => number,
    private readonly report: ((level: number) => void) | undefined,
  ) {}

  add(samples: Float32Array, sampleRate: number, at: number): void {
    if (!this.report) return;
    this.levels.add(samples, sampleRate, at);
    this.timer ??= setInterval(() => this.report?.(this.levels.levelAt(this.clock())), SPEECH_SLICE_MS);
  }

  /** Nothing plays any more: forget what was queued and report 0, once. */
  stop(): void {
    this.levels.clear();
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.report?.(0);
  }
}
