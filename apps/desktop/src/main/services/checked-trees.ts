import { createHash } from 'node:crypto';
import { Git } from '@oide/git';
import type { ChecksRunCheck, ProjectCheck } from '@oide/protocol';
import { checksHash } from './checks.js';
import { SETUP_FILES } from './default-setup.js';

/**
 * Never check the same tree twice (wiki verification.md › Local landing › Batches): the passed whole-list answers of
 * gate batches and landing batches, keyed by the tree they ran on. `git merge-tree` is deterministic, so when a gate
 * batch passed and main has not moved, the landing batch that stacks the same members onto the same target gets the
 * same tree: its answer is this one, and it lands at once instead of running the checks a second time.
 *
 * - Key: the project, the tree (`git rev-parse <sha>^{tree}`), the hash of the accepted checks list, and a hash of what
 *   prepares a worktree: the project's `.oide/setup` (read from the main checkout, so not in the tree), whether it
 *   installs from the lockfile, and the lockfiles' blobs in that tree. A changed list, setup or lockfile never matches.
 * - Stored only when every check of the list ran and passed: no `flaky` (a pass on a second try), no `unknown` (a
 *   timeout, the machine, a missing tool), no stop at a first failure, no `carried` row (a fix round that reran only
 *   the failed checks). Main fixers never read it (core wires that).
 * - In memory and in oIDE's local state (`checks:passed-trees`): the last 50 answers, each kept 24 h.
 * Nothing of the checks' output is kept: only check ids, names and durations.
 */

export const CHECKED_TREES_KEY = 'checks:passed-trees';
export const CHECKED_TREES_MAX = 50;
export const CHECKED_TREES_TTL_MS = 24 * 60 * 60_000;

/** Who checked the tree. */
export type CheckedTreeSource = 'gate-batch' | 'landing-batch';

/** What makes two runs the same run. */
export interface CheckedTreeKey {
  project: string;
  /** The tree id the checks ran on. */
  tree: string;
  /** `checksHash` of the list that ran (the accepted one). */
  list: string;
  /** The setup and the lockfiles (see above). */
  setup: string;
}

/** One passed answer. */
export interface CheckedTree extends CheckedTreeKey {
  source: CheckedTreeSource;
  at: number;
  checks: Array<{ id: string; name: string; durationMs?: number }>;
}

export interface CheckedTreesOptions {
  kv: { get<T>(key: string): T | undefined; set(key: string, value: unknown): void };
  project(id: string): { path: string; trusted: boolean } | undefined;
  /** The project's `.oide/setup` command (trusted projects), if any. */
  setup(projectPath: string): Promise<string | undefined>;
  /** Whether a project without a setup installs from the lockfile. Absent: on. */
  installDependencies?(projectPath: string): Promise<boolean>;
  /** Tests: git in the project folder (stdout). Default: the git CLI. */
  git?: (cwd: string, args: string[]) => Promise<string>;
  log?: { debug(...a: unknown[]): void };
  now?: () => number;
}

const SHA = /^[0-9a-f]{40,64}$/;

const sameKey = (a: CheckedTreeKey, b: CheckedTreeKey) =>
  a.project === b.project && a.tree === b.tree && a.list === b.list && a.setup === b.setup;

function isEntry(e: unknown): e is CheckedTree {
  if (!e || typeof e !== 'object') return false;
  const x = e as Partial<CheckedTree>;
  return (
    typeof x.project === 'string' &&
    typeof x.tree === 'string' &&
    typeof x.list === 'string' &&
    typeof x.setup === 'string' &&
    (x.source === 'gate-batch' || x.source === 'landing-batch') &&
    typeof x.at === 'number' &&
    Array.isArray(x.checks) &&
    x.checks.every(
      (c) =>
        !!c &&
        typeof c === 'object' &&
        typeof (c as { id?: unknown }).id === 'string' &&
        typeof (c as { name?: unknown }).name === 'string',
    )
  );
}

export class CheckedTrees {
  private entries: CheckedTree[] | undefined;
  private readonly git: (cwd: string, args: string[]) => Promise<string>;

