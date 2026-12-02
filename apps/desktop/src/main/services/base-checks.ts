import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Git, isSafeRef, removeTree, runShellCommand } from '@oide/git';
import type { ProjectCheck } from '@oide/protocol';
import { CHECK_RUN_ENV } from './checks.js';

/**
 * Not caused by this branch (wiki verification.md › Base comparison): when a gate check fails on an
 * agent's branch, oIDE runs the same check once on the branch's **base**, the merge-base with the branch
 * it lands on, so the gate can tell the branch's failures from main's.
 *
 * - The base runs in a throwaway detached worktree (`<userData>/base-checks/<project>/<sha>`), with the
 *   project's `.oide/setup` first, then removed. Trusted projects only, and only the accepted list from
 *   the main checkout (the same rules as ChecksService).
 * - At most one base run at a time in the app; every other request waits its turn.
 * - Results are kept per base commit, check list and check: eight agents on the same main cost one base
 *   run. A request for a check another request is already running waits for that run, never a second.
 * - A check passes on the base when it exits 0. Anything else (a failure, a timeout) fails there.
 *   `unknown`: it could not run (the worktree or the setup failed, oIDE quit): the gate then treats the
 *   failure as the branch's, as before.
 *
 * Main's state per project, for Autopilot's hold: the latest base commit found failing a declared check,
 * until those checks pass on a newer commit of the same branch (`refresh`, after each fetch round and
 * when the project folder changes). Only ids, commits and check names; output is not kept.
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
  /** The branch the base belongs to (`main`, `origin/main`). */
  ref: string;
  sha: string;
  /** Ids and names of the declared checks that fail there. */
  checks: Array<{ id: string; name: string }>;
}

export interface BaseChecksGit {
  /** `git merge-base HEAD <ref>` in the agent's worktree. */
  mergeBase(worktree: string, ref: string): Promise<string | undefined>;
  /** The commit `ref` names in the project. */
  resolve(projectPath: string, ref: string): Promise<string | undefined>;
  /** Whether `ancestor` is an ancestor of (or equal to) `of`. */
  isAncestor(projectPath: string, ancestor: string, of: string): Promise<boolean>;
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
  git?: BaseChecksGit;
  run?: typeof runShellCommand;
  /** Main's state for a project changed (it fails a check now, or no longer). */
  onMainChanged?(projectId: string): void;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** Results kept at most (oldest go first). */
  maxEntries?: number;
}

const SETUP_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_MAX_ENTRIES = 500;
const SHA = /^[0-9a-f]{7,64}$/i;

