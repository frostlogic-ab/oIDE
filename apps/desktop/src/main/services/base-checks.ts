import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Git, defaultBranch as gitDefaultBranch, isSafeRef, removeTree, runShellCommand } from '@oide/git';
import type { MainCheckOutcome, MainUnknownWhy, ProjectCheck } from '@oide/protocol';
import { failingExcerpt, failureOutput, hasCodeFailure, hasLoadSymptom } from './check-failures.js';
import { filesToRerun } from './check-report.js';
import { CHECK_RUN_ENV, removeReport, runCheckFiles, waitForMachine } from './check-run.js';
import { SETUP_ENV, worktreeSetup, type DefaultInstall } from './default-setup.js';

/**
 * Not caused by this branch (wiki verification.md › Base comparison): when a gate check fails on an
 * agent's branch, oIDE runs the same check once on the branch's **base**, the merge-base with the branch
 * it lands on, so the gate can tell the branch's failures from main's.
 *
 * - The base runs in a throwaway detached worktree (`<userData>/base-checks/<project>/<sha>`), with the
 *   project's `.oide/setup` first, then removed. Trusted projects only, and only the accepted list from
 *   the main checkout (the same rules as ChecksService). Without a `.oide/setup`, the install line for the
 *   base commit's lockfile runs in its place (`defaultInstall`: `pnpm install --frozen-lockfile`, `npm ci`,
 *   ...), unless `.oide/config.json` says `"installDependencies": false`; it counts as a setup.
 * - At most one base run at a time in the app; every other request waits its turn. Like a gate check run,
 *   each command waits while the CPU is busy (`machine`, at most `MAX_MACHINE_WAIT_MS`).
 * - A check passes on the base when it exits 0, and fails there when it exits otherwise with no sign of an
 *   overloaded machine or of missing dependencies. `unknown` instead: a timeout; output with only load
 *   symptoms (EPERM, a test timeout, a worker that could not start); a tool or module that is not installed
 *   (exit 127, "command not found", "Cannot find module"), also when the only type errors say so (TS2688,
 *   TS2307 on a package) or pnpm says `node_modules` is missing (whatever else the output says); a base run
 *   that could not run at all (the worktree, the setup, oIDE quitting). Without a setup (no `.oide/setup`
 *   and no lockfile, or the install turned off) the base worktree has no dependencies of its own, so only a
 *   recognisable code failure (an assertion, a type error, lint errors) counts as failing there. The gate
 *   treats `unknown` as the branch's failure, as before.
 * - A check with `rerunFiles` whose first try fails (not a timeout) runs the failing test files its report
 *   names once more, as gate and landing checks do (`rerunFailed`); that rerun gives the answer.
 * - Throwaway worktrees left by a quit or a crash are swept at startup (`sweep`).
 * - Answers are kept per base commit, check list and check, so eight agents on the same main cost one base
 *   run, and a request for a check another request is already running waits for that run. `unknown` is
 *   never kept (the next request tries again), and `failing` only for `FAILING_TTL_MS`.
 *
 * Main's state per project, for Autopilot's hold: a declared check failing on the tip of the project's
 * default branch. A failure on an agent's older merge-base is first checked on the tip; only the tip's
 * answer is recorded. A failure on the tip itself is recorded before `compare` returns (the gate's
 * `base-failing` never comes before Autopilot's hold); an older base asks the tip in the background. "The tip" is the newer of the local branch and `origin/<branch>` when one contains the
 * other (`tipOf`): a fix merged on GitHub counts once fetched, a fix committed locally before it is pushed.
 * It is looked at again (`refresh`) after each fetch round, (`poke`, debounced) when the project folder
 * changes or Autopilot evaluates, and while a project holds, every `HOLD_LOOK_MS` after fetching only its
 * default branch (whatever the background fetch interval says, also when it is off). **Check main again**
 * (`checkNow`) fetches, drops the kept answer for the tip and runs the checks at once. A record names only
 * what failed on the commit it names: once the tip moves, a check the new tip does not fail (or gives no
 * answer for) is dropped, so a fix on main ends the hold without a restart. A hold's start and end are
 * logged at info (project, ref, commit, check names, why it ended). Only ids, commits and check names;
 * output is matched in memory and never kept, except (Fix main on its own) the first `FAILING_EXCERPT_MAX`
 * characters of the failing part of a check that failed, in memory only, until oIDE's fixer card takes it
 * (`takeExcerpt`) or `MAX_EXCERPTS` newer ones push it out. The last commit each check passed on is kept the
 * same way (`lastPassing`), so the card can list the merges since.
 */

export type BaseCheckResult = 'failing' | 'passing' | 'unknown';

/** A base command's answer, and with `unknown` why it gave none. */
export interface BaseAnswer {
  r: BaseCheckResult;
  why?: MainUnknownWhy;
  /** With `failing`: the failing part of the output (`failingExcerpt`), for a fixer card only. */
  excerpt?: string;
}

export interface BaseComparison {
  /** The merge-base commit the checks ran on. */
  sha: string;
  /** Per requested check id. */
  results: Record<string, BaseCheckResult>;
}

/** What main fails, per project (Autopilot holds starts while it is set). */
export interface MainFailing {
  /** The default branch the record is for (`main`, `origin/main`). */
  ref: string;
  sha: string;
  /** Ids and names of the declared checks that fail there. */
  checks: Array<{ id: string; name: string }>;
  /** When it was found failing (a record older than `FAILING_TTL_MS` is checked again). */
  at: number;
  /** Checks of the record the same tip gave no answer for, in a row since it was found failing, and why. */
  unanswered?: Record<string, { why: MainUnknownWhy; times: number }>;
}

/** Why a hold ended (the info log line and telemetry). */
export type MainHoldEnd = 'passing' | 'tip_moved' | 'list_changed';

