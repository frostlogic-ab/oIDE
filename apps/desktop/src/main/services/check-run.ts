import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { runShellCommand } from '@oide/git';
import type { ChecksRunCheck, ProjectCheck } from '@oide/protocol';
import { relatedCommand, rerunCommand } from './check-report.js';

/**
 * Running one of a project's check commands (wiki verification.md): the pieces every run shares, whoever asks for
 * it: the gate and Review (`checks.ts`), the base comparison (`base-checks.ts`) and a landing batch
 * (`landing-checks.ts`). Output is untrusted text.
 */

export const CHECK_OUTPUT_MAX_BYTES = 64 * 1024;

/** A gate run waits while the CPU is busier than this (0..1, all cores). */
export const CPU_THRESHOLD = 0.85;
/** How often a run waiting for the machine looks again. */
export const MACHINE_POLL_MS = 5_000;
/** A gate run waits for the CPU at most this long; then only the slot limit holds it. */
export const MAX_MACHINE_WAIT_MS = 15 * 60_000;
/**
 * Set on every check command, so a project's test runner can tell it runs beside working agents (and
 * maybe a second run): oIDE's own vitest.config.ts uses fewer workers then (wiki testing.md).
 */
export const CHECK_RUN_ENV = { OIDE_CHECK_RUN: '1' } as const;

/** How one command ended, with the end of its output (plain text). */
export type CheckRunResult = { status: ChecksRunCheck['status']; exitCode?: number; durationMs: number; output: string; truncated: boolean };

// CSI (incl. private modes), OSC (to BEL or ST), and two-character escapes.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** Plain text for the output viewer: no escape codes, `\r` progress lines collapsed to their last state. */
export function cleanOutput(raw: string): string {
  return raw
    .replace(ANSI, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => (l.includes('\r') ? l.slice(l.lastIndexOf('\r') + 1) : l))
    .join('\n')
    .replace(CONTROL, '');
}

/** The last `max` bytes of `text` (UTF-8), without a broken character at the start. */
export function tailBytes(text: string, max = CHECK_OUTPUT_MAX_BYTES): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= max) return { text, truncated: false };
  return { text: buf.subarray(buf.length - max).toString('utf8').replace(/^�+/, ''), truncated: true };
}

/** Keeps the end of a stream: never more than about twice the limit in memory. */
export class Tail {
  private s = '';
  private dropped = false;
  constructor(private readonly keep: number) {}
  push(chunk: string): void {
    this.s += chunk;
    if (this.s.length > this.keep * 2) {
      this.s = this.s.slice(-this.keep);
      this.dropped = true;
    }
  }
  result(): { text: string; truncated: boolean } {
    // Keep extra characters for escape codes that cleaning removes.
    const r = tailBytes(cleanOutput(this.s));
    return { text: r.text, truncated: r.truncated || this.dropped };
  }
}

/**
 * Remove a check's report before its first try. False when it could not be removed (then it is not
 * read). The schema allows plain relative paths only; checked again here.
 */
export async function removeReport(cwd: string, report: string): Promise<boolean> {
  const path = resolve(cwd, report);
  const rel = relative(resolve(cwd), path);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false;
  try {
    await rm(path, { force: true });
    return !existsSync(path);
  } catch {
    return false;
  }
}

/**
 * The rerun of a check by its failing test files: `template` once per file, one at a time, within the
 * check's timeout for all of them together; it stops at the first file that fails again. One output
 * for all, each part headed with its file.
 */
export async function runCheckFiles(run: typeof runShellCommand, cwd: string, c: ProjectCheck, template: string, list: readonly string[], outer: AbortSignal): Promise<CheckRunResult> {
  const tail = new Tail(CHECK_OUTPUT_MAX_BYTES + 16 * 1024);
  const start = Date.now();
  const deadline = start + c.timeoutSec * 1000;
  let last: CheckRunResult = { status: 'passed', durationMs: 0, output: '', truncated: false };
  for (const [n, file] of list.entries()) {
    tail.push(`${n ? '\n' : ''}[oIDE] Running failing file ${n + 1} of ${list.length} again on its own: ${file}\n`);
    last = await runCheckCommand(run, cwd, rerunCommand(template, file), c.timeoutSec, outer, { tail, timeoutMs: Math.max(1, deadline - Date.now()) });
    if (last.status !== 'passed') {
      if (last.status === 'failed' && n < list.length - 1) tail.push(`\n[oIDE] ${file} failed again: the files after it did not run.\n`);
      break;
    }
  }
  const out = tail.result();
  return { ...last, durationMs: Date.now() - start, output: out.text, truncated: out.truncated };
}

