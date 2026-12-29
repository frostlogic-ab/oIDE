/**
 * Measured checks (ADR 0033): the project's `.oide/checks.json` commands that oIDE itself runs on an
 * agent's worktree. Pure helpers shared by Review › Checks oIDE ran, the Wall review tile and
 * Settings › Projects › Checks.
 */
import {
  PROJECT_CHECK_LIMITS,
  ProjectCheckRerunFiles,
  RERUN_FILES_PLACEHOLDER,
  gateBatchStepText,
  type AgentSummary,
  type ChecksRun,
  type ChecksRunCheck,
  type ProjectCheck,
  type ProjectScript,
} from '@oide/protocol';
import { worksInProjectFolder } from '../Wall/logic';

/** "0.4 s", "12.4 s", "3 min 05 s". */
export function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 59.95) return `${s.toFixed(1)} s`;
  const total = Math.round(s);
  return `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, '0')} s`;
}

/** A run is still going: waiting for a slot or running its checks. */
export const runActive = (run: ChecksRun | undefined): boolean => run?.state === 'queued' || run?.state === 'running';

/** A check that ran to an end (has output worth reading). Cancelled ones count when they had started. */
export const checkFinished = (c: ChecksRunCheck): boolean =>
  c.status === 'passed' || c.status === 'flaky' || c.status === 'failed' || c.status === 'timed-out' || (c.status === 'cancelled' && c.durationMs !== undefined);

export const checkFailed = (c: ChecksRunCheck): boolean => c.status === 'failed' || c.status === 'timed-out';

/** Passed, or flaky (failed, then passed when the gate ran it again): both count as passed. */
export const checkPassed = (c: ChecksRunCheck): boolean => c.status === 'passed' || c.status === 'flaky';

/** The agent is working on a turn: main refuses `checks.run` until it stops. */
export const agentWorking = (a: Pick<AgentSummary, 'status'>): boolean => a.status === 'starting' || a.status === 'running' || a.status === 'needs-permission';

/** The agent has a worktree of its own (checks never run in the project folder or an artifact folder). */
export const hasOwnWorktree = (a: Pick<AgentSummary, 'workIn' | 'artifactId' | 'branch' | 'worktreePath'>): boolean =>
  !a.artifactId && a.workIn !== 'artifact-folder' && !worksInProjectFolder(a);

export type ChecksTone = 'ok' | 'bad' | 'warn' | 'running' | 'muted';

/**
 * The Wall review tile's one line: "oIDE checks: 3 of 3 passed" (" · 1 flaky") / "1 of 3 failed" (" · looks
 * like the machine") / "running…" / "cancelled", "Checks waiting for the machine" while a run waits for room, or
 * "Checks changed: accept them" while it waits for a person to accept the project's changed list ("Checks not
 * accepted yet: accept them" when none ever was). In a gate batch
 * (ADR 0050): "Checks: together with 3 others", "Checks: finding which change failed".
 */
export function checksRunLine(run: ChecksRun): { text: string; tone: ChecksTone } {
  const batch = gateBatchStepText(run);
  if (batch) return { text: `Checks: ${batch}`, tone: 'running' };
  if (run.state === 'queued' && run.waiting === 'accept') return { text: run.firstAccept ? 'Checks not accepted yet: accept them' : 'Checks changed: accept them', tone: 'warn' };
  if (run.state === 'queued' && run.waiting === 'machine') return { text: 'Checks waiting for the machine', tone: 'running' };
  if (runActive(run)) return { text: run.setup?.status === 'running' ? 'oIDE checks: updating dependencies…' : 'oIDE checks: running…', tone: 'running' };
  if (run.state === 'cancelled') return { text: 'oIDE checks: cancelled', tone: 'muted' };
  if (run.environment === 'setup') return { text: 'oIDE checks: dependencies could not be installed · looks like the machine', tone: 'bad' };
  const total = run.checks.length;
  const failed = run.checks.filter(checkFailed).length;
  if (failed > 0) return { text: `oIDE checks: ${failed} of ${total} failed${run.environment ? ' · looks like the machine' : ''}`, tone: 'bad' };
  const passed = run.checks.filter(checkPassed).length;
  const flaky = run.checks.filter((c) => c.status === 'flaky').length;
  return { text: `oIDE checks: ${passed} of ${total} passed${flaky ? ` · ${flaky} flaky` : ''}`, tone: passed === total ? 'ok' : 'muted' };
}

