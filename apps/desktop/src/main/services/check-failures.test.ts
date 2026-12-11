import { describe, expect, it } from 'vitest';
import { addSample, classifyFailure, failingExcerpt, FAST_CHECK_MS, fastCheckIds, isFastCheck, failingTestFiles, failureOutput, hasCodeFailure, hasLoadSymptom, typicalMs, type FailedCheck } from './check-failures.js';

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

describe('fast checks (gate batches: fast checks first)', () => {
  it('a check with no typical duration yet is slow', () => {
    expect(isFastCheck(undefined)).toBe(false);
    expect(isFastCheck([])).toBe(false);
    // Two passing runs are not enough to know its typical duration.
    expect(isFastCheck([500, 500])).toBe(false);
    expect(fastCheckIds(['typecheck', 'test'], {})).toEqual([]);
    expect(fastCheckIds(['typecheck', 'test'], undefined)).toEqual([]);
    expect(fastCheckIds(['typecheck', 'test'], { typecheck: [3000, 2900] })).toEqual([]);
  });

  it('fast up to 60 s typical, slow above; in the list order', () => {
    expect(isFastCheck([FAST_CHECK_MS, FAST_CHECK_MS, FAST_CHECK_MS])).toBe(true);
    expect(isFastCheck([FAST_CHECK_MS + 1, FAST_CHECK_MS + 1, 1000])).toBe(false);
    const typical = { test: [270_000, 250_000, 260_000], wiki: [5000, 5200, 4800], typecheck: [3000, 2900, 3100], gone: [1, 1, 1] };
    expect(fastCheckIds(['typecheck', 'lint', 'test', 'wiki'], typical)).toEqual(['typecheck', 'wiki']);
  });

  it('ignores stored values that are not durations', () => {
    expect(fastCheckIds(['a', 'b', 'toString'], { a: 'x', b: [1, 'y', 2] })).toEqual([]);
    expect(fastCheckIds(['a'], 'nope')).toEqual([]);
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

describe('the failing part of the output: what passing tests print is not the failure', () => {
  const noise = [
    'stderr | test/security/round2-logs.test.ts > logs > keeps the stack out of the log',
    'TypeError: boom',
    '    at test/security/round2-logs.test.ts:12:11',
    '',
    'stderr | test/integration/archive.test.ts > archive > rejects a bad usage line',
    'contextWindow: Too small: expected number to be >0',
    'Error: EPERM: operation not permitted, rename',
    '',
    ' ✓ test/security/round2-logs.test.ts (4 tests) 30ms',
    ' ❯ test/integration/slow.test.ts (2 tests | 1 failed) 20040ms',
  ].join('\n');
  const vitest = (body: string) => `${noise}\n\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  test/integration/slow.test.ts > slow > loads\n${body}\n\n Test Files  1 failed | 1 passed (2)`;

  it('starts at the runner failure report (Vitest banners, Jest summary), else is the whole output', () => {
    expect(failureOutput(vitest('Error: Test timed out in 20000ms.'))).toMatch(/^⎯+ Failed Tests 1 ⎯+\n\n FAIL {2}test\/integration\/slow\.test\.ts/);
    expect(failureOutput(`${noise}\n⎯⎯⎯ Failed Suites 2 ⎯⎯⎯\nx`)).toBe('⎯⎯⎯ Failed Suites 2 ⎯⎯⎯\nx');
    expect(failureOutput(`${noise}\n⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯\nx`)).toBe('⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯\nx');
    expect(failureOutput(`${noise}\nSummary of all failing tests\nFAIL src/a.test.ts`)).toBe('Summary of all failing tests\nFAIL src/a.test.ts');
    expect(failureOutput('src/a.ts(1,1): error TS2322: nope')).toBe('src/a.ts(1,1): error TS2322: nope');
    // A test name that says "Failed Tests" is not the banner.
    expect(failureOutput(' ✓ prints Failed Tests 1 when one fails')).toBe(' ✓ prints Failed Tests 1 when one fails');
  });

  it('a test timeout next to passing tests’ printed errors is load, at the gate too', () => {
    const out = vitest('Error: Test timed out in 20000ms.');
    expect(hasCodeFailure(out)).toBe(false);
    expect(classifyFailure([failed(out)])).toBe('load-errors');
    expect(classifyFailure([failed(vitest('AssertionError: expected 2 to be 3'))])).toBeUndefined();
  });

  it('a plain failure next to a passing test that printed EPERM is not load', () => {
    expect(hasLoadSymptom(vitest('Error: the list is empty'))).toBe(false);
    expect(classifyFailure([failed(vitest('Error: the list is empty'))])).toBeUndefined();
  });

  it('the fixer card quotes the failure report, not what passing tests printed', () => {
    const out = `${'x'.repeat(10_000)}\n${vitest('AssertionError: expected 2 to be 3')}`;
    const ex = failingExcerpt(out);
    expect(ex.startsWith('⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1')).toBe(true);
    expect(ex).toContain('FAIL  test/integration/slow.test.ts > slow > loads');
    expect(ex).not.toContain('TypeError: boom');
    expect(failingExcerpt(`\x1b[31m${vitest('Error: x')}\x1b[39m`)).toContain('FAIL  test/integration/slow.test.ts');
    // Without a report: from the line before the first sign of the failure, as before.
    expect(failingExcerpt('a\nb\nAssertionError: expected 1 to be 2\nc')).toBe('b\nAssertionError: expected 1 to be 2\nc');
  });
});
