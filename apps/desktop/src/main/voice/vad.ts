import { VOICE_SAMPLE_RATE } from '@oide/protocol';

/**
 * Voice activity detection for voice in (ADR 0060, wiki voice-in.md): an energy detector with an adaptive noise
 * floor, over 30 ms frames of the 16 kHz stream. It marks where speech starts and how long the person has been
 * quiet, which ends an utterance at a pause and lets spoken replies stop when the person talks over them (barge-in).
 *
 * A frame is speech when its RMS is well above the noise floor (`ratio`) and above an absolute minimum; speech
 * starts after `startFrames` speech frames in a row (a click or a cough is not speech). The floor follows the room
 * slowly while nobody speaks.
 */

export const VAD_FRAME = Math.round(VOICE_SAMPLE_RATE * 0.03);
export const VAD_FRAME_MS = 30;

export interface VadOptions {
  /** Speech: RMS above `ratio` times the noise floor. */
  ratio?: number;
  /** Speech: RMS above this, whatever the floor (digital silence has a floor of 0). */
  minRms?: number;
  /** Speech frames in a row before speech starts. */
  startFrames?: number;
}

export interface VadFrame {
  /** This frame alone is loud enough to be speech (a click is loud too). */
  loud: boolean;
  /** Speech in this frame (after the start hold). */
  speaking: boolean;
  /** Speech started at this frame. */
  started: boolean;
  /** Quiet since the last speech frame, ms (0 while speaking). */
  silenceMs: number;
}

export class EnergyVad {
  private noise = 0.002;
  private run = 0;
  private active = false;
  private quietFrames = 0;
  private carry = new Float32Array(0);
  private readonly ratio: number;
  private readonly minRms: number;
  private readonly startFrames: number;
  /** Speech was heard since `reset` (an utterance with none is not transcribed). */
  heard = false;

  constructor(o: VadOptions = {}) {
    this.ratio = o.ratio ?? 3;
    this.minRms = o.minRms ?? 0.01;
    this.startFrames = o.startFrames ?? 3;
  }

  /** Feed samples; one result per whole frame (leftover samples wait for the next chunk). */
  push(samples: Float32Array): VadFrame[] {
    const buf = this.carry.length ? concat(this.carry, samples) : samples;
    const out: VadFrame[] = [];
    let i = 0;
    for (; i + VAD_FRAME <= buf.length; i += VAD_FRAME) out.push(this.frame(buf.subarray(i, i + VAD_FRAME)));
    this.carry = buf.slice(i);
    return out;
  }

  /** Quiet since the last speech, ms. */
  get silenceMs(): number {
    return this.quietFrames * VAD_FRAME_MS;
  }

  get speaking(): boolean {
    return this.active;
  }

  /** A new utterance: forget speech heard so far (the noise floor is kept). */
  reset(): void {
    this.heard = false;
    this.active = false;
    this.run = 0;
    this.quietFrames = 0;
  }

  private frame(f: Float32Array): VadFrame {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i]! * f[i]!;
    const rms = Math.sqrt(sum / f.length);
    const loud = rms > this.minRms && rms > this.noise * this.ratio;
    let started = false;
    if (loud) {
      this.run++;
      if (!this.active && this.run >= this.startFrames) {
        this.active = true;
        started = true;
        this.heard = true;
      }
      if (this.active) this.quietFrames = 0;
    } else {
      this.run = 0;
      // The floor follows the room while nobody speaks: falls fast, rises slowly.
      this.noise = rms < this.noise ? this.noise * 0.9 + rms * 0.1 : this.noise * 0.995 + rms * 0.005;
      this.quietFrames++;
      // A short dip inside a word is not the end of speech: speech stays on for 300 ms of quiet.
      if (this.active && this.quietFrames * VAD_FRAME_MS >= 300) this.active = false;
    }
    return { loud, speaking: this.active, started, silenceMs: this.active ? 0 : this.quietFrames * VAD_FRAME_MS };
  }
}

export function concat(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
