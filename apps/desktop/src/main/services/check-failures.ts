import { FAST_CHECK_MS, type ChecksRun, type ChecksRunCheck } from '@oide/protocol';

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

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;

/** Plain text: ANSI colours and control characters removed, `\n` line ends. */
function plain(output: string): string {
  return output.replace(ANSI, '').replace(/\r\n?/g, '\n').replace(CONTROL, '');
}

/**
 * Where a test runner's own failure report starts: Vitest's banners (`⎯⎯⎯ Failed Tests 2 ⎯⎯⎯`,
 * `Failed Suites N`, `Unhandled Errors`, `Source Errors`) and Jest's "Summary of all failing tests".
 */
const FAILURE_REPORT = /^(?:(?=[^\n]*⎯)[ \t⎯]*(?:Failed (?:Tests|Suites) \d+|Unhandled Errors?|Source Errors)[ \t⎯]*|[ \t]*Summary of all failing tests[ \t]*)$/m;

/**
 * The part of a check's output that says why it failed (plain text): from the test runner's failure report
 * to the end when it printed one, else the whole output (a lint, a typecheck, a runner oIDE does not know).
 * What passing tests printed before it (an expected `TypeError: boom` in a log) is not the failure.
 */
export function failureOutput(output: string): string {
  const clean = plain(output);
  const m = FAILURE_REPORT.exec(clean);
  return m ? clean.slice(m.index) : clean;
}

/** A code failure (an assertion, a type error, lint errors) in the failing part of the output (`failureOutput`). */
export function hasCodeFailure(output: string): boolean {
  const out = failureOutput(output);
  return CODE_FAILURE.some((r) => r.test(out));
}

/** A load symptom in the failing part of the output (`failureOutput`). */
export function hasLoadSymptom(output: string): boolean {
  const out = failureOutput(output);
  return LOAD_SYMPTOM.some((r) => r.test(out));
}

/** The median of the last passing durations, when there are enough of them. */
export function typicalMs(samples: readonly number[] | undefined): number | undefined {
  if (!samples || samples.length < TYPICAL_MIN_SAMPLES) return undefined;
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/**
 * Gate batches › Fast checks first (wiki verification.md): a check whose typical duration is at most this is *fast*;
 * the gate runs those on each submission alone before it may join a batch. Shared with the renderer (@oide/protocol).
 */
export { FAST_CHECK_MS };

/** A fast check: its typical duration is known and at most `FAST_CHECK_MS`. One with no typical duration yet is slow. */
export function isFastCheck(samples: readonly number[] | undefined): boolean {
  const t = typicalMs(samples);
  return t !== undefined && t <= FAST_CHECK_MS;
}

/** The ids of the fast checks among `ids`, in order, from a project's stored samples (`checks:typical:<projectId>`). */
export function fastCheckIds(ids: readonly string[], typical: unknown): string[] {
  const stored = typical && typeof typical === 'object' ? (typical as Record<string, unknown>) : {};
  return ids.filter((id) => {
    const s = Object.hasOwn(stored, id) ? stored[id] : undefined;
    return Array.isArray(s) && s.every((n) => typeof n === 'number' && Number.isFinite(n)) && isFastCheck(s as number[]);
  });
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

/** How much of a failing check's output a fixer card quotes (Fix main on its own). */
export const FAILING_EXCERPT_MAX = 4 * 1024;

/** The first sign of the failure in a check's output (an assertion, a type error, a failed test or a plain error). */
const FAILURE_START: readonly RegExp[] = [...CODE_FAILURE, /^\s*(?:FAIL|×|✗|✖)\s/m, /\b(?:ERR!|Error:|error:|ERROR\b|failed\b|Failed\b)/];

/**
 * The failing part of a check's output, for oIDE's fixer card: control characters and ANSI colours removed,
 * from the test runner's failure report when it printed one (`failureOutput`: what passing tests printed
 * is skipped), else from the line before the first sign of the failure, at most `max` characters (else the
 * end of the output). Untrusted text: only ever quoted in a code block on that card.
 */
export function failingExcerpt(output: string, max = FAILING_EXCERPT_MAX): string {
  const clean = plain(output);
  const report = FAILURE_REPORT.exec(clean);
  if (report) return clean.slice(report.index, report.index + max).trim();
  let at = -1;
  for (const r of FAILURE_START) {
    const m = r.exec(clean);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  if (at < 0) return clean.slice(-max).trim();
  // From the line before the one the failure starts on.
  const lineStart = clean.lastIndexOf('\n', at - 1);
  const before = lineStart > 0 ? clean.lastIndexOf('\n', lineStart - 1) : -1;
  return clean.slice(before + 1, before + 1 + max).trim();
}