  constructor(private readonly o: CheckedTreesOptions) {
    this.git =
      o.git ??
      ((cwd, args) => new Git({ cwd }).out(args, { env: { GIT_OPTIONAL_LOCKS: '0' }, timeoutMs: 60_000 }));
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** The answers still kept, oldest first. */
  private all(): CheckedTree[] {
    if (!this.entries) {
      let stored: unknown;
      try {
        stored = this.o.kv.get<unknown>(CHECKED_TREES_KEY);
      } catch {}
      this.entries = Array.isArray(stored) ? stored.filter(isEntry) : [];
    }
    const since = this.now() - CHECKED_TREES_TTL_MS;
    this.entries = this.entries
      .filter((e) => e.at > since && e.at <= this.now() + 60_000)
      .slice(-CHECKED_TREES_MAX);
    return this.entries;
  }

  private save(): void {
    try {
      this.o.kv.set(CHECKED_TREES_KEY, this.all());
    } catch (err) {
      this.o.log?.debug('checked trees: not kept', err instanceof Error ? err.name : 'error');
    }
  }

  /**
   * The key of the checks list `checks` run on `treeish` (a commit or a tree id) in the project as it is now; undefined
   * when the project is unknown or untrusted, or git or the setup cannot say (then nothing is stored or reused).
   */
  async keyOf(
    projectId: string,
    treeish: string,
    checks: readonly ProjectCheck[],
  ): Promise<CheckedTreeKey | undefined> {
    const p = this.o.project(projectId);
    if (!p?.trusted || !SHA.test(treeish) || !checks.length) return undefined;
    try {
      const tree = (await this.git(p.path, ['rev-parse', '--verify', '--quiet', `${treeish}^{tree}`])).trim();
      if (!SHA.test(tree)) return undefined;
      const files = (await this.git(p.path, ['ls-tree', '--full-tree', tree, '--', ...SETUP_FILES])).trim();
      const declared = await this.o.setup(p.path);
      const install = declared ? true : ((await this.o.installDependencies?.(p.path)) ?? true);
      const setup = createHash('sha256')
        .update(JSON.stringify([declared ?? null, install, files]))
        .digest('hex');
      return { project: projectId, tree, list: checksHash(checks), setup };
    } catch (err) {
      this.o.log?.debug('checked trees: no key', err instanceof Error ? err.name : 'error');
      return undefined;
    }
  }

  /** The passed answer for this list on `treeish`, when one is kept. */
  async find(
    projectId: string,
    treeish: string,
    checks: readonly ProjectCheck[],
  ): Promise<CheckedTree | undefined> {
    if (!this.all().some((e) => e.project === projectId)) return undefined;
    const key = await this.keyOf(projectId, treeish, checks);
    return key && this.all().find((e) => sameKey(e, key));
  }

  /**
   * Keep a run's answer on `treeish`: only when `rows` are every check of `checks`, in order, each `passed` on its
   * first try. True when kept.
   */
  async record(
    projectId: string,
    treeish: string,
    checks: readonly ProjectCheck[],
    source: CheckedTreeSource,
    rows: readonly ChecksRunCheck[],
  ): Promise<boolean> {
    if (!wholePass(checks, rows)) return false;
    const key = await this.keyOf(projectId, treeish, checks);
    if (!key) return false;
    const entry: CheckedTree = {
      ...key,
      source,
      at: this.now(),
      checks: rows.map((r) => ({
        id: r.id.slice(0, 100),
        name: r.name.slice(0, 200),
        ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
      })),
    };
    this.entries = [...this.all().filter((e) => !sameKey(e, key)), entry].slice(-CHECKED_TREES_MAX);
    this.save();
    this.o.log?.debug('checked trees: kept a passed answer', {
      project: projectId,
      source,
      checks: rows.length,
    });
    return true;
  }
}

/** Every check of the list ran and passed on its first try (a check carried from an earlier fix round did not run). */
export function wholePass(checks: readonly ProjectCheck[], rows: readonly ChecksRunCheck[]): boolean {
  return (
    checks.length > 0 &&
    rows.length === checks.length &&
    rows.every((r, i) => r.id === checks[i]!.id && r.status === 'passed' && !r.firstTry && !r.rerunFiles && !r.carried && !r.related)
  );
}

/** What a log line says the answer came from. */
export function sourceText(source: CheckedTreeSource): string {
  return source === 'gate-batch' ? 'gate batch' : 'landing batch';
}
