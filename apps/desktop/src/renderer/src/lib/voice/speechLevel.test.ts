import { describe, expect, it } from 'vitest';
import { SpeechLevel } from './speechLevel';

const RATE = 1000;
/** `ms` of a constant amplitude (its RMS), at 1000 samples a second. */
const tone = (ms: number, amplitude: number) => new Float32Array(ms).fill(amplitude);
const join = (...parts: Float32Array[]) => new Float32Array(parts.flatMap((p) => [...p]));

describe('SpeechLevel', () => {
  it('gives each 50 ms slice its own loudness, from 0 to at most 1', () => {
    const s = new SpeechLevel();
    s.add(join(tone(50, 0.1), tone(50, -0.02), tone(50, 0), tone(20, 0.9)), RATE, 0);
    const loud = s.levelAt(0.02);
    const quiet = s.levelAt(0.07);
    expect(quiet).toBeGreaterThan(0);
    expect(loud).toBeCloseTo(quiet * 5, 5);
    expect(loud).toBeLessThan(1);
    expect(s.levelAt(0.12)).toBe(0);
    // The last slice is shorter than 50 ms.
    expect(s.levelAt(0.16)).toBe(1);
    expect(s.levelAt(0.18)).toBe(0);
  });

  it('is 0 before the audio starts, in a gap and after the end', () => {
    const s = new SpeechLevel();
    s.add(tone(100, 0.1), RATE, 1);
    s.add(tone(100, 0.1), RATE, 2);
    expect(s.levelAt(0.9)).toBe(0);
    expect(s.levelAt(1.05)).toBeGreaterThan(0);
    expect(s.levelAt(1.5)).toBe(0);
    expect(s.levelAt(2.05)).toBeGreaterThan(0);
    expect(s.levelAt(2.2)).toBe(0);
  });

  it('goes from one piece to the next when they play back to back', () => {
    const s = new SpeechLevel();
    s.add(tone(100, 0.1), RATE, 0);
    s.add(tone(100, 0.05), RATE, 0.1);
    const first = s.levelAt(0.09);
    const second = s.levelAt(0.11);
    expect(second).toBeGreaterThan(0);
    expect(first).toBeCloseTo(second * 2, 5);
  });

  it('forgets everything on clear', () => {
    const s = new SpeechLevel();
    s.add(tone(100, 0.1), RATE, 0);
    s.clear();
    expect(s.levelAt(0.05)).toBe(0);
  });

  it('drops the slices that have played, and keeps the rest', () => {
    const s = new SpeechLevel();
    s.add(tone(1000, 0.1), RATE, 0);
    expect(s.levelAt(0.02)).toBeGreaterThan(0);
    expect(s.levelAt(0.52)).toBeGreaterThan(0);
    // The clock never goes back: what was there is gone.
    expect(s.levelAt(0.02)).toBe(0);
    expect(s.levelAt(0.97)).toBeGreaterThan(0);
    expect((s as unknown as { slices: unknown[] }).slices).toHaveLength(1);
  });
});