const ID_MAX = 40;

/** A check id from its name: lowercase, anything but letters, digits, `-` and `_` becomes `-`; unique in `taken`. */
export function checkIdFromName(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[-_]+|-+$/g, '')
      .slice(0, ID_MAX)
      .replace(/-+$/, '') || 'check';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const id = `${base.slice(0, ID_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * Why a check's rerun of failing test files (`rerunFiles`, wiki verification.md) cannot be saved, per field, by the
 * rules of `ProjectCheckRerunFiles`. Both fields empty means none: nothing wrong (Settings › Projects › Checks).
 */
export function rerunFilesErrors(command: string, report: string): { command?: string; report?: string } {
  if (!command.trim() && !report.trim()) return {};
  const L = PROJECT_CHECK_LIMITS;
  const ph = RERUN_FILES_PLACEHOLDER;
  const cmd = !command.trim()
    ? `Enter a command with ${ph}`
    : command.length > L.maxCommand
      ? `At most ${L.maxCommand} characters`
      : /[\r\n\0]/.test(command)
        ? 'One line only'
        : !command.includes(ph)
          ? `Must contain ${ph}, where oIDE puts a failing test file`
          : !ProjectCheckRerunFiles.shape.command.safeParse(command).success
            ? 'One line, not empty'
            : undefined;
  const rep = !report.trim()
    ? 'Enter the report file the check writes'
    : report.length > L.maxReport
      ? `At most ${L.maxReport} characters`
      : report.split(/[\\/]/).includes('..')
        ? 'Must stay inside the worktree: no ..'
        : !ProjectCheckRerunFiles.shape.report.safeParse(report).success
          ? 'A relative path inside the worktree: letters, digits, . _ - and /'
          : undefined;
  return { ...(cmd ? { command: cmd } : {}), ...(rep ? { report: rep } : {}) };
}

/** A slow check without `rerunFiles` (Settings › Projects › Checks, the readiness panel): shared with main's readiness. */
export { slowCheckHint } from '@oide/protocol';

/** Scripts Settings › Projects › Checks suggests, in this order. */
export const SUGGESTED_SCRIPTS = ['typecheck', 'lint', 'test', 'build'] as const;

/** Suggested checks as `checks.save` takes them: each with an id from its name and the default timeout. */
export function newChecks(rows: ReadonlyArray<{ name: string; command: string }>): ProjectCheck[] {
  const taken = new Set<string>();
  return rows.map(({ name, command }) => {
    const id = checkIdFromName(name, taken);
    taken.add(id);
    return { id, name, command, timeoutSec: PROJECT_CHECK_LIMITS.defaultTimeoutSec };
  });
}

/** Shown when a project has none of those scripts: what a check looks like. */
export const EXAMPLE_CHECK = { name: 'Tests', command: 'npm test' } as const;

/**
 * Suggested checks from the project's own scripts (`scripts.list`): typecheck, lint, test and build
 * from files at the checkout's root (checks run from the worktree root, so a nested package's
 * `pnpm run test` would run the wrong one), skipping those already in the list by name or command.
 */
export function suggestChecks(scripts: readonly ProjectScript[], existing: ReadonlyArray<{ name: string; command: string }>): Array<{ name: string; command: string }> {
  const names = new Set(existing.map((c) => c.name.trim().toLowerCase()));
  const commands = new Set(existing.map((c) => c.command.trim()));
  const out: Array<{ name: string; command: string }> = [];
  for (const wanted of SUGGESTED_SCRIPTS) {
    const script = scripts.find((s) => s.name === wanted && !/[\\/]/.test(s.file));
    if (!script || names.has(wanted) || commands.has(script.command.trim())) continue;
    out.push({ name: wanted[0]!.toUpperCase() + wanted.slice(1), command: script.command });
  }
  return out;
}
