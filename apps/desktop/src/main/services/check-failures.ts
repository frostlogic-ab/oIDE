import type { ChecksRun, ChecksRunCheck } from '@oide/protocol';

/**
 * Overloaded machine (wiki verification.md): is a failed check run the code's fault, or the machine's?
 * Pure helpers for ChecksService. Output is untrusted text from the check: it is only matched here,
 * never logged or sent anywhere.
 *
 * A run is `environment` (retried later by the gate, never sent to the builder) when no failed check
 * shows a code failure (an assertion, a type error, lint problems) and one of these holds:
 * - `timeout`: a check hit its own timeout;
 * - `slow`: a failed check took more than `SLOW_FACTOR` times its typical duration on this project, and
 *   at least `SLOW_MIN_EXCESS_MS` more;
 * - `load-errors`: every failed check's output has a load symptom (a test or hook timeout, EPERM/EBUSY,
 *   a worker that failed to start).
 */

/** A failed check that took more than this many times its typical duration failed because of the machine. */
export const SLOW_FACTOR = 2;
/**
 * ...and at least this much longer than typical: a 0.7 s check that takes 1.5 s is ordinary jitter, not
 * load, so the rule holds for long checks (test suites) only.
 */
export const SLOW_MIN_EXCESS_MS = 30_000;
/** Passing durations kept per check to tell its typical duration (the median). */
export const TYPICAL_SAMPLES = 5;
/** Below this many passing runs a check has no typical duration yet. */
export const TYPICAL_MIN_SAMPLES = 3;

/** The code is wrong: a failed assertion, a type error, lint errors. Any of these wins over load. */
const CODE_FAILURE: readonly RegExp[] = [
  /\bAssertionError\b/,
  /\bexpect\(received\)/,
  /\bexpected\b[^\n]{0,200}\bto (?:be|equal|have|contain|match|throw|deep|strictly|include|satisfy|resolve|reject)\b/i,
  /^\s*[-+]\s*Expected\b/m,
  /\berror TS\d{4}\b/,
  /\b\d+ problems? \(\d+ errors?/,
  /\bSyntaxError\b/,
  /\bReferenceError\b/,
  /\bTypeError: (?!.*\b(?:EPERM|EBUSY)\b)/,
];

/** The machine is overloaded: timeouts, locked files, workers that could not start. */
const LOAD_SYMPTOM: readonly RegExp[] = [
  /\b(?:Test|Hook) timed out in \d+\s*ms\b/i,
  /\bTimeout starting \w+ (?:runner|worker)\b/i,
  /\b(?:Failed to start|Failed to terminate|could not start) [\w ]{0,20}worker\b/i,
  /\bWorker (?:exited|terminated) unexpectedly\b/i,
  /\[vitest-pool\]: Timeout\b/i,
  /\bE(?:PERM|BUSY)\b/,
  /\bETIMEDOUT\b/,
  /\bexceeded timeout of \d+\s*ms\b/i,
];

export function hasCodeFailure(output: string): boolean {
  return CODE_FAILURE.some((r) => r.test(output));
}

export function hasLoadSymptom(output: string): boolean {
  return LOAD_SYMPTOM.some((r) => r.test(output));
}

/** The median of the last passing durations, when there are enough of them. */
export function typicalMs(samples: readonly number[] | undefined): number | undefined {
  if (!samples || samples.length < TYPICAL_MIN_SAMPLES) return undefined;
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Add a passing duration to a check's samples (the newest `TYPICAL_SAMPLES` stay). */
export function addSample(samples: readonly number[] | undefined, ms: number): number[] {
  return [...(samples ?? []), Math.max(0, Math.round(ms))].slice(-TYPICAL_SAMPLES);
}

export interface FailedCheck {
  check: Pick<ChecksRunCheck, 'id' | 'status' | 'durationMs'>;
  /** The output of its last try (the rerun's, when the gate ran it again). */
  output: string;
  /** Typical duration of this check on this project (`typicalMs`), when known. */
  typicalMs?: number;
  /** How long its first try took, when it was run again (a slow first try counts too). */
  firstTryMs?: number;
}

/** Why a failed run looks like the machine's fault, or `undefined` when it is (or may be) the code's. */
export function classifyFailure(failed: readonly FailedCheck[]): ChecksRun['environment'] {
  if (!failed.length) return undefined;
  // A real assertion failure goes back to the builder, even on a busy machine.
  if (failed.some((f) => hasCodeFailure(f.output))) return undefined;
  if (failed.some((f) => f.check.status === 'timed-out')) return 'timeout';
  const slow = (f: FailedCheck) => {
    const t = f.typicalMs;
    if (t === undefined || t <= 0) return false;
    return [f.check.durationMs, f.firstTryMs].some((d) => d !== undefined && d > SLOW_FACTOR * t && d - t >= SLOW_MIN_EXCESS_MS);
  };
  if (failed.some(slow)) return 'slow';
  if (failed.every((f) => hasLoadSymptom(f.output))) return 'load-errors';
  return undefined;
}

/** A test file path as a runner prints it: `src/a.test.ts`, `packages/x/src/b.spec.tsx`. */
const TEST_FILE = String.raw`((?:[\w@.+-]+[\\/])*[\w@.+-]+\.(?:test|spec)\.[cm]?[jt]sx?)`;
/** Vitest and Jest: ` FAIL  src/a.test.ts > suite > test`, `× src/a.test.ts > test`. */
const FAIL_LINE = new RegExp(String.raw`^\s*(?:FAIL|×|✗|✖)\s+` + TEST_FILE + String.raw`(?=[\s:>(]|$)`, 'gm');
/** Vitest's file summary with failures: ` ❯ src/a.test.ts (3 tests | 1 failed)` (a passing file has no "failed"). */
const SUMMARY_LINE = new RegExp(String.raw`^\s*❯\s+` + TEST_FILE + String.raw`\s+\(\d+ tests?[^)]*\bfailed\)`, 'gm');

/**
 * The failing test files a check's output names (Vitest and Jest reporters), forward slashes, sorted,
 * at most `max`. Empty when it names none (a lint or typecheck failure).
 */
export function failingTestFiles(output: string, max = 20): string[] {
  const files = new Set<string>();
  for (const re of [FAIL_LINE, SUMMARY_LINE]) {
    for (const m of output.matchAll(re)) {
      const f = m[1]!.replace(/\\/g, '/').replace(/^\.\//, '');
      if (f.length <= 300) files.add(f);
    }
  }
  return [...files].sort().slice(0, max);
}