function safeSegment(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'x';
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
  async isAncestor(projectPath, ancestor, of) {
    if (!SHA.test(ancestor) || !SHA.test(of)) return false;
    return new Git({ cwd: projectPath }).test(['merge-base', '--is-ancestor', '--end-of-options', ancestor, of], { env: { GIT_OPTIONAL_LOCKS: '0' } }).catch(() => false);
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
  private readonly results = new Map<string, BaseCheckResult>();
  private readonly pending = new Map<string, Promise<BaseCheckResult>>();
  private readonly main = new Map<string, MainFailing>();
  /** The one base run at a time. */
  private chain: Promise<unknown> = Promise.resolve();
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

  get root(): string {
    return join(this.o.userDataDir, 'base-checks');
  }

  /**
   * Run `checkIds` on the merge-base of the agent's worktree with `baseRef` (each at most once per base
   * commit and check list). Undefined when there is nothing to compare with: an untrusted project, a list
   * that is not accepted, no merge-base.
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
    await this.noteMain(req.projectId, p.path, req.baseRef, sha, wanted, results);
    return { sha, results };
  }

  /** What main fails in this project, as far as the gate knows. */
  mainFailing(projectId: string): MainFailing | undefined {
    return this.main.get(projectId);
  }

  /**
   * Main may have moved (a fetch round, a commit in the project folder): when the project's failing record
   * is for an older commit, run the failing checks on the branch's tip now (once per tip, like any base
   * run). They pass there: main no longer fails them.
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
      if (!tip || tip === rec.sha) continue;
      const list = await this.o.checks(id).catch(() => undefined);
      if (!list?.accepted) continue;
      const wanted = list.checks.filter((c) => rec.checks.some((f) => f.id === c.id));
      if (!wanted.length) {
        // The list no longer declares those checks.
        this.setMain(id, undefined);
        continue;
      }
      const results = await this.resultsAt(id, p.path, tip, list.hash, wanted);
      await this.noteMain(id, p.path, rec.ref, tip, wanted, results);
    }
  }

  /** Quit: stop the running base run (its results are not kept). */
  async dispose(): Promise<void> {
    this.ctrl.abort();
    await Promise.race([this.chain.catch(() => undefined), new Promise((r) => setTimeout(r, 15_000).unref?.())]);
  }

  // ------------------------------------------------------------------ internals

  private key(projectId: string, sha: string, hash: string, checkId: string): string {
    return `${projectId}|${sha}|${hash}|${checkId}`;
  }

  /** Each check's result on `sha`: kept, being run by another request, or run now (one job for the rest). */
  private async resultsAt(projectId: string, projectPath: string, sha: string, hash: string, wanted: ProjectCheck[]): Promise<Record<string, BaseCheckResult>> {
    const out: Record<string, BaseCheckResult> = {};
    const waits: Array<Promise<void>> = [];
    const missing: ProjectCheck[] = [];
    for (const c of wanted) {
      const k = this.key(projectId, sha, hash, c.id);
      const known = this.results.get(k);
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
            // A run cut short by quitting proves nothing; every other answer is kept.
            if (!(r === 'unknown' && this.ctrl.signal.aborted)) this.keep(k, r);
            out[c.id] = r;
          }),
        );
      }
    }
    await Promise.all(waits);
    return out;
  }

  private keep(k: string, r: BaseCheckResult): void {
    this.results.delete(k);
    this.results.set(k, r);
    while (this.results.size > this.maxEntries) this.results.delete(this.results.keys().next().value!);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.catch(() => undefined).then(fn);
    this.chain = run.catch(() => undefined);
    return run;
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
    const started = Date.now();
    try {
      if (existsSync(dir)) await this.git.remove(projectPath, dir);
      await mkdir(join(this.root, safeSegment(projectId)), { recursive: true });
      await this.git.add(projectPath, dir, sha);
      const setup = await this.o.setup(projectPath).catch(() => undefined);
      if (setup) {
        const r = await this.run(dir, setup, { signal, timeoutMs: SETUP_TIMEOUT_MS, env: CHECK_RUN_ENV });
        if (r.exitCode !== 0) {
          this.o.log?.debug('base checks: the setup failed on the base', { project: projectId, exitCode: r.exitCode });
          return out;
        }
      }
      for (const c of checks) {
        if (signal.aborted) break;
        const r = await this.run(dir, c.command, { signal, timeoutMs: c.timeoutSec * 1000, env: CHECK_RUN_ENV }).catch(() => ({ exitCode: null, signal: null }));
        if (signal.aborted) break;
        out.set(c.id, r.exitCode === 0 ? 'passing' : 'failing');
      }
      this.o.log?.debug('base checks ran', { project: projectId, checks: checks.length, failing: [...out.values()].filter((r) => r === 'failing').length, ms: Date.now() - started });
    } catch (err) {
      this.o.log?.debug('base checks could not run', { project: projectId, error: err instanceof Error ? err.message.slice(0, 200) : 'error' });
    } finally {
      await this.git.remove(projectPath, dir).catch(() => undefined);
    }
    return out;
  }

  /**
   * Keep main's state: failing checks on `sha` set it unless the record is for a newer commit; the
   * record's checks passing on a commit that descends from its own clear it.
   */
  private async noteMain(projectId: string, projectPath: string, ref: string, sha: string, checks: ProjectCheck[], results: Record<string, BaseCheckResult>): Promise<void> {
    const failing = checks.filter((c) => results[c.id] === 'failing').map((c) => ({ id: c.id, name: c.name }));
    const cur = this.main.get(projectId);
    if (failing.length) {
      if (cur && cur.sha !== sha && (await this.git.isAncestor(projectPath, sha, cur.sha))) return;
      if (cur?.sha === sha) {
        const merged = [...cur.checks, ...failing.filter((f) => !cur.checks.some((c) => c.id === f.id))].slice(0, 20);
        this.setMain(projectId, { ref, sha, checks: merged });
      } else this.setMain(projectId, { ref, sha, checks: failing.slice(0, 20) });
      return;
    }
    if (!cur) return;
    const passed = cur.checks.filter((c) => results[c.id] === 'passing');
    if (!passed.length) return;
    if (cur.sha !== sha && !(await this.git.isAncestor(projectPath, cur.sha, sha))) return;
    const left = cur.checks.filter((c) => !passed.some((p) => p.id === c.id));
    this.setMain(projectId, left.length ? { ...cur, checks: left } : undefined);
  }

  private setMain(projectId: string, rec: MainFailing | undefined): void {
    const before = this.main.get(projectId);
    if (rec) this.main.set(projectId, rec);
    else this.main.delete(projectId);
    if (JSON.stringify(before) === JSON.stringify(rec)) return;
    try {
      this.o.onMainChanged?.(projectId);
    } catch {}
  }
}
