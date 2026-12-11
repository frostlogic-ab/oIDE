import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Git, removeTree, runShellCommand } from '@oide/git';
import type { ChecksRunCheck, MainUnknownWhy, ProjectCheck } from '@oide/protocol';
import { addDetachedWorktree, baseAnswer, removeDetachedWorktree, safeSegment, SETUP_TIMEOUT_MS, type BaseCheckResult } from './base-checks.js';
import { filesToRerun } from './check-report.js';
import type { CheckedTree, CheckedTrees, CheckedTreeSource } from './checked-trees.js';
import { removeReport, runCheckCommand, runCheckFiles, waitForMachine } from './check-run.js';
import { SETUP_ENV, lockfilesHash, worktreeSetup, type WorktreeSetupSource } from './default-setup.js';

/**
 * The checks of a landing batch (ADR 0038 amendment 2026-12-11, Batches; wiki verification.md and git-worktrees.md):
 * the project's accepted checks, once, on the commit main would end at.
 *
 * - They run in the project's **landing worktree**, `<userData>/landing-checks/<projectId>`: detached, oIDE's own, never
 *   an agent's, kept between batches so its dependencies stay warm. Before each run `git checkout --detach --force <sha>`
 *   and `git clean -ffd` (untracked files only: ignored ones such as `node_modules` stay). The project's `.oide/setup`,
 *   else the lockfile's install line, runs on first use and whenever it or a lockfile changed since it last ran there.
 * - The rules of the gate's and the base's runs: trusted projects only; only the list in the main checkout that a person
 *   accepted here; `CHECK_RUN_ENV`; each command waits while the CPU is busy; a timeout, load symptoms or a missing
 *   dependency is `unknown` (`baseAnswer`); a check with `rerunFiles` runs its failing test files once more.
 * - One check at a time per project, and it takes one of the gate's slots (`slot`), so an overloaded machine runs no
 *   more at once than before. It stops at the first check that does not pass: nothing lands then.
 * - The worktree goes when the project leaves Merge into main (`retain`), and one left by the last run at startup (`sweep`).
 * Output is untrusted text, matched in memory and never kept; only check names are logged.
 *
 * Gate batches (ADR 0050) use a second instance with their own folder (`folder: 'gate-batches'`), no slot of their own
 * (ChecksService already holds one for the batch) and `all`: every check runs, so a failed batch knows each check that
 * failed, and `rows` carry each check's result and output for the members' Review (ChecksService keeps them). A part of
 * a failed batch runs the checks that failed before the others (`first`), not those main fails too (`skip`), and stops
 * at the first failure (`stopAtFailure`).
 *
 * Both instances keep a run that passed every check on its first try in `trees` (checked-trees.ts), by the tree of the
 * commit checked; `passedBefore` is what the landing queue asks before it runs a batch's checks.
 */
export type LandingCheckResult =
  | { state: 'passed'; rows?: LandingCheckRow[] }
  /** `checks`: the names of the checks that failed (or, `unknown`, gave no answer, `why`). */
  | { state: 'failed'; checks: string[]; rows?: LandingCheckRow[] }
  | { state: 'unknown'; checks: string[]; why: MainUnknownWhy; rows?: LandingCheckRow[] }
  | { state: 'cancelled' };

/** One check of a run, as the gate shows it (`check(…, { all: true })`): its row and its output (untrusted text). */
export interface LandingCheckRow {
  row: ChecksRunCheck;
  /** What it says about the tree (`baseAnswer`): `unknown` for load, a timeout or a missing tool. */
  answer: BaseCheckResult;
  output: { text: string; truncated: boolean };
  /** The first try's output, when its failing test files ran once more (`rerunFiles`). */
  first?: { text: string; truncated: boolean };
}

export interface LandingCheckOptions {
  /** Run every check instead of stopping at the first that does not pass (gate batches). */
  all?: boolean;
  /** With `all`: stop at the first check that fails on the code; `rows` then holds the ones that ran. */
  stopAtFailure?: boolean;
  /** Ids of the checks to run before the others. */
  first?: ReadonlySet<string>;
  /** Ids of checks not to run at all (no row). `passed` then says nothing about them. */
  skip?: ReadonlySet<string>;
  /** Each check's row as it starts and ends. */
  onRow?: (index: number, row: ChecksRunCheck) => void;
}

export interface LandingChecksGit {
  /** `git worktree add --detach <path> <sha>`. */
  add(projectPath: string, path: string, sha: string): Promise<void>;
  /** The kept worktree on `sha`, with no change or untracked file left over (ignored files stay). */
  checkout(path: string, sha: string): Promise<void>;
  /** Delete the folder and `git worktree prune`. */
  remove(projectPath: string, path: string): Promise<void>;
}