/**
 * A check on some changed files only (its `relatedFiles.command`, `{files}` replaced by `list`), in one run within its
 * timeout. The output starts with what it ran on, so Review says why it was not the whole check. `why`: `merged-in` for
 * local landing's recheck after main merged in cleanly (the files either side changed).
 */
export async function runRelatedFiles(run: typeof runShellCommand, cwd: string, c: ProjectCheck, template: string, list: readonly string[], outer: AbortSignal, why: 'delta' | 'merged-in' = 'delta'): Promise<CheckRunResult> {
  const tail = new Tail(CHECK_OUTPUT_MAX_BYTES + 16 * 1024);
  const shown = list.slice(0, 20).join(', ') + (list.length > 20 ? `, and ${list.length - 20} more` : '');
  const since = why === 'merged-in' ? 'either side changed (main was merged in cleanly since this work was Verified)' : 'changed since the checks last passed';
  tail.push(`[oIDE] Running only on the ${list.length} file${list.length === 1 ? '' : 's'} ${since}: ${shown}\n`);
  return runCheckCommand(run, cwd, relatedCommand(template, list), c.timeoutSec, outer, { tail });
}

/** One command in `cwd`, stopped at its timeout or when `outer` aborts. `opts.env` adds to `CHECK_RUN_ENV` (a setup: `SETUP_ENV`). */
export async function runCheckCommand(run: typeof runShellCommand, cwd: string, command: string, timeoutSec: number, outer: AbortSignal, opts: { tail?: Tail; timeoutMs?: number; env?: Record<string, string> } = {}): Promise<CheckRunResult> {
  const local = new AbortController();
  let timedOut = false;
  const onAbort = () => local.abort();
  outer.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    local.abort();
  }, opts.timeoutMs ?? timeoutSec * 1000);
  const tail = opts.tail ?? new Tail(CHECK_OUTPUT_MAX_BYTES + 16 * 1024);
  const start = Date.now();
  let status: ChecksRunCheck['status'];
  let exitCode: number | undefined;
  try {
    const r = await run(cwd, command, { signal: local.signal, env: { ...CHECK_RUN_ENV, ...opts.env }, onOutput: (chunk) => tail.push(chunk) });
    if (timedOut) status = 'timed-out';
    else if (outer.aborted) status = 'cancelled';
    else {
      exitCode = r.exitCode ?? undefined;
      status = r.exitCode === 0 ? 'passed' : 'failed';
    }
    if (timedOut) tail.push(`\n[oIDE] Stopped after ${timeoutSec} s (the check's timeout).\n`);
  } catch (err) {
    status = 'failed';
    tail.push(`\n[oIDE] The command could not start: ${err instanceof Error ? err.message : String(err)}\n`);
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', onAbort);
  }
  const out = tail.result();
  return { status, ...(exitCode !== undefined ? { exitCode } : {}), durationMs: Date.now() - start, output: out.text, truncated: out.truncated };
}

/**
 * Wait while the CPU is busy (`CPU_THRESHOLD`; not known yet counts as busy), looked at every `MACHINE_POLL_MS`, at
 * most `MAX_MACHINE_WAIT_MS`: a run cut short by load says nothing about the code.
 */
export async function waitForMachine(o: { machine?: { cpuLoad(): number | undefined }; signal: AbortSignal; now: () => number; sleep: (ms: number) => Promise<void> }): Promise<void> {
  if (!o.machine) return;
  const start = o.now();
  while (!o.signal.aborted && o.now() - start < MAX_MACHINE_WAIT_MS) {
    let cpu: number | undefined;
    try {
      cpu = o.machine.cpuLoad();
    } catch {
      return;
    }
    if (cpu !== undefined && cpu < CPU_THRESHOLD) return;
    await o.sleep(MACHINE_POLL_MS);
  }
}