export interface BaseChecksGit {
  /** `git merge-base HEAD <ref>` in the agent's worktree. */
  mergeBase(worktree: string, ref: string): Promise<string | undefined>;
  /** The commit `ref` names in the project. */
  resolve(projectPath: string, ref: string): Promise<string | undefined>;
  /** The project's default branch name (`main`). */
  defaultBranch(projectPath: string): Promise<string | undefined>;
  /** `ancestor` is an ancestor of `descendant` (`git merge-base --is-ancestor`). */
  isAncestor?(projectPath: string, ancestor: string, descendant: string): Promise<boolean>;
  /** `git worktree add --detach <path> <sha>`. */
  add(projectPath: string, path: string, sha: string): Promise<void>;
  /** Delete the folder and `git worktree prune`. */
  remove(projectPath: string, path: string): Promise<void>;
}

export interface BaseChecksOptions {
  /** `<userData>`: throwaway worktrees go under `<userData>/base-checks/`. */
  userDataDir: string;
  project(id: string): { path: string; trusted: boolean } | undefined;
  /** The project's checks from its main checkout, and whether a person accepted that list here. */
  checks(projectId: string): Promise<{ checks: ProjectCheck[]; accepted: boolean; hash: string }>;
  /** The project's `.oide/setup` command (trusted projects), if any. */
  setup(projectPath: string): Promise<string | undefined>;
  /**
   * Whether a project without a setup gets its dependencies installed from the lockfile (`.oide/config.json`
   * `installDependencies`, on unless `false`). Absent: on.
   */
  installDependencies?(projectPath: string): Promise<boolean>;
  /** The install line for a base worktree's lockfile (default `defaultInstall`; tests). */
  defaultSetup?: (dir: string) => Promise<DefaultInstall | undefined>;
  /** The machine's CPU use (0..1, undefined while not known): base commands wait while it is busy. */
  machine?: { cpuLoad(): number | undefined };
  git?: BaseChecksGit;
  /**
   * Deletes a base worktree folder (default `removeTree` in this process). The app passes the
   * folder-delete helper's (reliability/tree-deleter.ts): a base worktree with `node_modules` must not
   * block the main process's file reads while it goes.
   */
  deleteTree?: (path: string, opts: { retries: number; delayMs: number }) => Promise<void>;
  run?: typeof runShellCommand;
  /**
   * Whether a check with `rerunFiles` whose first try failed runs its failing test files once more (Settings ›
   * Agents › Rerun a failed check once, as gate and landing checks do). Absent: on.
   */
  rerunFailed?(): boolean;
  /** Main's state for a project changed (it fails a check now, or no longer). */
  onMainChanged?(projectId: string): void;
  /**
   * Checks that failed on an agent's older base pass on the default branch's tip: work left `base-failing`
   * on `baseSha` can come back now (main merged in), not only once main moves again.
   */
  onTipPasses?(projectId: string, baseSha: string, checkIds: string[]): void;
  /**
   * Fetch only `branch` from origin into `origin/<branch>` (a trusted project with a remote, online), for a
   * project that holds. Whatever the background fetch interval says.
   */
  fetchMain?(projectId: string, branch: string): Promise<unknown>;
  /** A hold started or ended (telemetry: no project, check or commit). */
  onHold?(e: { kind: 'started' } | { kind: 'ended'; why: MainHoldEnd }): void;
  log?: { debug(...a: unknown[]): void; info?(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** Results kept at most (oldest go first). */
  maxEntries?: number;
  /** Tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pokeDelayMs?: number;
  /** While a project holds, how often it fetches its default branch and looks at it again. */
  holdLookMs?: number;
}

export const SETUP_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_MAX_ENTRIES = 500;
/** A base check found failing is believed this long, then run again when asked. */
export const FAILING_TTL_MS = 30 * 60_000;
/** Quiet time before a poke looks at main again (a burst of file changes is one look). */
export const POKE_DELAY_MS = 3_000;
/**
 * While a project holds: fetch its default branch and look at the tip again this often, so a fix that lands
 * on `origin/main` only ends the hold within about this long plus the checks' run (also with fetch off).
 */
export const HOLD_LOOK_MS = 90_000;
/** The same tip gave no answer this many times in a row: the hold says oIDE could not run the check. */
export const UNANSWERED_SAY_AFTER = 2;
/** Output kept in memory per base command, to tell load from a code failure. */
const OUTPUT_KEEP = 64 * 1024;
/** Failing excerpts kept in memory at most (the oldest go first). */
const MAX_EXCERPTS = 20;
const SHA = /^[0-9a-f]{7,64}$/i;

export function safeSegment(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'x';
}

/** A tool or module the command needs is not installed (the base worktree's dependencies, not the code). */
const MISSING_DEPENDENCY: readonly RegExp[] = [
  /\bcommand not found\b/i,
  /^(?:sh|bash|\/bin\/sh|zsh)(?::\s*\d+)?:\s*[^\n:]+:\s*not found\b/im,
  /\bis not recognized as an internal or external command\b/i,
  /\bCannot find module\b/,
  /\bCannot find package\b/,
  /\bERR_MODULE_NOT_FOUND\b/,
  /\bMODULE_NOT_FOUND\b/,
  /\bnode_modules (?:missing|not found)\b/i,
  /\bLocal package\.json exists, but node_modules missing\b/i,
];

export function hasMissingDependency(output: string): boolean {
  return MISSING_DEPENDENCY.some((r) => r.test(output));
}

/** pnpm/npm say the worktree has no `node_modules`: nothing the command printed says anything about main. */
const NO_NODE_MODULES: readonly RegExp[] = [/\bLocal package\.json exists, but node_modules missing\b/i, /\bnode_modules (?:missing|not found)\b/i];

/**
 * A TypeScript error that only says a dependency is not installed: a type definition file (TS2688) or a
 * package (TS2307 on a bare specifier; a relative `./x` that is missing is the code's own error).
 */
const DEPENDENCY_TYPE_ERROR = /^.*\berror TS(?:2688\b.*|2307\b: Cannot find module ['"](?![./])[^'"\n]*['"].*)$/gm;

/**
 * The output without its dependency-only type errors (`DEPENDENCY_TYPE_ERROR`), and whether it had any.
 * Base comparison only: gate check runs keep counting every type error as a code failure.
 */
export function withoutDependencyTypeErrors(output: string): { rest: string; found: boolean } {
  let found = false;
  const rest = output.replace(DEPENDENCY_TYPE_ERROR, () => {
    found = true;
    return '';
  });
  return { rest, found };
}

/**
 * How a base command ended: passing, a real failure, or something that says nothing about main.
 * `setup`: the project's `.oide/setup` ran in the base worktree first (else it has no dependencies).
 */
export function baseResult(r: { exitCode: number | null; timedOut: boolean; output: string }, opts: { setup: boolean } = { setup: true }): BaseCheckResult {
  return baseAnswer(r, opts).r;
}

/** `baseResult`, and with `unknown` why the command said nothing about main. */
export function baseAnswer(r: { exitCode: number | null; timedOut: boolean; output: string }, opts: { setup: boolean } = { setup: true }): BaseAnswer {
  if (r.timedOut) return { r: 'unknown', why: 'timeout' };
  if (r.exitCode === 0) return { r: 'passing' };
  // Without node_modules every error may be the missing dependencies', a type error included.
  if (NO_NODE_MODULES.some((x) => x.test(r.output))) return { r: 'unknown', why: 'missing_tool' };
  // Only the failing part: what passing tests printed (an expected error in a log) says nothing.
  const failure = failureOutput(r.output);
  const deps = withoutDependencyTypeErrors(failure);
  const code = hasCodeFailure(deps.rest);
  if (r.exitCode === 127 || ((deps.found || hasMissingDependency(failure)) && !code)) return { r: 'unknown', why: 'missing_tool' };
  if (hasLoadSymptom(failure) && !code) return { r: 'unknown', why: 'machine' };
  // No setup: a failure that is not recognisably the code's may be the missing dependencies.
  if (!opts.setup && !code) return { r: 'unknown', why: 'no_setup' };
  return { r: 'failing' };
}

/** The real git operations (tests inject their own). */
export const realBaseChecksGit: BaseChecksGit = {
  async mergeBase(worktree, ref) {
    if (!isSafeRef(ref)) return undefined;
    const r = await new Git({ cwd: worktree }).run(['merge-base', 'HEAD', '--end-of-options', ref], { okExitCodes: [0, 1, 128], env: { GIT_OPTIONAL_LOCKS: '0' } }).catch(() => undefined);
    const sha = r?.exitCode === 0 ? r.stdout.trim() : '';
    return SHA.test(sha) ? sha : undefined;
  },
  async resolve(projectPath, ref) {
    if (!isSafeRef(ref)) return undefined;
    return new Git({ cwd: projectPath }).revParse(ref).catch(() => undefined);
  },
  async defaultBranch(projectPath) {
    return gitDefaultBranch(new Git({ cwd: projectPath })).catch(() => undefined);
  },
  async isAncestor(projectPath, ancestor, descendant) {
    if (!SHA.test(ancestor) || !SHA.test(descendant)) return false;
    const r = await new Git({ cwd: projectPath }).run(['merge-base', '--is-ancestor', ancestor, descendant], { okExitCodes: [0, 1, 128], env: { GIT_OPTIONAL_LOCKS: '0' } }).catch(() => undefined);
    return r?.exitCode === 0;
  },
  async add(projectPath, path, sha) {
    await addDetachedWorktree(projectPath, path, sha);
  },
  async remove(projectPath, path) {
    await removeDetachedWorktree(projectPath, path, (p, o) => removeTree(p, o));
  },
};

/** `git worktree add --detach <path> <sha>`: oIDE's own worktree for checks, on no branch. */
export async function addDetachedWorktree(projectPath: string, path: string, sha: string): Promise<void> {
  if (!SHA.test(sha)) throw new Error('Not a commit');
  await new Git({ cwd: projectPath }).run(['worktree', 'add', '--detach', '--', path, sha], { timeoutMs: 10 * 60_000 });
}

/** Delete the folder, then `git worktree prune`. */
export async function removeDetachedWorktree(projectPath: string, path: string, deleteTree: NonNullable<BaseChecksOptions['deleteTree']>): Promise<void> {
  // Never `git worktree remove`: on Windows it follows node_modules junctions (WorktreeManager.remove).
  await deleteTree(path, { retries: 5, delayMs: 300 }).catch(() => undefined);
  await new Git({ cwd: projectPath }).run(['worktree', 'prune']).catch(() => undefined);
}

export class BaseChecksService {
  private readonly results = new Map<string, { r: Exclude<BaseCheckResult, 'unknown'>; at: number }>();
  private readonly pending = new Map<string, Promise<BaseAnswer>>();
  private readonly main = new Map<string, MainFailing>();
  /** `project|sha|check` → the failing part of its output (memory only, for a fixer card). */
  private readonly excerpts = new Map<string, string>();
  /** `project|check` → the last commit it passed on. */
  private readonly passedOn = new Map<string, string>();
  private readonly pokes = new Map<string, ReturnType<typeof setTimeout>>();
  /** While a project holds: the look every `HOLD_LOOK_MS` (`lookWhileHolding`). */
  private holdTimer: ReturnType<typeof setInterval> | undefined;
  private holdLooking: Promise<void> | undefined;
  /** Check main again, per project, while it runs (a second click joins it). */
  private readonly checking = new Map<string, Promise<MainCheckOutcome>>();
  /** The one base run at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  /** Main-state work started by `compare` (not awaited by the gate). */
  private mainWork: Promise<unknown> = Promise.resolve();
  private readonly ctrl = new AbortController();
  private readonly git: BaseChecksGit;
  private readonly deleteTree: NonNullable<BaseChecksOptions['deleteTree']>;
  private readonly run: typeof runShellCommand;
  private readonly maxEntries: number;
  /** Base runs started (tests, logs). */
  runs = 0;

  constructor(private readonly o: BaseChecksOptions) {
    const deleteTree = o.deleteTree;
    this.deleteTree = deleteTree ?? ((p, opts) => removeTree(p, opts));
    this.git = o.git ?? (deleteTree ? { ...realBaseChecksGit, remove: (projectPath, path) => removeDetachedWorktree(projectPath, path, deleteTree) } : realBaseChecksGit);
    this.run = o.run ?? runShellCommand;
    this.maxEntries = Math.max(10, o.maxEntries ?? DEFAULT_MAX_ENTRIES);
  }

  private get now(): number {
    return (this.o.now ?? Date.now)();
  }

  private sleep(ms: number): Promise<void> {
    if (this.o.sleep) return this.o.sleep(ms);
    return new Promise((r) => setTimeout(r, ms).unref?.());
  }

  get root(): string {
    return join(this.o.userDataDir, 'base-checks');
  }

  /**
   * Run `checkIds` on the merge-base of the agent's worktree with `baseRef` (each at most once per base
   * commit and check list while the answer holds). Undefined when there is nothing to compare with: an
   * untrusted project, a list that is not accepted, no merge-base. `sha` (a failed gate batch, ADR 0050): run them on
   * that commit of `baseRef` instead of a merge-base; no worktree is read then.
   */
  async compare(req: { projectId: string; baseRef: string; checkIds: readonly string[] } & ({ worktree: string; sha?: undefined } | { sha: string })): Promise<BaseComparison | undefined> {
    if (this.ctrl.signal.aborted) return undefined;
    const p = this.o.project(req.projectId);
    if (!p?.trusted || (req.sha === undefined && !existsSync(req.worktree))) return undefined;
    const list = await this.o.checks(req.projectId).catch(() => undefined);
    if (!list?.accepted || !list.checks.length) return undefined;
    const sha = req.sha ?? (await this.git.mergeBase(req.worktree, req.baseRef).catch(() => undefined));
    if (!sha || !SHA.test(sha)) return undefined;
    const wanted = list.checks.filter((c) => req.checkIds.includes(c.id));
    if (!wanted.length) return undefined;
    const { results } = await this.resultsAt(req.projectId, p.path, sha, list.hash, wanted);
    // Main's state: only for the default branch, and only from its tip.
    const failing = wanted.filter((c) => results[c.id] === 'failing');
    if (failing.length) {
      const tip = await this.defaultTip(req.projectId, req.baseRef).catch(() => undefined);
      // The base is main's tip: its answer is known already, so it is recorded before the gate says `base-failing`
      // (Autopilot never sees that work while main has no hold yet). An older base asks the tip, which may run
      // the checks: not awaited by the gate.
      if (tip?.sha === sha) await this.recordTip(req.projectId, p.path, req.baseRef, tip, failing.map((c) => c.id)).catch(() => undefined);
      else if (tip) this.mainWork = this.mainWork.then(() => this.checkMainTip(req.projectId, req.baseRef, sha, failing)).catch(() => undefined);
    }
    return { sha, results };
  }

  /** What main fails in this project, as far as the gate knows. */
  mainFailing(projectId: string): MainFailing | undefined {
    return this.main.get(projectId);
  }

  /**
   * Autopilot's hold for a project, in its words: the check to name, and, when the tip gave no answer for it
   * `UNANSWERED_SAY_AFTER` times in a row, why (the hold is about this machine, not the code).
   */
  mainHold(projectId: string): { check: string; unknown?: MainUnknownWhy } | undefined {
    const rec = this.main.get(projectId);
    const first = rec?.checks[0];
    if (!rec || !first) return undefined;
    const u = rec.unanswered?.[first.id];
    return { check: first.name, ...(u && u.times >= UNANSWERED_SAY_AFTER ? { unknown: u.why } : {}) };
  }

  /**
   * The failing part of a check's output on `sha`, handed over once (oIDE's fixer card quotes it): it is
   * not kept after that.
   */
  takeExcerpt(projectId: string, sha: string, checkId: string): string | undefined {
    const k = `${projectId}|${sha}|${checkId}`;
    const e = this.excerpts.get(k);
    this.excerpts.delete(k);
    return e;
  }

  /** The last commit a check was seen passing on (main or an agent's merge-base with it), if any. */
  lastPassing(projectId: string, checkId: string): string | undefined {
    return this.passedOn.get(`${projectId}|${checkId}`);
  }

  /**
   * Main just moved here (a fix merged into main, locally or on the forge): fetch the default branch and look
   * at its tip at once, without waiting for the debounce or the hold's own look. Nothing while main passes.
   */
  async lookNow(projectId: string): Promise<void> {
    const rec = this.main.get(projectId);
    if (!rec || this.ctrl.signal.aborted) return;
    await this.fetchMain(projectId, rec.ref, false);
    await this.refresh(projectId);
  }

  /** Check main again is running for this project. */
  isChecking(projectId: string): boolean {
    return this.checking.has(projectId);
  }

  /**
   * Check main again: fetch the default branch, drop the kept answer for its tip, run the hold's checks
   * there now and keep what they say (the hold ends when they pass). `none` when nothing holds.
   */
  checkNow(projectId: string): Promise<MainCheckOutcome> {
    const running = this.checking.get(projectId);
    if (running) return running;
    const run = this.checkNowOnce(projectId).finally(() => this.checking.delete(projectId));
    this.checking.set(projectId, run);
    return run;
  }

  private async checkNowOnce(projectId: string): Promise<MainCheckOutcome> {
    const rec = this.main.get(projectId);
    if (!rec || this.ctrl.signal.aborted) return { state: 'none' };
    const p = this.o.project(projectId);
    if (!p?.trusted) {
      this.setMain(projectId, undefined, 'list_changed');
      return { state: 'none' };
    }
    await this.fetchMain(projectId, rec.ref, true);
    const tip = await this.tipOf(p.path, rec.ref);
    if (!tip) return { state: 'failing', check: rec.checks[0]?.name ?? '', sha: rec.sha.slice(0, 12) };
    const list = await this.o.checks(projectId).catch(() => undefined);
    // A failing answer for this tip is not believed any more: the person says something changed.
    if (list) for (const c of rec.checks) this.results.delete(this.key(projectId, tip.sha, list.hash, c.id));
    const ids = rec.checks.map((c) => c.id);
    await this.recordTip(projectId, p.path, rec.ref, tip, ids);
    const now = this.main.get(projectId);
    if (!now) return { state: 'passing', sha: tip.sha.slice(0, 12) };
    const first = now.checks[0]!;
    const u = now.unanswered?.[first.id];
    if (u && now.sha === tip.sha) return { state: 'unknown', check: first.name, sha: tip.sha.slice(0, 12), why: u.why };
    return { state: 'failing', check: first.name, sha: now.sha.slice(0, 12) };
  }

  /**
   * While a project holds: fetch only its default branch (throttled by the timer, whatever the background
   * fetch interval says), then look at the tip again. One look at a time.
   */
  lookWhileHolding(): Promise<void> {
    if (this.holdLooking) return this.holdLooking;
    const run = (async () => {
      for (const [id, rec] of [...this.main]) {
        if (this.ctrl.signal.aborted) return;
        // Check main again is on it already.
        if (this.checking.has(id)) continue;
        await this.fetchMain(id, rec.ref, false);
        await this.refresh(id).catch((err: unknown) => this.o.log?.debug('base checks: looking at main again failed', { project: id, error: err instanceof Error ? err.message.slice(0, 200) : 'error' }));
      }
    })().finally(() => (this.holdLooking = undefined));
    this.holdLooking = run;
    return run;
  }

  private async fetchMain(projectId: string, ref: string, asked: boolean): Promise<void> {
    if (!this.o.fetchMain) return;
    const branch = ref.replace(/^origin\//, '');
    if (!isSafeRef(branch)) return;
    await this.o.fetchMain(projectId, branch).catch((err: unknown) => this.o.log?.debug('base checks: could not fetch main', { project: projectId, asked, error: err instanceof Error ? err.message.slice(0, 200) : 'error' }));
  }

  /**
   * The tip to judge `ref` by: the newer of the local branch and `origin/<branch>` when one contains the
   * other (a fix merged on GitHub and fetched, or committed here and not pushed yet), else `ref`'s own.
   */
  private async tipOf(projectPath: string, ref: string): Promise<{ ref: string; sha: string } | undefined> {
    const label = ref.replace(/^origin\//, '');
    const other = ref.startsWith('origin/') ? label : `origin/${label}`;
    const [own, theirs] = await Promise.all([this.git.resolve(projectPath, ref).catch(() => undefined), this.git.resolve(projectPath, other).catch(() => undefined)]);
    if (!own) return undefined;
    if (!theirs || theirs === own || !this.git.isAncestor) return { ref, sha: own };
    const newer = await this.git.isAncestor(projectPath, own, theirs).catch(() => false);
    return newer ? { ref: other, sha: theirs } : { ref, sha: own };
  }

  private armHoldLook(): void {
    if (this.main.size && !this.holdTimer && !this.ctrl.signal.aborted) {
      this.holdTimer = setInterval(() => void this.lookWhileHolding().catch(() => undefined), this.o.holdLookMs ?? HOLD_LOOK_MS);
      (this.holdTimer as { unref?: () => void }).unref?.();
    } else if (!this.main.size && this.holdTimer) {
      clearInterval(this.holdTimer);
      this.holdTimer = undefined;
    }
  }

  /** Tests: the main-state work `compare` started has finished. */
  async settled(): Promise<void> {
    let seen: Promise<unknown>;
    do {
      seen = this.mainWork;
      await seen;
    } while (seen !== this.mainWork);
  }

  /**
   * Look at main again soon (debounced): the project folder changed, or Autopilot evaluates. Only a project
   * with a record is looked at, and only `git rev-parse` runs unless the tip moved or the record expired.
   */
  poke(projectId: string): void {
    if (this.ctrl.signal.aborted || !this.main.has(projectId) || this.pokes.has(projectId)) return;
    const t = setTimeout(() => {
      this.pokes.delete(projectId);
      void this.refresh(projectId).catch(() => undefined);
    }, this.o.pokeDelayMs ?? POKE_DELAY_MS);
    (t as { unref?: () => void }).unref?.();
    this.pokes.set(projectId, t);
  }

  /**
   * Main may have moved (a fetch round, a commit in the project folder), or the record is old: run the
   * failing checks on the default branch's tip (once per tip while the answer holds) and keep that answer.
   */
  async refresh(projectId?: string): Promise<void> {
    for (const [id, rec] of [...this.main]) {
      if (projectId !== undefined && id !== projectId) continue;
      if (this.ctrl.signal.aborted) return;
      const p = this.o.project(id);
      if (!p?.trusted) {
        this.setMain(id, undefined, 'list_changed');
        continue;
      }
      const tip = await this.tipOf(p.path, rec.ref);
      if (!tip || (tip.sha === rec.sha && this.now - rec.at < FAILING_TTL_MS)) continue;
      await this.recordTip(id, p.path, rec.ref, tip, rec.checks.map((c) => c.id));
    }
  }

  /**
   * Startup: remove throwaway base worktrees a quit or a crash left behind (`<root>/<project>/<sha>`), then
   * `git worktree prune` in each known project so git forgets them. Nothing else lives under `root`.
   */
  async sweep(projects: ReadonlyArray<{ id: string; path: string }>): Promise<number> {
    let removed = 0;
    const byFolder = new Map(projects.map((p) => [safeSegment(p.id), p.path]));
    const folders = await readdir(this.root).catch(() => [] as string[]);
    for (const folder of folders) {
      const dir = join(this.root, folder);
      for (const sha of await readdir(dir).catch(() => [] as string[])) {
        await this.deleteTree(join(dir, sha), { retries: 5, delayMs: 300 }).catch(() => undefined);
        removed++;
      }
      await this.deleteTree(dir, { retries: 2, delayMs: 100 }).catch(() => undefined);
      const projectPath = byFolder.get(folder);
      // `remove` deletes the (now absent) folder and runs `git worktree prune`.
      if (projectPath) await this.git.remove(projectPath, dir).catch(() => undefined);
    }
    if (removed) this.o.log?.debug('base checks: removed leftover base worktrees', { removed });
    return removed;
  }

  /** Quit: stop the running base run (its results are not kept). */
  async dispose(): Promise<void> {
    this.ctrl.abort();
    for (const t of this.pokes.values()) clearTimeout(t);
    this.pokes.clear();
    if (this.holdTimer) clearInterval(this.holdTimer);
    this.holdTimer = undefined;
    await Promise.race([Promise.all([this.chain, this.mainWork].map((p) => p.catch(() => undefined))), new Promise((r) => setTimeout(r, 15_000).unref?.())]);
  }

  // ------------------------------------------------------------------ main's state

  /**
   * Checks failed on an agent's base: when that base is the default branch, ask its tip (the base may be an
   * old commit main has fixed since) and record what the tip says.
   */
  private async checkMainTip(projectId: string, baseRef: string, baseSha: string, failing: ProjectCheck[]): Promise<void> {
    const p = this.o.project(projectId);
    if (!p) return;
    // Asked again: main may have moved since `compare` looked.
    const tip = await this.defaultTip(projectId, baseRef);
    if (!tip) return;
    const passing = await this.recordTip(projectId, p.path, baseRef, tip, failing.map((c) => c.id));
    // The base was an older commit, and main has fixed what failed there: its `base-failing` work can come back.
    if (tip.sha !== baseSha && passing.length) {
      try {
        this.o.onTipPasses?.(projectId, baseSha, passing);
      } catch {}
    }
  }

  /**
   * The tip main is judged by (`tipOf`) when `baseRef` is the project's default branch; undefined for a
   * stacked or release branch (its failing says nothing about main), an untrusted project, or a quit.
   */
  private async defaultTip(projectId: string, baseRef: string): Promise<{ ref: string; sha: string } | undefined> {
    const p = this.o.project(projectId);
    if (!p?.trusted || this.ctrl.signal.aborted) return undefined;
    const def = await this.git.defaultBranch(p.path).catch(() => undefined);
    if (!def || def !== baseRef.replace(/^origin\//, '')) return undefined;
    return this.tipOf(p.path, baseRef);
  }

  /**
   * Run `checkIds` on `tip` (the tip `ref` is judged by, `tipOf`) and keep the answer as main's state.
   * Returns the ids that passed there.
   *
   * A record only ever names checks found failing on the commit it names: when the tip moved, every check
   * of the record is asked again there, and one the new tip gives no answer for (`unknown`: the machine,
   * the setup, a missing tool) is dropped, so a hold never outlives the commit it was found on (the gate
   * records it again if main still fails). On the same tip an unanswered check stays, believed for
   * another `FAILING_TTL_MS` (not asked again on every look), and counted: twice in a row, the hold says
   * oIDE could not run it (`mainHold`).
   */
  private async recordTip(projectId: string, projectPath: string, ref: string, tip: { ref: string; sha: string }, checkIds: string[]): Promise<string[]> {
    const list = await this.o.checks(projectId).catch(() => undefined);
    if (!list) return [];
    const cur = this.main.get(projectId);
    if (!list.accepted) {
      // No accepted list, no gate checks: nothing to hold on.
      if (cur) this.setMain(projectId, undefined, 'list_changed');
      return [];
    }
    const moved = !!cur && cur.sha !== tip.sha;
    const ids = moved ? [...new Set([...checkIds, ...cur.checks.map((c) => c.id)])] : checkIds;
    const wanted = list.checks.filter((c) => ids.includes(c.id));
    if (!wanted.length) {
      // The list no longer declares those checks.
      if (cur) this.setMain(projectId, undefined, 'list_changed');
      return [];
    }
    const { results, why } = await this.resultsAt(projectId, projectPath, tip.sha, list.hash, wanted);
    if (this.ctrl.signal.aborted) return [];
    const failing = wanted.filter((c) => results[c.id] === 'failing').map((c) => ({ id: c.id, name: c.name }));
    const passing = new Set(wanted.filter((c) => results[c.id] === 'passing').map((c) => c.id));
    // Same tip: checks of the record this look did not answer stay (while the list still declares them). A new tip: only what fails there.
    const kept = moved ? [] : (cur?.checks ?? []).filter((c) => wanted.some((w) => w.id === c.id) && !passing.has(c.id) && !failing.some((f) => f.id === c.id));
    const all = [...failing, ...kept].slice(0, 20);
    const unanswered: NonNullable<MainFailing['unanswered']> = {};
    for (const c of kept) {
      if (results[c.id] !== 'unknown') continue;
      unanswered[c.id] = { why: why[c.id] ?? 'error', times: (cur?.unanswered?.[c.id]?.times ?? 0) + 1 };
    }
    const declared = !!cur && cur.checks.every((c) => list.checks.some((l) => l.id === c.id));
    if (!all.length) this.setMain(projectId, undefined, moved ? 'tip_moved' : declared ? 'passing' : 'list_changed', tip.ref);
    else this.setMain(projectId, { ref, sha: tip.sha, checks: all, at: this.now, ...(Object.keys(unanswered).length ? { unanswered } : {}) }, undefined, tip.ref);
    if (moved || !all.length) this.o.log?.debug('base checks: main looked at again', { project: projectId, moved, failing: failing.length, unknown: wanted.length - failing.length - passing.size, holds: all.length > 0 });
    return [...passing];
  }

  private setMain(projectId: string, rec: MainFailing | undefined, ended?: MainHoldEnd, tipRef?: string): void {
    const before = this.main.get(projectId);
    if (rec) this.main.set(projectId, rec);
    else this.main.delete(projectId);
    this.armHoldLook();
    const key = (m: MainFailing | undefined) => (m ? `${m.ref}|${m.sha}|${m.checks.map((c) => c.id).join(',')}` : '');
    // What Autopilot shows: the check it names, and whether oIDE could not run it (`mainHold`).
    const shown = (m: MainFailing | undefined) => {
      const u = m?.checks[0] && m.unanswered?.[m.checks[0].id];
      return `${key(m)}|${u && u.times >= UNANSWERED_SAY_AFTER ? u.why : ''}`;
    };
    if (shown(before) === shown(rec)) return;
    if (key(before) === key(rec)) {
      try {
        this.o.onMainChanged?.(projectId);
      } catch {}
      return;
    }
    // main.log: why Autopilot holds, and why it stopped (never the output).
    const names = (m: MainFailing) => m.checks.map((c) => c.name).join(', ');
    const info = (msg: string, d: Record<string, unknown>) => (this.o.log?.info ?? this.o.log?.debug)?.call(this.o.log, msg, d);
    const lookedAt = tipRef && rec && tipRef !== rec.ref ? { tipRef } : {};
    if (!before && rec) info('Autopilot hold started: main fails a check', { project: projectId, ref: rec.ref, ...lookedAt, sha: rec.sha.slice(0, 12), checks: names(rec) });
    else if (before && !rec) info('Autopilot hold ended', { project: projectId, ref: before.ref, ...(tipRef && tipRef !== before.ref ? { tipRef } : {}), sha: before.sha.slice(0, 12), checks: names(before), why: ended ?? 'passing' });
    else if (before && rec) info('Autopilot hold goes on: main still fails a check', { project: projectId, ref: rec.ref, ...lookedAt, sha: rec.sha.slice(0, 12), checks: names(rec), was: before.sha.slice(0, 12) });
    try {
      if (!before && rec) this.o.onHold?.({ kind: 'started' });
      else if (before && !rec) this.o.onHold?.({ kind: 'ended', why: ended ?? 'passing' });
    } catch {}
    try {
      this.o.onMainChanged?.(projectId);
    } catch {}
  }

  // ------------------------------------------------------------------ base runs

  private key(projectId: string, sha: string, hash: string, checkId: string): string {
    return `${projectId}|${sha}|${hash}|${checkId}`;
  }

  private known(k: string): BaseCheckResult | undefined {
    const e = this.results.get(k);
    if (!e) return undefined;
    if (e.r === 'failing' && this.now - e.at >= FAILING_TTL_MS) {
      this.results.delete(k);
      return undefined;
    }
    return e.r;
  }

  /** Each check's result on `sha`: kept, being run by another request, or run now (one job for the rest). */
  private async resultsAt(projectId: string, projectPath: string, sha: string, hash: string, wanted: ProjectCheck[]): Promise<{ results: Record<string, BaseCheckResult>; why: Record<string, MainUnknownWhy> }> {
    const out: Record<string, BaseCheckResult> = {};
    const why: Record<string, MainUnknownWhy> = {};
    const set = (id: string, a: BaseAnswer) => {
      out[id] = a.r;
      if (a.r === 'unknown') why[id] = a.why ?? 'error';
      if (a.r === 'passing') this.passedOn.set(`${projectId}|${id}`, sha);
      if (a.r === 'failing' && a.excerpt) {
        const k = `${projectId}|${sha}|${id}`;
        this.excerpts.delete(k);
        this.excerpts.set(k, a.excerpt);
        while (this.excerpts.size > MAX_EXCERPTS) this.excerpts.delete(this.excerpts.keys().next().value!);
      }
    };
    const waits: Array<Promise<void>> = [];
    const missing: ProjectCheck[] = [];
    for (const c of wanted) {
      const k = this.key(projectId, sha, hash, c.id);
      const known = this.known(k);
      const running = this.pending.get(k);
      if (known) set(c.id, { r: known });
      else if (running) waits.push(running.then((a) => set(c.id, a)));
      else missing.push(c);
    }
    if (missing.length) {
      const job = this.enqueue(() => this.runAt(projectId, projectPath, sha, missing));
      for (const c of missing) {
        const k = this.key(projectId, sha, hash, c.id);
        const one = job.then(
          (m): BaseAnswer => m.get(c.id) ?? { r: 'unknown', why: 'error' },
          (): BaseAnswer => ({ r: 'unknown', why: 'error' }),
        );
        this.pending.set(k, one);
        waits.push(
          one.then((a) => {
            this.pending.delete(k);
            // `unknown` (it could not tell: the machine, the setup, a quit) is never kept: the next request tries again.
            if (a.r !== 'unknown') this.keep(k, a.r);
            set(c.id, a);
          }),
        );
      }
    }
    await Promise.all(waits);
    return { results: out, why };
  }

  private keep(k: string, r: Exclude<BaseCheckResult, 'unknown'>): void {
    this.results.delete(k);
    this.results.set(k, { r, at: this.now });
    while (this.results.size > this.maxEntries) this.results.delete(this.results.keys().next().value!);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.catch(() => undefined).then(fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Wait while the CPU is busy (as a gate check run does), at most `MAX_MACHINE_WAIT_MS`. */
  private waitForMachine(signal: AbortSignal): Promise<void> {
    return waitForMachine({ ...(this.o.machine ? { machine: this.o.machine } : {}), signal, now: () => this.now, sleep: (ms) => this.sleep(ms) });
  }

  /** One command in the base worktree: its exit, whether it hit its timeout, and the end of its output. */
  private async runCommand(cwd: string, command: string, timeoutMs: number, signal: AbortSignal, env: Record<string, string> = {}): Promise<{ exitCode: number | null; timedOut: boolean; output: string }> {
    const local = new AbortController();
    let timedOut = false;
    const onAbort = () => local.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      local.abort();
    }, timeoutMs);
    let output = '';
    try {
      const r = await this.run(cwd, command, {
        signal: local.signal,
        env: { ...CHECK_RUN_ENV, ...env },
        onOutput: (chunk) => {
          output += chunk;
          if (output.length > OUTPUT_KEEP * 2) output = output.slice(-OUTPUT_KEEP);
        },
      });
      return { exitCode: r.exitCode, timedOut, output };
    } catch {
      return { exitCode: null, timedOut, output };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * One check in the base worktree, its failing test files once more when it declares `rerunFiles` and its
   * report names them (as gate and landing checks do): one flaky or load-timed-out test on main is not a base
   * failure. Undefined when stopped.
   */
  private async runCheck(projectId: string, dir: string, c: ProjectCheck, signal: AbortSignal): Promise<{ exitCode: number | null; timedOut: boolean; output: string } | undefined> {
    const rerun = c.rerunFiles && (this.o.rerunFailed?.() ?? true) ? c.rerunFiles : undefined;
    // A report the base commit carries must never name this run's failures.
    const fresh = rerun ? await removeReport(dir, rerun.report) : false;
    const first = await this.runCommand(dir, c.command, c.timeoutSec * 1000, signal);
    if (signal.aborted) return undefined;
    if (!rerun || !fresh || first.exitCode === 0 || first.timedOut) return first;
    const files = await filesToRerun(dir, rerun.report);
    if (!files?.length) return first;
    await this.waitForMachine(signal);
    if (signal.aborted) return undefined;
    const again = await runCheckFiles(this.run, dir, c, rerun.command, files, signal);
    if (signal.aborted) return undefined;
    this.o.log?.debug('base checks: ran the failing test files again', { project: projectId, check: c.id, files: files.length, status: again.status });
    return { exitCode: again.exitCode ?? null, timedOut: again.status === 'timed-out', output: again.output };
  }

  /** What prepares the base worktree (`worktreeSetup`). Only the lockfile's name is logged. */
  private async setupFor(projectId: string, projectPath: string, dir: string): Promise<{ command: string; lockfile?: string } | undefined> {
    const setup = await worktreeSetup(this.o, projectPath, dir);
    if (setup?.lockfile) this.o.log?.debug('base checks: installing dependencies from the lockfile', { project: projectId, lockfile: setup.lockfile });
    return setup;
  }

  /** One base run: a throwaway worktree at `sha`, the setup, each check, then the worktree goes. */
  private async runAt(projectId: string, projectPath: string, sha: string, checks: ProjectCheck[]): Promise<Map<string, BaseAnswer>> {
    const out = new Map<string, BaseAnswer>();
    const signal = this.ctrl.signal;
    if (signal.aborted) return out;
    const p = this.o.project(projectId);
    if (!p?.trusted) return out;
    this.runs++;
    const dir = join(this.root, safeSegment(projectId), sha.slice(0, 12));
    const started = this.now;
    try {
      if (existsSync(dir)) await this.git.remove(projectPath, dir);
      await mkdir(join(this.root, safeSegment(projectId)), { recursive: true });
      await this.git.add(projectPath, dir, sha);
      const setup = await this.setupFor(projectId, projectPath, dir);
      const hadSetup = !!setup;
      if (setup) {
        await this.waitForMachine(signal);
        const r = await this.runCommand(dir, setup.command, SETUP_TIMEOUT_MS, signal, SETUP_ENV);
        if (r.exitCode !== 0) {
          this.o.log?.debug('base checks: the setup failed on the base', { project: projectId, lockfile: setup.lockfile, exitCode: r.exitCode, timedOut: r.timedOut });
          for (const c of checks) out.set(c.id, { r: 'unknown', why: 'setup' });
          return out;
        }
      }
      for (const c of checks) {
        await this.waitForMachine(signal);
        if (signal.aborted) break;
        const r = await this.runCheck(projectId, dir, c, signal);
        if (!r) break;
        const a = baseAnswer(r, { setup: hadSetup });
        out.set(c.id, a.r === 'failing' ? { ...a, excerpt: failingExcerpt(r.output) } : a);
      }
      this.o.log?.debug('base checks ran', { project: projectId, checks: checks.length, failing: [...out.values()].filter((a) => a.r === 'failing').length, unknown: [...out.values()].filter((a) => a.r === 'unknown').length, ms: this.now - started });
    } catch (err) {
      this.o.log?.debug('base checks could not run', { project: projectId, error: err instanceof Error ? err.message.slice(0, 200) : 'error' });
    } finally {
      await this.git.remove(projectPath, dir).catch(() => undefined);
    }
    return out;
  }
}