export interface LandingChecksOptions extends WorktreeSetupSource {
  userDataDir: string;
  /** The folder under `<userData>` its worktrees live in (default `landing-checks`; gate batches: `gate-batches`). */
  folder?: string;
  project(id: string): { path: string; trusted: boolean } | undefined;
  /** The project's checks from its main checkout, and whether a person accepted that list here. */
  checks(projectId: string): Promise<{ checks: ProjectCheck[]; accepted: boolean }>;
  /** One of the gate's check slots (ChecksService.takeSlot); undefined when `signal` aborted or oIDE quits. */
  slot?(signal: AbortSignal): Promise<(() => void) | undefined>;
  /** Settings › Agents › Run failed checks once more (default on). */
  rerunFailed?(): boolean;
  machine?: { cpuLoad(): number | undefined };
  deleteTree?: (path: string, opts: { retries: number; delayMs: number }) => Promise<void>;
  git?: LandingChecksGit;
  run?: typeof runShellCommand;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** Passed answers are kept here, as `source` (checked-trees.ts). Unset: none kept or reused. */
  trees?: { store: CheckedTrees; source: CheckedTreeSource };
  /** Tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** A project's landing worktree. */
interface Tree {
  projectPath: string;
  dir: string;
  /** Aborted when the worktree has to go (`retain`, `dispose`). */
  ctrl: AbortController;
  /** The last run there has ended. */
  chain: Promise<unknown>;
  /** The worktree was made by this process and is thought to be whole. */
  made: boolean;
  /** What the setup last ran for (its command and the lockfiles' hash), and whether it left a `node_modules`. */
  installed?: { key: string; modules: boolean };
}

export class LandingChecksService {
  private readonly trees = new Map<string, Tree>();
  /** Landing worktrees being deleted: a check asked for meanwhile waits, then makes a new one. */
  private readonly leaving = new Map<string, Promise<unknown>>();
  private swept: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly git: LandingChecksGit;
  private readonly run: typeof runShellCommand;
  private readonly deleteTree: NonNullable<LandingChecksOptions['deleteTree']>;
  /** Setups run (tests, logs). */
  setups = 0;

  constructor(private readonly o: LandingChecksOptions) {
    this.run = o.run ?? runShellCommand;
    this.deleteTree = o.deleteTree ?? ((p, opts) => removeTree(p, opts));
    this.git = o.git ?? {
      add: addDetachedWorktree,
      async checkout(path, sha) {
        const git = new Git({ cwd: path });
        await git.run(['checkout', '--quiet', '--detach', '--force', sha], { timeoutMs: 10 * 60_000 });
        await git.run(['clean', '-ffdq'], { timeoutMs: 10 * 60_000 });
      },
      remove: (projectPath, path) => removeDetachedWorktree(projectPath, path, this.deleteTree),
    };
  }

  get root(): string {
    return join(this.o.userDataDir, this.o.folder ?? 'landing-checks');
  }

  /** The project's landing worktree folder. */
  dirOf(projectId: string): string {
    return join(this.root, safeSegment(projectId));
  }

  /** Run the project's checks once on `sha`, after any earlier run there ended. Never throws. */
  check(projectId: string, sha: string, signal: AbortSignal, opts: LandingCheckOptions = {}): Promise<LandingCheckResult> {
    const p = this.o.project(projectId);
    if (this.closed || !p?.trusted) return Promise.resolve({ state: 'cancelled' });
    let t = this.trees.get(projectId);
    if (!t) this.trees.set(projectId, (t = { projectPath: p.path, dir: this.dirOf(projectId), ctrl: new AbortController(), chain: this.leaving.get(projectId) ?? Promise.resolve(), made: false }));
    const tree = t;
    const both = AbortSignal.any([signal, tree.ctrl.signal]);
    return this.enqueue(tree, () => this.checkNow(projectId, tree, sha, both, opts)).catch((err: unknown): LandingCheckResult => {
      if (both.aborted) return { state: 'cancelled' };
      this.o.log?.warn('landing checks could not run', { project: projectId, error: err instanceof Error ? err.message.slice(0, 200) : 'error' });
      return { state: 'unknown', checks: [], why: 'error' };
    });
  }

  /**
   * The passed answer kept for the project's accepted checks on the tree of `sha` (a gate batch's or a landing batch's),
   * if any: the checks need not run again. Never throws.
   */
  async passedBefore(projectId: string, sha: string): Promise<CheckedTree | undefined> {
    const trees = this.o.trees?.store;
    const p = this.o.project(projectId);
    if (!trees || this.closed || !p?.trusted) return undefined;
    try {
      const list = await this.o.checks(projectId);
      if (!list.accepted || !list.checks.length) return undefined;
      return await trees.find(projectId, sha, list.checks);
    } catch {
      return undefined;
    }
  }

