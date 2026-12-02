import { describe, expect, it } from 'vitest';
import { addSample, classifyFailure, failingTestFiles, hasCodeFailure, hasLoadSymptom, typicalMs, type FailedCheck } from './check-failures.js';

const failed = (output: string, extra: { status?: 'failed' | 'timed-out'; durationMs?: number; typicalMs?: number; firstTryMs?: number } = {}): FailedCheck => ({
  check: { id: 'test', status: extra.status ?? 'failed', ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}) },
  output,
  ...(extra.typicalMs !== undefined ? { typicalMs: extra.typicalMs } : {}),
  ...(extra.firstTryMs !== undefined ? { firstTryMs: extra.firstTryMs } : {}),
});

describe('classifyFailure', () => {
  it('only timeouts and EPERM, at 3x the usual time: environment', () => {
    const out = ' FAIL  src/a.test.ts > logs in\nError: Test timed out in 5000ms.\n FAIL  src/b.test.ts\nError: EPERM: operation not permitted, rename';
    expect(classifyFailure([failed(out, { durationMs: 180_000, typicalMs: 60_000 })])).toBe('slow');
    expect(classifyFailure([failed(out)])).toBe('load-errors');
  });

  it('a check that hit its own timeout: environment', () => {
    expect(classifyFailure([failed('still running...', { status: 'timed-out' })])).toBe('timeout');
  });

  it('a slow first try counts too (the rerun by files is short)', () => {
    expect(classifyFailure([failed('boom', { durationMs: 1000, firstTryMs: 90_000, typicalMs: 40_000 })])).toBe('slow');
  });

  it('a short check over twice its time by ordinary jitter is not slow: the excess must be 30 s or more', () => {
    // A wiki:lint-style check: 0.7 s usually, 1.5 s with agents running, failing on a broken link.
    expect(classifyFailure([failed('docs/wiki/pages/a.md: broken link ../b.md', { durationMs: 1500, typicalMs: 700 })])).toBeUndefined();
    expect(classifyFailure([failed('boom', { durationMs: 45_000, typicalMs: 20_000 })])).toBeUndefined();
    expect(classifyFailure([failed('boom', { durationMs: 50_000, typicalMs: 20_000 })])).toBe('slow');
  });

  it('a worker that failed to start, or a locked file: environment', () => {
    expect(classifyFailure([failed('Error: [vitest-pool]: Timeout starting forks runner.')])).toBe('load-errors');
    expect(classifyFailure([failed('Error: EBUSY: resource busy or locked')])).toBe('load-errors');
  });

  it('a real assertion failure is the code, even slow, timed out or next to load errors', () => {
    const out = 'FAIL src/a.test.ts > adds\nAssertionError: expected 2 to be 3\nError: EPERM';
    expect(classifyFailure([failed(out, { durationMs: 99_000, typicalMs: 1000 })])).toBeUndefined();
    expect(classifyFailure([failed(out), failed('x', { status: 'timed-out' })])).toBeUndefined();
    expect(classifyFailure([failed('src/x.ts(3,1): error TS2345: Argument of type')])).toBeUndefined();
    expect(classifyFailure([failed('    expect(received).toBe(expected)')])).toBeUndefined();
  });

  it('a plain failure without load symptoms, at its usual speed, is the code', () => {
    expect(classifyFailure([failed('boom', { durationMs: 1000, typicalMs: 1000 })])).toBeUndefined();
    // One check with load errors, another with a plain failure: not every failure is load.
    expect(classifyFailure([failed('Error: EPERM'), failed('boom')])).toBeUndefined();
    expect(classifyFailure([])).toBeUndefined();
  });

  it('no typical duration yet: slowness says nothing', () => {
    expect(classifyFailure([failed('boom', { durationMs: 99_000 })])).toBeUndefined();
  });
});

describe('typical durations', () => {
  it('is the median of the last passes, once there are 3', () => {
    expect(typicalMs(undefined)).toBeUndefined();
    expect(typicalMs([100, 200])).toBeUndefined();
    expect(typicalMs([300, 100, 200])).toBe(200);
    let s: number[] = [];
    for (const ms of [1, 2, 3, 4, 5, 6, 7]) s = addSample(s, ms);
    expect(s).toEqual([3, 4, 5, 6, 7]);
  });
});

describe('failingTestFiles', () => {
  it('reads Vitest and Jest failure lines, not passing files', () => {
    const out = [
      ' ✓ src/ok.test.ts (3 tests) 20ms',
      ' ❯ src/a.test.ts (4 tests | 1 failed) 30ms',
      ' ❯ src/fine.test.ts (2 tests) 10ms',
      ' FAIL  packages/x/src/b.spec.tsx > renders',
      'FAIL src\\win\\c.test.ts',
      ' × src/d.test.mts > adds',
    ].join('\n');
    expect(failingTestFiles(out)).toEqual(['packages/x/src/b.spec.tsx', 'src/a.test.ts', 'src/d.test.mts', 'src/win/c.test.ts']);
    expect(failingTestFiles('src/a.ts  1:1 error no-unused-vars')).toEqual([]);
  });

  it('symptom matchers', () => {
    expect(hasLoadSymptom('Hook timed out in 10000ms')).toBe(true);
    expect(hasLoadSymptom('boom')).toBe(false);
    expect(hasCodeFailure('AssertionError: expected true to be false')).toBe(true);
    expect(hasCodeFailure('Error: Test timed out in 5000ms')).toBe(false);
  });
});
