import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Git, defaultBranch as gitDefaultBranch, isSafeRef, removeTree, runShellCommand } from '@oide/git';
import type { ProjectCheck } from '@oide/protocol';
import { hasCodeFailure, hasLoadSymptom } from './check-failures.js';
import { CHECK_RUN_ENV, CPU_THRESHOLD, MACHINE_POLL_MS, MAX_MACHINE_WAIT_MS } from './checks.js';

/**
 * Not caused by this branch (wiki verification.md › Base comparison): when a gate check fails on an
 * agent's branch, oIDE runs the same check once on the branch's **base**, the merge-base with the branch
 * it lands on, so the gate can tell the branch's failures from main's.
 *
 * - The base runs in a throwaway detached worktree (`<userData>/base-checks/<project>/<sha>`), with the
 *   project's `.oide/setup` first, then removed. Trusted projects only, and only the accepted list from
 *   the main checkout (the same rules as ChecksService).
 * - At most one base run at a time in the app; every other request waits its turn. Like a gate check run,
 *   each command waits while the CPU is busy (`machine`, at most `MAX_MACHINE_WAIT_MS`).
 * - A check passes on the base when it exits 0, and fails there when it exits otherwise with no sign of an
 *   overloaded machine or of missing dependencies. `unknown` instead: a timeout; output with only load
 *   symptoms (EPERM, a test timeout, a worker that could not start); a tool or module that is not installed
 *   (exit 127, "command not found", "Cannot find module"); a base run that could not run at all (the
 *   worktree, the setup, oIDE quitting). Without a `.oide/setup` the base worktree has no dependencies of
 *   its own, so only a recognisable code failure (an assertion, a type error, lint errors) counts as
 *   failing there. The gate treats `unknown` as the branch's failure, as before.
 * - Throwaway worktrees left by a quit or a crash are swept at startup (`sweep`).
 * - Answers are kept per base commit, check list and check, so eight agents on the same main cost one base
 *   run, and a request for a check another request is already running waits for that run. `unknown` is
 *   never kept (the next request tries again), and `failing` only for `FAILING_TTL_MS`.
 *
 * Main's state per project, for Autopilot's hold: a declared check failing on the tip of the project's
 * default branch. A failure on an agent's older merge-base is first checked on the tip; only the tip's
 * answer is recorded. It is looked at again (`refresh`) after each fetch round, and (`poke`, debounced)
 * when the project folder changes or Autopilot evaluates. A record names only what failed on the commit it
 * names: once the tip moves, a check the new tip does not fail (or gives no answer for) is dropped, so a
 * fix on main ends the hold without a restart. Only ids, commits and check names; output is matched in
 * memory and never kept.
 */

export type BaseCheckResult = 'failing' | 'passing' | 'unknown';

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
}