  /** Landing worktrees of projects not in `on` go (their running check is stopped first). */
  retain(on: ReadonlySet<string>): void {
    for (const id of [...this.trees.keys()]) if (!on.has(id)) void this.release(id);
  }

  /** Stop the project's check and delete its landing worktree. */
  release(projectId: string): Promise<unknown> {
    const t = this.trees.get(projectId);
    if (!t) return this.leaving.get(projectId) ?? Promise.resolve();
    this.trees.delete(projectId);
    t.ctrl.abort();
    const gone = t.chain
      .then(() => this.git.remove(t.projectPath, t.dir))
      .catch(() => undefined)
      .finally(() => {
        if (this.leaving.get(projectId) === gone) this.leaving.delete(projectId);
        this.o.log?.debug('landing checks: removed the landing worktree', { project: projectId });
      });
    this.leaving.set(projectId, gone);
    return gone;
  }

  /**
   * Startup: landing worktrees the last run left are deleted, then `git worktree prune` in each known project. Checks
   * asked for meanwhile wait for it.
   */
  sweep(projects: ReadonlyArray<{ id: string; path: string }>): Promise<number> {
    const run = (async () => {
      const folders = await readdir(this.root).catch(() => [] as string[]);
      const paths = new Map(projects.map((p) => [safeSegment(p.id), p.path]));
      for (const f of folders) {
        const dir = join(this.root, f);
        const projectPath = paths.get(f);
        if (projectPath) await this.git.remove(projectPath, dir).catch(() => undefined);
        else await this.deleteTree(dir, { retries: 5, delayMs: 300 }).catch(() => undefined);
      }
      if (folders.length) this.o.log?.debug('landing checks: removed leftover landing worktrees', { removed: folders.length });
      return folders.length;
    })();
    this.swept = run.catch(() => undefined);
    return run;
  }

  /** Quit: stop the running checks. The worktrees stay until the next start's sweep. */
  async dispose(): Promise<void> {
    this.closed = true;
    const all = [...this.trees.values()];
    for (const t of all) t.ctrl.abort();
    await Promise.race([Promise.all([...all.map((t) => t.chain), ...this.leaving.values()]), new Promise((r) => setTimeout(r, 15_000).unref?.())]);
  }

  private enqueue<T>(t: Tree, fn: () => Promise<T>): Promise<T> {
    const run = t.chain.then(fn);
    t.chain = run.catch(() => undefined);
    return run;
  }

  private async checkNow(projectId: string, t: Tree, sha: string, signal: AbortSignal, opts: LandingCheckOptions): Promise<LandingCheckResult> {
    await this.swept;
    if (signal.aborted) return { state: 'cancelled' };
    const release = this.o.slot ? await this.o.slot(signal) : () => undefined;
    if (!release) return { state: 'cancelled' };
    try {
      if (signal.aborted || !this.o.project(projectId)?.trusted) return { state: 'cancelled' };
      const list = await this.o.checks(projectId);
      if (!list.accepted || !list.checks.length) return { state: 'unknown', checks: [], why: 'error' };
      await this.ready(projectId, t, sha);
      if (signal.aborted) return { state: 'cancelled' };
      const setup = await this.install(projectId, t, signal);
      if (signal.aborted) return { state: 'cancelled' };
      if (setup === 'failed') return { state: 'unknown', checks: [], why: 'setup' };
      const rows: LandingCheckRow[] = [];
      const failing: string[] = [];
      const unknown: Array<{ name: string; why: MainUnknownWhy }> = [];
      const planned = [...list.checks.entries()].filter(([, c]) => !opts.skip?.has(c.id));
      const order = [...planned.filter(([, c]) => opts.first?.has(c.id)), ...planned.filter(([, c]) => !opts.first?.has(c.id))];
      for (const [i, c] of order) {
        opts.onRow?.(i, { id: c.id, name: c.name, status: 'running' });
        const a = await this.runCheck(t.dir, c, setup === 'done', signal);
        if (!a || signal.aborted) return { state: 'cancelled' };
        rows.push(a.row);
        opts.onRow?.(i, a.row.row);
        if (a.answer.r === 'failing') failing.push(c.name);
        if (a.answer.r === 'unknown') unknown.push({ name: c.name, why: a.answer.why ?? 'error' });
        if (opts.all ? opts.stopAtFailure && a.answer.r === 'failing' : a.answer.r !== 'passing') break;
      }
      // In the list's order, also when some ran first.
      const at = (r: LandingCheckRow) => list.checks.findIndex((c) => c.id === r.row.id);
      const detail = opts.all ? { rows: rows.sort((a, b) => at(a) - at(b)) } : {};
      // A check that failed on the code says more than one that gave no answer.
      if (failing.length) return { state: 'failed', checks: failing, ...detail };
      if (unknown.length) return { state: 'unknown', checks: unknown.map((u) => u.name), why: unknown[0]!.why, ...detail };
      // Every check ran and passed on its first try (`record` refuses anything else): this tree need not run again.
      if (this.o.trees && !signal.aborted) {
        const { store, source } = this.o.trees;
        await store.record(projectId, sha, list.checks, source, rows.map((r) => r.row)).catch(() => false);
      }
      return { state: 'passed', ...detail };
    } finally {
      release();
    }
  }