export interface BaseChecksGit {
  /** `git merge-base HEAD <ref>` in the agent's worktree. */
  mergeBase(worktree: string, ref: string): Promise<string | undefined>;
  /** The commit `ref` names in the project. */
  resolve(projectPath: string, ref: string): Promise<string | undefined>;
  /** The project's default branch name (`main`). */
  defaultBranch(projectPath: string): Promise<string | undefined>;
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
  /** The machine's CPU use (0..1, undefined while not known): base commands wait while it is busy. */
  machine?: { cpuLoad(): number | undefined };
  git?: BaseChecksGit;
  run?: typeof runShellCommand;
  /** Main's state for a project changed (it fails a check now, or no longer). */
  onMainChanged?(projectId: string): void;
  /**
   * Checks that failed on an agent's older base pass on the default branch's tip: work left `base-failing`
   * on `baseSha` can come back now (main merged in), not only once main moves again.
   */
  onTipPasses?(projectId: string, baseSha: string, checkIds: string[]): void;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** Results kept at most (oldest go first). */
  maxEntries?: number;
  /** Tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pokeDelayMs?: number;
}

const SETUP_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_MAX_ENTRIES = 500;
/** A base check found failing is believed this long, then run again when asked. */
export const FAILING_TTL_MS = 30 * 60_000;
/** Quiet time before a poke looks at main again (a burst of file changes is one look). */
export const POKE_DELAY_MS = 3_000;
/** Output kept in memory per base command, to tell load from a code failure. */
const OUTPUT_KEEP = 64 * 1024;
const SHA = /^[0-9a-f]{7,64}$/i;

function safeSegment(id: string): string {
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

/**
 * How a base command ended: passing, a real failure, or something that says nothing about main.
 * `setup`: the project's `.oide/setup` ran in the base worktree first (else it has no dependencies).
 */
export function baseResult(r: { exitCode: number | null; timedOut: boolean; output: string }, opts: { setup: boolean } = { setup: true }): BaseCheckResult {
  if (r.timedOut) return 'unknown';
  if (r.exitCode === 0) return 'passing';
  const code = hasCodeFailure(r.output);
  if (r.exitCode === 127 || (hasMissingDependency(r.output) && !code)) return 'unknown';
  if (hasLoadSymptom(r.output) && !code) return 'unknown';
  // No setup: a failure that is not recognisably the code's may be the missing dependencies.
  if (!opts.setup && !code) return 'unknown';
  return 'failing';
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
  async add(projectPath, path, sha) {
    if (!SHA.test(sha)) throw new Error('Not a commit');
    await new Git({ cwd: projectPath }).run(['worktree', 'add', '--detach', '--', path, sha], { timeoutMs: 10 * 60_000 });
  },
  async remove(projectPath, path) {
    // Never `git worktree remove`: on Windows it follows node_modules junctions (WorktreeManager.remove).
    await removeTree(path, { retries: 5, delayMs: 300 }).catch(() => undefined);
    await new Git({ cwd: projectPath }).run(['worktree', 'prune']).catch(() => undefined);
  },
};

export class BaseChecksService {
  private readonly results = new Map<string, { r: Exclude<BaseCheckResult, 'unknown'>; at: number }>();
  private readonly pending = new Map<string, Promise<BaseCheckResult>>();
  private readonly main = new Map<string, MainFailing>();
  private readonly pokes = new Map<string, ReturnType<typeof setTimeout>>();
  /** The one base run at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  /** Main-state work started by `compare` (not awaited by the gate). */
  private mainWork: Promise<unknown> = Promise.resolve();
  private readonly ctrl = new AbortController();
  private readonly git: BaseChecksGit;
  private readonly run: typeof runShellCommand;
  private readonly maxEntries: number;
  /** Base runs started (tests, logs). */
  runs = 0;

  constructor(private readonly o: BaseChecksOptions) {
    this.git = o.git ?? realBaseChecksGit;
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
   * untrusted project, a list that is not accepted, no merge-base.
   */
  async compare(req: { projectId: string; worktree: string; baseRef: string; checkIds: readonly string[] }): Promise<BaseComparison | undefined> {
    if (this.ctrl.signal.aborted) return undefined;
    const p = this.o.project(req.projectId);
    if (!p?.trusted || !existsSync(req.worktree)) return undefined;
    const list = await this.o.checks(req.projectId).catch(() => undefined);
    if (!list?.accepted || !list.checks.length) return undefined;
    const sha = await this.git.mergeBase(req.worktree, req.baseRef).catch(() => undefined);
    if (!sha) return undefined;
    const wanted = list.checks.filter((c) => req.checkIds.includes(c.id));
    if (!wanted.length) return undefined;
    const results = await this.resultsAt(req.projectId, p.path, sha, list.hash, wanted);
    // Main's state: only for the default branch, and only from its tip (not awaited by the gate).
    const failing = wanted.filter((c) => results[c.id] === 'failing');
    if (failing.length) this.mainWork = this.mainWork.then(() => this.checkMainTip(req.projectId, req.baseRef, sha, failing)).catch(() => undefined);
    return { sha, results };
  }

  /** What main fails in this project, as far as the gate knows. */
  mainFailing(projectId: string): MainFailing | undefined {
    return this.main.get(projectId);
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
        this.setMain(id, undefined);
        continue;
      }
      const tip = await this.git.resolve(p.path, rec.ref).catch(() => undefined);
      if (!tip || (tip === rec.sha && this.now - rec.at < FAILING_TTL_MS)) continue;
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
        await removeTree(join(dir, sha), { retries: 5, delayMs: 300 }).catch(() => undefined);
        removed++;
      }
      await removeTree(dir, { retries: 2, delayMs: 100 }).catch(() => undefined);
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
    await Promise.race([Promise.all([this.chain, this.mainWork].map((p) => p.catch(() => undefined))), new Promise((r) => setTimeout(r, 15_000).unref?.())]);
  }

  // ------------------------------------------------------------------ main's state

  /**
   * Checks failed on an agent's base: when that base is the default branch, ask its tip (the base may be an
   * old commit main has fixed since) and record what the tip says.
   */
  private async checkMainTip(projectId: string, baseRef: string, baseSha: string, failing: ProjectCheck[]): Promise<void> {
    const p = this.o.project(projectId);
    if (!p?.trusted || this.ctrl.signal.aborted) return;
    const label = baseRef.replace(/^origin\//, '');
    const def = await this.git.defaultBranch(p.path).catch(() => undefined);
    // A stacked or release branch failing says nothing about main.
    if (!def || def !== label) return;
    const tip = await this.git.resolve(p.path, baseRef).catch(() => undefined);
    if (!tip) return;
    const passing = await this.recordTip(projectId, p.path, baseRef, tip, failing.map((c) => c.id));
    // The base was an older commit, and main has fixed what failed there: its `base-failing` work can come back.
    if (tip !== baseSha && passing.length) {
      try {
        this.o.onTipPasses?.(projectId, baseSha, passing);
      } catch {}
    }
  }

  /**
   * Run `checkIds` on `tip` of `ref` and keep the answer as main's state. Returns the ids that passed there.
   *
   * A record only ever names checks found failing on the commit it names: when the tip moved, every check
   * of the record is asked again there, and one the new tip gives no answer for (`unknown`: the machine,
   * the setup, a missing tool) is dropped, so a hold never outlives the commit it was found on (the gate
   * records it again if main still fails). On the same tip an unanswered check stays, believed for
   * another `FAILING_TTL_MS` (not asked again on every look).
   */
  private async recordTip(projectId: string, projectPath: string, ref: string, tip: string, checkIds: string[]): Promise<string[]> {
    const list = await this.o.checks(projectId).catch(() => undefined);
    if (!list) return [];
    const cur = this.main.get(projectId);
    if (!list.accepted) {
      // No accepted list, no gate checks: nothing to hold on.
      if (cur) this.setMain(projectId, undefined);
      return [];
    }
    const moved = !!cur && cur.sha !== tip;
    const ids = moved ? [...new Set([...checkIds, ...cur.checks.map((c) => c.id)])] : checkIds;
    const wanted = list.checks.filter((c) => ids.includes(c.id));
    if (!wanted.length) {
      // The list no longer declares those checks.
      if (cur) this.setMain(projectId, undefined);
      return [];
    }
    const results = await this.resultsAt(projectId, projectPath, tip, list.hash, wanted);
    if (this.ctrl.signal.aborted) return [];
    const failing = wanted.filter((c) => results[c.id] === 'failing').map((c) => ({ id: c.id, name: c.name }));
    const passing = new Set(wanted.filter((c) => results[c.id] === 'passing').map((c) => c.id));
    // Same tip: checks of the record this look did not answer stay. A new tip: only what fails there.
    const kept = moved ? [] : (cur?.checks ?? []).filter((c) => !passing.has(c.id) && !failing.some((f) => f.id === c.id));
    const all = [...failing, ...kept].slice(0, 20);
    if (!all.length) this.setMain(projectId, undefined);
    else this.setMain(projectId, { ref, sha: tip, checks: all, at: this.now });
    if (moved || !all.length) this.o.log?.debug('base checks: main looked at again', { project: projectId, moved, failing: failing.length, unknown: wanted.length - failing.length - passing.size, holds: all.length > 0 });
    return [...passing];
  }

  private setMain(projectId: string, rec: MainFailing | undefined): void {
    const before = this.main.get(projectId);
    if (rec) this.main.set(projectId, rec);
    else this.main.delete(projectId);
    const key = (m: MainFailing | undefined) => (m ? `${m.ref}|${m.sha}|${m.checks.map((c) => c.id).join(',')}` : '');
    if (key(before) === key(rec)) return;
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
  private async resultsAt(projectId: string, projectPath: string, sha: string, hash: string, wanted: ProjectCheck[]): Promise<Record<string, BaseCheckResult>> {
    const out: Record<string, BaseCheckResult> = {};
    const waits: Array<Promise<void>> = [];
    const missing: ProjectCheck[] = [];
    for (const c of wanted) {
      const k = this.key(projectId, sha, hash, c.id);
      const known = this.known(k);
      const running = this.pending.get(k);
      if (known) out[c.id] = known;
      else if (running) waits.push(running.then((r) => void (out[c.id] = r)));
      else missing.push(c);
    }
    if (missing.length) {
      const job = this.enqueue(() => this.runAt(projectId, projectPath, sha, missing));
      for (const c of missing) {
        const k = this.key(projectId, sha, hash, c.id);
        const one = job.then(
          (m) => m.get(c.id) ?? 'unknown',
          () => 'unknown' as const,
        );
        this.pending.set(k, one);
        waits.push(
          one.then((r) => {
            this.pending.delete(k);
            // `unknown` (it could not tell: the machine, the setup, a quit) is never kept: the next request tries again.
            if (r !== 'unknown') this.keep(k, r);
            out[c.id] = r;
          }),
        );
      }
    }
    await Promise.all(waits);
    return out;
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
  private async waitForMachine(signal: AbortSignal): Promise<void> {
    const m = this.o.machine;
    if (!m) return;
    const start = this.now;
    while (!signal.aborted && this.now - start < MAX_MACHINE_WAIT_MS) {
      let cpu: number | undefined;
      try {
        cpu = m.cpuLoad();
      } catch {
        return;
      }
      if (cpu !== undefined && cpu < CPU_THRESHOLD) return;
      await this.sleep(MACHINE_POLL_MS);
    }
  }

  /** One command in the base worktree: its exit, whether it hit its timeout, and the end of its output. */
  private async runCommand(cwd: string, command: string, timeoutMs: number, signal: AbortSignal): Promise<{ exitCode: number | null; timedOut: boolean; output: string }> {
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
        env: CHECK_RUN_ENV,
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

  /** One base run: a throwaway worktree at `sha`, the setup, each check, then the worktree goes. */
  private async runAt(projectId: string, projectPath: string, sha: string, checks: ProjectCheck[]): Promise<Map<string, BaseCheckResult>> {
    const out = new Map<string, BaseCheckResult>();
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
      const setup = await this.o.setup(projectPath).catch(() => undefined);
      const hadSetup = !!setup;
      if (setup) {
        await this.waitForMachine(signal);
        const r = await this.runCommand(dir, setup, SETUP_TIMEOUT_MS, signal);
        if (r.exitCode !== 0) {
          this.o.log?.debug('base checks: the setup failed on the base', { project: projectId, exitCode: r.exitCode, timedOut: r.timedOut });
          return out;
        }
      }
      for (const c of checks) {
        await this.waitForMachine(signal);
        if (signal.aborted) break;
        const r = await this.runCommand(dir, c.command, c.timeoutSec * 1000, signal);
        if (signal.aborted) break;
        out.set(c.id, baseResult(r, { setup: hadSetup }));
      }
      this.o.log?.debug('base checks ran', { project: projectId, checks: checks.length, failing: [...out.values()].filter((r) => r === 'failing').length, unknown: [...out.values()].filter((r) => r === 'unknown').length, ms: this.now - started });
    } catch (err) {
      this.o.log?.debug('base checks could not run', { project: projectId, error: err instanceof Error ? err.message.slice(0, 200) : 'error' });
    } finally {
      await this.git.remove(projectPath, dir).catch(() => undefined);
    }
    return out;
  }
}