  /** The landing worktree on `sha`: the kept one when it can be put there, else made anew. */
  private async ready(projectId: string, t: Tree, sha: string): Promise<void> {
    if (t.made && existsSync(join(t.dir, '.git'))) {
      try {
        return await this.git.checkout(t.dir, sha);
      } catch (err) {
        this.o.log?.debug('landing checks: the landing worktree is made anew', { project: projectId, error: err instanceof Error ? err.message.slice(0, 200) : 'error' });
      }
    }
    t.made = false;
    delete t.installed;
    await this.git.remove(t.projectPath, t.dir);
    await mkdir(this.root, { recursive: true });
    await this.git.add(t.projectPath, t.dir, sha);
    t.made = true;
  }

  /** The dependencies, when the setup or a lockfile changed since they were last installed there. */
  private async install(projectId: string, t: Tree, signal: AbortSignal): Promise<'done' | 'none' | 'failed'> {
    const setup = await worktreeSetup(this.o, t.projectPath, t.dir);
    if (!setup) return 'none';
    const key = `${setup.command}|${await lockfilesHash(t.dir)}`;
    const modules = () => existsSync(join(t.dir, 'node_modules'));
    // `node_modules` that git does not ignore went with the clean: installed again.
    if (t.installed?.key === key && (!t.installed.modules || modules())) return 'done';
    delete t.installed;
    await this.waitForMachine(signal);
    if (signal.aborted) return 'failed';
    this.setups++;
    this.o.log?.debug('landing checks: preparing the landing worktree', { project: projectId, lockfile: setup.lockfile });
    const r = await runCheckCommand(this.run, t.dir, setup.command, SETUP_TIMEOUT_MS / 1000, signal, { env: SETUP_ENV });
    if (r.status !== 'passed') {
      if (!signal.aborted) this.o.log?.debug('landing checks: the setup failed', { project: projectId, lockfile: setup.lockfile, exitCode: r.exitCode, status: r.status });
      return 'failed';
    }
    t.installed = { key, modules: modules() };
    return 'done';
  }

  /** One check, its failing test files once more when its report names them; undefined when stopped. */
  private async runCheck(dir: string, c: ProjectCheck, hadSetup: boolean, signal: AbortSignal): Promise<{ answer: ReturnType<typeof baseAnswer>; row: LandingCheckRow } | undefined> {
    await this.waitForMachine(signal);
    if (signal.aborted) return undefined;
    const rerun = c.rerunFiles && (this.o.rerunFailed?.() ?? true) ? c.rerunFiles : undefined;
    // A report left by an earlier batch must never name this run's failures.
    const fresh = rerun ? await removeReport(dir, rerun.report) : false;
    const first = await runCheckCommand(this.run, dir, c.command, c.timeoutSec, signal);
    let r = first;
    let files: string[] | undefined;
    if (rerun && fresh && r.status === 'failed' && !signal.aborted) {
      files = await filesToRerun(dir, rerun.report);
      if (files) r = await runCheckFiles(this.run, dir, c, rerun.command, files, signal);
    }
    if (signal.aborted) return undefined;
    const answer = baseAnswer({ exitCode: r.exitCode ?? null, timedOut: r.status === 'timed-out', output: r.output }, { setup: hadSetup });
    const rerunOf = r !== first && files ? { firstTry: { status: 'failed' as const, ...(first.exitCode !== undefined ? { exitCode: first.exitCode } : {}), durationMs: first.durationMs }, rerunFiles: files.slice(0, 10).map((f) => f.slice(0, 300)) } : {};
    const status = r !== first && r.status === 'passed' ? 'flaky' : r.status;
    const row: ChecksRunCheck = { id: c.id, name: c.name, status, durationMs: r.durationMs, ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), ...rerunOf };
    return { answer, row: { row, answer: answer.r, output: { text: r.output, truncated: r.truncated }, ...(r !== first ? { first: { text: first.output, truncated: first.truncated } } : {}) } };
  }

  private waitForMachine(signal: AbortSignal): Promise<void> {
    const sleep = this.o.sleep ?? ((ms: number) => abortableSleep(ms, signal));
    return waitForMachine({ ...(this.o.machine ? { machine: this.o.machine } : {}), signal, now: this.o.now ?? Date.now, sleep });
  }
}

/** `ms`, or less when `signal` aborts. */
function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    (timer as { unref?: () => void }).unref?.();
    signal.addEventListener('abort', done, { once: true });
  });
}
