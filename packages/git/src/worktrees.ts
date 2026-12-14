import { plainFs, plainFsPromises } from './plain-fs.js';
import { dirname, join } from 'node:path';
import { WorktreeInfo } from '@oide/protocol';
import { diffSummary } from './diff.js';
import { status } from './status.js';
import { Git, GitError, isSafeRef, runShellCommand, toGit, type Repo, type StreamResult } from './git.js';
import { fromGitPath, isInside, pathKey, samePath, worktreeRoot } from './paths.js';
import { removeTree } from './remove-tree.js';

export { removeTree, type RemoveTreeOptions } from './remove-tree.js';

// Not node:fs: in Electron it treats `*.asar` files as folders and keeps them open (plain-fs.ts).
const { existsSync } = plainFs;
const { mkdir, readdir } = plainFsPromises;

/** Branch prefix for every agent branch. */
export const BRANCH_PREFIX = 'oide/';

export interface WorktreeEntry {
  path: string;
  head?: string;
  /** Short branch name (`oide/foo`), undefined when detached. */
  branch?: string;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  /** The first entry: the main checkout. */
  main: boolean;
}

export interface OrphanWorktree extends WorktreeEntry {
  /** False for a leftover folder under our worktree root that git no longer knows about. */
  registered: boolean;
}

export type WorktreeBase = 'main' | 'current' | (string & {});

export interface CreateWorktreeOptions {
  projectPath: string;
  projectId: string;
  /** Wanted slug; made safe and unique (`-2`, `-3`, …). */
  agentSlug: string;
  /** `main` = the default branch, `current` = the main checkout's current branch, or any ref. */
  base: WorktreeBase;
  location?: 'app-data' | 'sibling';
  /**
   * Branch names used before (earlier agents' branches, deleted since): never handed out again. A
   * forge keeps a deleted branch's pull requests, and `gh pr view <branch>` finds them for a new one.
   */
  avoidBranches?: readonly string[];
}

export interface AdoptWorktreeOptions extends CreateWorktreeOptions {
  /** The recycled worktree (`recycle`) to put the new branch in. */
  path: string;
}

/**
 * Ignored files that never go from one agent to the next in a recycled worktree: what an agent CLI, or oIDE for it,
 * keeps in the folder for its agent (permission rules in `.claude/settings.local.json`, local instructions, attached
 * files). Tracked files under these paths are the project's and stay; its setup makes anything else again.
 */
export const AGENT_LOCAL_PATHS = ['.claude', '.codex', '.gemini', '.agents', '.oide', '.mcp.json', 'CLAUDE.local.md', 'AGENTS.override.md'] as const;

/** A recycled worktree that is not as `recycle` left it: a person or a program checked a branch out in it. */
export class WorktreeInUseError extends Error {}

/** `restore`: the branch is gone (merged and deleted, discarded), so there is nothing to put a worktree on. */
export class BranchGoneError extends Error {}

/**
 * `restore` with `onlyPath`: the old folder is taken. `leftover`: only a folder git knows nothing of is there and nobody
 * claims it (files a cleanup could not delete, such as a held `node_modules`); `taken`: a worktree git lists, or
 * `avoid` claims it (another agent's, the pool's), or there is no old path.
 */
export class WorktreePathTakenError extends Error {
  readonly reason: 'leftover' | 'taken';
  constructor(message: string, reason: 'leftover' | 'taken') {
    super(message);
    this.reason = reason;
  }
}

export interface RestoreWorktreeOptions {
  projectPath: string;
  projectId: string;
  /** The kept agent branch (`oide/<slug>`) to check out again. */
  branch: string;
  location?: 'app-data' | 'sibling';
  /** Where it was before (the agent's old worktree): used again when nothing is there and `avoid` does not claim it. */
  path?: string;
  /** Paths that are someone else's even when no folder is there now (another agent's recorded worktree, the pool's). */
  avoid?: (path: string) => boolean;
  /**
   * Only `path`, never a fresh name: `WorktreePathTakenError` when it is taken. Unarchive asks this, because an agent
   * CLI keeps its sessions per folder (Claude Code: per working directory), so `--resume` finds one only there.
   */
  onlyPath?: boolean;
}

export interface RestoredWorktree {
  path: string;
  branch: string;
}

export interface CreatedWorktree {
  path: string;
  /** `oide/<slug>` */
  branch: string;
  slug: string;
  /** Ref the branch was created from, as used for later diffs (`main`, `origin/main`, a sha). */
  baseRef: string;
  baseSha: string;
}

export interface WorktreeManagerOptions {
  /** Electron `userData` (`<app-data>`). Worktrees go to `<app-data>/worktrees/<project-id>/<slug>`. */
  appDataDir: string;
  gitBinary?: string;
  timeoutMs?: number;
  /** Default location when `create` does not say. */
  location?: 'app-data' | 'sibling';
  /**
   * Injected for tests: the waits between delete retries of a held folder (`removeTree`). Long
   * paths and junctions no longer cost any (git's errors used to be backed off for ~9 s).
   */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Deletes a worktree folder (default: `removeTree` in this process, with `retries` / `delayMs` and
   * `sleep`). The app passes one that runs `removeTree` in a helper process, after moving the folder
   * into a trash folder when it can (apps/desktop `TreeDeleter`), so the delete never blocks the main
   * process's file reads. It must reject with the delete error (its errno `code` kept: `isLockError`).
   */
  deleteTree?: (path: string, opts: { retries: number; delayMs: number }) => Promise<void>;
}

/** Parse `git worktree list --porcelain -z`. */
export function parseWorktreeList(text: string): WorktreeEntry[] {
  const out: WorktreeEntry[] = [];
  let cur: WorktreeEntry | undefined;
  for (const line of text.split('\0')) {
    if (line === '') {
      if (cur) out.push(cur);
      cur = undefined;
      continue;
    }
    const sp = line.indexOf(' ');
    const key = sp < 0 ? line : line.slice(0, sp);
    const value = sp < 0 ? '' : line.slice(sp + 1);
    if (key === 'worktree') {
      if (cur) out.push(cur);
      cur = { path: fromGitPath(value), detached: false, bare: false, locked: false, prunable: false, main: out.length === 0 };
    } else if (!cur) continue;
    else if (key === 'HEAD') cur.head = value;
    else if (key === 'branch') cur.branch = value.replace(/^refs\/heads\//, '');
    else if (key === 'detached') cur.detached = true;
    else if (key === 'bare') cur.bare = true;
    else if (key === 'locked') cur.locked = true;
    else if (key === 'prunable') cur.prunable = true;
  }
  if (cur) out.push(cur);
  return out;
}

/** Lower-case, ASCII, dash-separated, ≤ 48 chars. Never empty. */
export function slugify(input: string): string {
  const s = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return s || 'agent';
}

/**
 * A delete error that means "a program holds a file or folder open" (as opposed to a refusal, a
 * permissions problem or git giving up on long paths / junctions): `EBUSY`, or the Windows
 * sharing-violation text. Only these are worth waiting for.
 */
export function isLockError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown; stderr?: unknown } | null;
  if (e?.code === 'EBUSY') return true;
  return /\bEBUSY\b|resource busy|being used by another process|sharing violation/i.test(`${String(e?.message ?? err)} ${String(e?.stderr ?? '')}`);
}

export class WorktreeManager {
  private readonly appDataDir: string;
  private readonly gitBinary: string | undefined;
  private readonly timeoutMs: number | undefined;
  private readonly defaultLocation: 'app-data' | 'sibling';
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly deleteTree: ((path: string, opts: { retries: number; delayMs: number }) => Promise<void>) | undefined;
  /**
   * One `create` at a time per project: picking a free slug and `git worktree add` are not atomic, so
   * parallel attempts whose titles slug the same (long titles cut the `#1` / `#2` suffix) raced and
   * the loser failed with "cannot lock ref … reference already exists".
   */
  private readonly createLocks = new Map<string, Promise<unknown>>();

  constructor(opts: WorktreeManagerOptions) {
    this.appDataDir = opts.appDataDir;
    this.gitBinary = opts.gitBinary;
    this.timeoutMs = opts.timeoutMs;
    this.defaultLocation = opts.location ?? 'app-data';
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.deleteTree = opts.deleteTree;
  }

  git(cwd: string): Git {
    return new Git({ cwd, gitBinary: this.gitBinary, timeoutMs: this.timeoutMs });
  }

  /** Folder that holds this project's worktrees. */
  root(projectId: string, projectPath: string, location: 'app-data' | 'sibling' = this.defaultLocation): string {
    return worktreeRoot({ appDataDir: this.appDataDir, projectId, projectPath, location });
  }

  /** The default branch: `origin/HEAD`, else local `main`, else `master`, else `init.defaultBranch`, else current. */
  async defaultBranch(projectPath: string): Promise<string> {
    return defaultBranch(this.git(projectPath));
  }

  create(opts: CreateWorktreeOptions): Promise<CreatedWorktree> {
    return this.lockedCreate(opts.projectPath, () => this.createUnlocked(opts));
  }

  /**
   * A worktree for no agent yet (warm worktrees, pre-warming): detached on the default branch, in the project's
   * worktree folder, as `recycle` leaves one. `onPath` is told the folder before anything is made there, so a quit in
   * the middle of it leaves a folder the caller knows.
   */
  prepare(opts: Pick<CreateWorktreeOptions, 'projectPath' | 'projectId' | 'location'>, onPath?: (path: string) => void): Promise<string> {
    return this.lockedCreate(opts.projectPath, async () => {
      const git = this.git(opts.projectPath);
      const base = await this.resolveBase(git, 'main');
      const sha = isSafeRef(base) ? await git.revParse(base) : undefined;
      if (!sha) throw new Error(`Unknown base ref: ${base}`);
      const root = this.root(opts.projectId, opts.projectPath, opts.location);
      const registered = (await this.list(opts.projectPath)).map((w) => pathKey(w.path));
      let path = join(root, 'ready');
      for (let n = 2; existsSync(path) || registered.includes(pathKey(path)); n++) {
        if (n > 999) throw new Error('Could not find a free worktree name.');
        path = join(root, `ready-${n}`);
      }
      onPath?.(path);
      await mkdir(dirname(path), { recursive: true });
      await git.run(['worktree', 'add', '--detach', '--', path, sha], { timeoutMs: 10 * 60_000 });
      return path;
    });
  }

  /**
   * Put a worktree no agent is in (`prepare`, `recycle`) on the default branch's tip again; ignored files stay. Throws
   * as `recycle` does, and `WorktreeInUseError` when a branch is checked out there (it is someone's, and stays).
   */
  async refresh(projectPath: string, worktreePath: string): Promise<void> {
    const entry = (await this.list(projectPath)).find((w) => samePath(w.path, worktreePath));
    if (entry && !entry.main && !entry.detached) throw new WorktreeInUseError('The worktree has a branch checked out.');
    await this.recycle(projectPath, worktreePath);
  }

  /** The commit a new agent's worktree starts from by default: the default branch's tip. */
  async baseCommit(projectPath: string): Promise<string | undefined> {
    const git = this.git(projectPath);
    const base = await this.resolveBase(git, 'main');
    return isSafeRef(base) ? git.revParse(base) : undefined;
  }

  private async lockedCreate<T>(projectPath: string, fn: () => Promise<T>): Promise<T> {
    const key = pathKey(projectPath);
    const prev = this.createLocks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.createLocks.set(key, run);
    try {
      return await run;
    } finally {
      if (this.createLocks.get(key) === run) this.createLocks.delete(key);
    }
  }

  private async createUnlocked(opts: CreateWorktreeOptions): Promise<CreatedWorktree> {
    const { git, root, slug, branch, baseRef, baseSha } = await this.nextBranch(opts);
    const path = join(root, slug);
    await mkdir(dirname(path), { recursive: true });
    await git.run(['worktree', 'add', '-b', branch, '--', path, baseRef], { timeoutMs: 10 * 60_000 });
    return { path, branch, slug, baseRef, baseSha };
  }

  /** The base to start from, and a free `oide/<slug>` for it (the folder of that name is free too). */
  private async nextBranch(opts: CreateWorktreeOptions): Promise<{ git: Git; root: string; slug: string; branch: string; baseRef: string; baseSha: string }> {
    const git = this.git(opts.projectPath);
    if (!(await git.revParse('HEAD'))) throw new Error('The project has no commits yet. Make a first commit before starting an agent in a worktree.');
    const baseRef = await this.resolveBase(git, opts.base);
    const baseSha = await git.revParse(baseRef);
    if (!baseSha) throw new Error(`Unknown base ref: ${baseRef}`);

    const root = this.root(opts.projectId, opts.projectPath, opts.location);
    const registered = (await this.list(opts.projectPath)).map((w) => pathKey(w.path));
    const used = new Set(opts.avoidBranches ?? []);
    const base = slugify(opts.agentSlug);
    let slug = base;
    for (let n = 2; ; n++) {
      const path = join(root, slug);
      const taken = used.has(BRANCH_PREFIX + slug) || (await git.branchExists(BRANCH_PREFIX + slug)) || existsSync(path) || registered.includes(pathKey(path));
      if (!taken) break;
      slug = `${base}-${n}`;
      if (n > 999) throw new Error('Could not find a free worktree name.');
    }
    if (!isSafeRef(baseRef)) throw new Error(`Invalid base ref: ${baseRef}`);
    return { git, root, slug, branch: BRANCH_PREFIX + slug, baseRef, baseSha };
  }

  /**
   * Empty a finished agent's worktree for the next one instead of deleting it: `git checkout --detach --force` on the
   * default branch, `git clean -ffd` (ignored files such as `node_modules` and `.venv` stay), the agent's own ignored
   * files (`AGENT_LOCAL_PATHS`) deleted, then its branch (`branch`: its name when the worktree is already detached).
   *
   * Throws when the worktree cannot be handed on: not one of this repository's, the main checkout, locked, in the
   * middle of a rebase or bisect, with files git was told not to look at (`skip-worktree`, `assume-unchanged`: a
   * change in one would go to the next agent unseen), or still changed after all this (a submodule the agent moved:
   * neither `checkout` nor `clean` puts one back). The branch goes as soon as nothing has it checked out, also when
   * a later step fails, so the caller can fall back to `remove`.
   */
  async recycle(projectPath: string, worktreePath: string, opts: { branch?: string } = {}): Promise<void> {
    const git = this.git(projectPath);
    const entry = (await this.list(projectPath)).find((w) => samePath(w.path, worktreePath));
    if (!entry || entry.main || entry.bare || !existsSync(entry.path)) throw new Error('Not a worktree that can be recycled.');
    if (entry.locked) throw new Error('The worktree is locked.');
    const wt = this.git(entry.path);
    if (await this.midOperation(wt)) throw new Error('The worktree is in the middle of a rebase or bisect.');
    const hidden = await wt.out(['ls-files', '-v', '-z']);
    if (hidden.split('\0').some((l) => /^[a-zS]/.test(l))) throw new Error('The worktree has files git does not look at.');
    const base = await this.resolveBase(git, 'main');
    if (!isSafeRef(base)) throw new Error(`Invalid base ref: ${base}`);
    await wt.run(['checkout', '--quiet', '--detach', '--force', base], { timeoutMs: 10 * 60_000 });
    try {
      await wt.run(['clean', '-ffdq'], { timeoutMs: 10 * 60_000 });
      await this.dropAgentLocal(wt, entry.path);
      await this.assertEmptied(wt);
    } finally {
      const branch = entry.branch ?? (opts.branch?.startsWith(BRANCH_PREFIX) ? opts.branch : undefined);
      if (branch) await git.run(['branch', '-D', branch], { okExitCodes: [0, 1] });
    }
  }

  /**
   * Put a new agent's branch in a recycled worktree: the same base and unique-slug rules as `create`, and no tracked
   * change or untracked file of whoever was there before (also files the base's `.gitignore` does not ignore). Throws
   * when git refuses; `WorktreeInUseError` when a branch is checked out there, which is not how `recycle` left it.
   */
  adopt(opts: AdoptWorktreeOptions): Promise<CreatedWorktree> {
    return this.lockedCreate(opts.projectPath, async () => {
      const entry = (await this.list(opts.projectPath)).find((w) => samePath(w.path, opts.path));
      if (!entry || entry.main || entry.locked || !existsSync(entry.path)) throw new Error('The recycled worktree is no longer there.');
      if (!entry.detached) throw new WorktreeInUseError('The recycled worktree has a branch checked out.');
      const { slug, branch, baseRef, baseSha } = await this.nextBranch(opts);
      const wt = this.git(entry.path);
      await wt.run(['checkout', '--quiet', '--detach', '--force', baseSha], { timeoutMs: 10 * 60_000 });
      await wt.run(['clean', '-ffdq'], { timeoutMs: 10 * 60_000 });
      await this.assertEmptied(wt);
      // Last, so a failure before it leaves no branch behind.
      await wt.run(['switch', '--quiet', '-c', branch, baseRef], { timeoutMs: 10 * 60_000 });
      return { path: entry.path, branch, slug, baseRef, baseSha };
    });
  }

  /**
   * A worktree again for an archived agent whose folder was deleted while its branch was kept (Unarchive): `git
   * worktree add <path> <branch>`, at the branch's tip. The old `path` when nothing is there, else the project's
   * worktree folder with the branch's slug and the same unique-name rules as `create` (`-2`, `-3`, …); never a folder
   * that exists, one git still lists, or one `avoid` claims (with `onlyPath`, `WorktreePathTakenError` instead of a fresh
   * name). Throws `BranchGoneError` when the branch no longer exists,
   * and an Error when it is not an agent branch or is checked out in another worktree (git refuses that too).
   */
  restore(opts: RestoreWorktreeOptions): Promise<RestoredWorktree> {
    return this.lockedCreate(opts.projectPath, async () => {
      const { branch } = opts;
      if (!branch.startsWith(BRANCH_PREFIX) || !isSafeRef(branch)) throw new Error(`Not an agent branch: ${branch}`);
      const git = this.git(opts.projectPath);
      if (!(await git.branchExists(branch))) throw new BranchGoneError(`The branch ${branch} no longer exists.`);
      // A folder deleted without git knowing still holds the branch in git's list: let go of such entries first.
      let entries = await this.list(opts.projectPath);
      if (entries.some((w) => w.branch === branch && w.prunable)) {
        await git.run(['worktree', 'prune']);
        entries = await this.list(opts.projectPath);
      }
      const holder = entries.find((w) => w.branch === branch);
      if (holder) throw new Error(`The branch ${branch} is checked out in ${holder.path}.`);
      const registered = entries.map((w) => pathKey(w.path));
      const free = (p: string) => !existsSync(p) && !registered.includes(pathKey(p)) && !opts.avoid?.(p) && !samePath(p, opts.projectPath);
      let path = opts.path && free(opts.path) ? opts.path : undefined;
      if (!path && opts.onlyPath) {
        const old = opts.path;
        const leftover = !!old && existsSync(old) && !registered.includes(pathKey(old)) && !opts.avoid?.(old) && !samePath(old, opts.projectPath);
        throw new WorktreePathTakenError(old ? `${old} is ${leftover ? 'not empty' : 'taken'}.` : 'No earlier worktree path to use.', leftover ? 'leftover' : 'taken');
      }
      if (!path) {
        const root = this.root(opts.projectId, opts.projectPath, opts.location);
        const base = slugify(branch.slice(BRANCH_PREFIX.length));
        path = join(root, base);
        for (let n = 2; !free(path); n++) {
          if (n > 999) throw new Error('Could not find a free worktree name.');
          path = join(root, `${base}-${n}`);
        }
      }
      await mkdir(dirname(path), { recursive: true });
      await git.run(['worktree', 'add', '--', path, branch], { timeoutMs: 10 * 60_000 });
      return { path, branch };
    });
  }

  /** Throws when `git status` still shows something, submodules included: it would be the next agent's change. */
  private async assertEmptied(wt: Git): Promise<void> {
    const st = await wt.out(['status', '--porcelain', '-z', '--ignore-submodules=none'], { env: { GIT_OPTIONAL_LOCKS: '0' } });
    if (st.length) throw new Error('The worktree still has changes after it was emptied (a submodule?).');
  }

  /** A rebase, `git am` or bisect has started in this worktree (a merge or cherry-pick ends with `checkout --force`). */
  private async midOperation(wt: Git): Promise<boolean> {
    const out = await wt.out(['rev-parse', '--path-format=absolute', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply', '--git-path', 'BISECT_LOG']);
    return out
      .split(/\r?\n/)
      .filter(Boolean)
      .some((p) => existsSync(fromGitPath(p)));
  }

  /** Delete the ignored files under `AGENT_LOCAL_PATHS` (never a tracked one, never following a junction). */
  private async dropAgentLocal(wt: Git, root: string): Promise<void> {
    const out = await wt.out(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', '--', ...AGENT_LOCAL_PATHS]);
    for (const rel of out.split('\0').filter(Boolean)) {
      const p = join(root, rel);
      if (samePath(p, root) || !isInside(root, p)) continue;
      await this.deleteFolder(p, { retries: 3, delayMs: 200 });
    }
  }

  private deleteFolder(path: string, opts: { retries: number; delayMs: number }): Promise<void> {
    return this.deleteTree ? this.deleteTree(path, opts) : removeTree(path, { ...opts, sleep: this.sleep });
  }

  private async resolveBase(git: Git, base: WorktreeBase): Promise<string> {
    if (base === 'main') {
      const name = await defaultBranch(git);
      if (await git.branchExists(name)) return name;
      if (await git.revParse(`origin/${name}`)) return `origin/${name}`;
      return name;
    }
    if (base === 'current') {
      return (await git.currentBranch()) ?? (await git.revParse('HEAD'))!;
    }
    return base;
  }

  async list(projectPath: string): Promise<WorktreeEntry[]> {
    const out = await this.git(projectPath).out(['worktree', 'list', '--porcelain', '-z']);
    return parseWorktreeList(out);
  }

  /**
   * Remove a worktree: git's own safety checks, then oIDE deletes the folder, then
   * `git worktree prune`.
   *
   * The folder is not deleted with `git worktree remove`: on Windows git (2.51) follows directory
   * junctions, so a pnpm-style `node_modules` junction to a folder outside the worktree had that
   * folder's files deleted; and it fails on paths over 260 characters ("Filename too long") or
   * leaves "Directory not empty" behind. `removeTree` (`fs.rm`) removes junctions without following
   * them, handles long paths, and retries `EBUSY`/`EPERM`/`ENOTEMPTY` (`retries` × linear `delayMs`,
   * through the injected `sleep`). An injected `deleteTree` replaces `removeTree` (the app's runs it
   * in a helper process); git's prune and the branch delete follow once it resolves.
   *
   * Without `force`, the checks `git worktree remove` makes before it deletes anything still apply:
   * a locked worktree, or one with modified or untracked files (`git status --porcelain
   * --ignore-submodules=none`; ignored files such as `node_modules` do not count), is refused and
   * left untouched. Errors are thrown as they are; `isLockError` tells a held file from the rest.
   */
  async remove(projectPath: string, worktreePath: string, opts: { force?: boolean; deleteBranch?: boolean; retries?: number; delayMs?: number } = {}): Promise<void> {
    const git = this.git(projectPath);
    const entries = await this.list(projectPath);
    const entry = entries.find((w) => samePath(w.path, worktreePath));
    if (entry?.main) throw new Error('Refusing to remove the main checkout.');
    const retries = opts.retries ?? 5;
    const delay = opts.delayMs ?? 300;
    const del = (p: string) => this.deleteFolder(p, { retries, delayMs: delay });
    if (entry) {
      if (existsSync(entry.path)) {
        if (!opts.force) await this.assertRemovable(entry);
        else if (entry.locked) await git.run(['worktree', 'unlock', '--', entry.path], { okExitCodes: [0, 128] });
        await del(entry.path);
      } else if (entry.locked && opts.force) {
        await git.run(['worktree', 'unlock', '--', entry.path], { okExitCodes: [0, 128] });
      }
    } else if (existsSync(worktreePath) && opts.force) {
      await del(worktreePath);
    }
    await git.run(['worktree', 'prune']);
    if (opts.deleteBranch && entry?.branch) {
      await git.run(['branch', '-D', entry.branch], { okExitCodes: [0, 1] });
    }
  }

  /** What `git worktree remove` (without `--force`) checks before it deletes anything. Throws a `GitError`. */
  private async assertRemovable(entry: WorktreeEntry): Promise<void> {
    const args = ['worktree', 'remove', entry.path];
    if (entry.locked) {
      throw new GitError(`git worktree failed: cannot remove a locked working tree; unlock it first or remove it with force`, args, 128, `fatal: cannot remove a locked working tree`, '');
    }
    const st = await this.git(entry.path).out(['status', '--porcelain', '-z', '--ignore-submodules=none'], { env: { GIT_OPTIONAL_LOCKS: '0' } });
    if (st.length) {
      const msg = `'${entry.path}' contains modified or untracked files, use --force to delete it`;
      throw new GitError(`git worktree failed: ${msg}`, args, 128, `fatal: ${msg}`, '');
    }
  }

  /** `git worktree prune`; returns git's verbose lines. */
  async prune(projectPath: string): Promise<string[]> {
    const r = await this.git(projectPath).run(['worktree', 'prune', '-v']);
    return (r.stderr + r.stdout).split(/\r?\n/).filter(Boolean);
  }

  /**
   * Worktrees under oIDE's folders for this project (app-data and sibling roots) that no known agent
   * owns, plus leftover folders there that git no longer lists.
   */
  async orphans(projectPath: string, projectId: string, knownPaths: string[]): Promise<OrphanWorktree[]> {
    const known = new Set(knownPaths.map(pathKey));
    const roots = [this.root(projectId, projectPath, 'app-data'), this.root(projectId, projectPath, 'sibling')];
    const entries = await this.list(projectPath);
    const out: OrphanWorktree[] = [];
    for (const w of entries) {
      if (w.main || known.has(pathKey(w.path))) continue;
      if (roots.some((r) => isInside(r, w.path))) out.push({ ...w, registered: true });
    }
    const registered = new Set(entries.map((w) => pathKey(w.path)));
    for (const root of roots) {
      let names: string[];
      try {
        names = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch {
        continue;
      }
      for (const name of names) {
        const p = join(root, name);
        if (registered.has(pathKey(p)) || known.has(pathKey(p))) continue;
        out.push({ path: p, detached: false, bare: false, locked: false, prunable: true, main: false, registered: false });
      }
    }
    return out;
  }

  /** Run the project's setup command in a worktree, streaming output. The caller checks workspace trust. */
  runSetup(worktreePath: string, command: string, opts: { onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void; signal?: AbortSignal; timeoutMs?: number; env?: Record<string, string | undefined> } = {}): Promise<StreamResult> {
    return runShellCommand(worktreePath, command, opts);
  }

  aheadBehind(cwd: string, branch: string, base: string): Promise<{ ahead: number; behind: number }> {
    return aheadBehind(this.git(cwd), branch, base);
  }

  /** Everything Source control shows for one agent worktree. */
  async info(opts: { projectId: string; path: string; branch: string; baseRef: string; agentId?: string }): Promise<WorktreeInfo> {
    const git = this.git(opts.path);
    if (!existsSync(opts.path)) {
      return WorktreeInfo.parse({ ...opts, orphaned: true });
    }
    const [ab, summary, push] = await Promise.all([
      aheadBehind(git, 'HEAD', opts.baseRef).catch(() => ({ ahead: 0, behind: 0 })),
      diffSummary(git, opts.baseRef).catch(() => undefined),
      pushState(git, opts.branch).catch(() => ({ uncommitted: 0 })),
    ]);
    return WorktreeInfo.parse({ ...opts, ahead: ab.ahead, behind: ab.behind, diff: summary?.stat, changedFiles: summary?.files ?? [], ...push });
  }
}

/**
 * What "Push to PR" would send: commits on HEAD that the branch's own remote branch (the PR head)
 * lacks, and files with uncommitted changes. The remote branch is the upstream when it carries the
 * branch's name, else `origin/<branch>`: a worktree made from `origin/main` may track `origin/main`,
 * which is not where its PR lives. `unpushed` is absent when the branch was never pushed.
 */
export async function pushState(repo: Repo, branch: string): Promise<{ unpushed?: number; uncommitted: number }> {
  const git = toGit(repo);
  const st = await status(git);
  const uncommitted = st.entries.filter((e) => e.kind !== 'ignored').length;
  const name = branch.replace(/^refs\/heads\//, '');
  if (st.upstream && st.upstream.endsWith(`/${name}`)) return { unpushed: st.ahead, uncommitted };
  if (!isSafeRef(name)) return { uncommitted };
  const remote = `refs/remotes/origin/${name}`;
  if (!(await git.test(['rev-parse', '--verify', '--quiet', remote]))) return { uncommitted };
  const out = await git.out(['rev-list', '--count', `${remote}..HEAD`, '--']);
  return { unpushed: Number(out.trim()) || 0, uncommitted };
}

/** `git rev-list --left-right --count <base>...<branch>`: commits only on branch (ahead) and only on base (behind). */
export async function aheadBehind(repo: Repo, branch: string, base: string): Promise<{ ahead: number; behind: number }> {
  const out = await toGit(repo).out(['rev-list', '--left-right', '--count', `${base}...${branch}`, '--']);
  const [behind, ahead] = out.trim().split(/\s+/).map(Number);
  return { ahead: ahead ?? 0, behind: behind ?? 0 };
}

export async function defaultBranch(repo: Repo): Promise<string> {
  const git = toGit(repo);
  const r = await git.run(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { okExitCodes: [0, 1, 128] });
  const remoteHead = r.exitCode === 0 ? r.stdout.trim() : '';
  if (remoteHead.startsWith('origin/')) return remoteHead.slice('origin/'.length);
  for (const name of ['main', 'master']) if (await git.branchExists(name)) return name;
  const cfg = await git.run(['config', '--get', 'init.defaultBranch'], { okExitCodes: [0, 1] });
  const configured = cfg.stdout.trim();
  if (configured && (await git.branchExists(configured))) return configured;
  return (await git.currentBranch()) ?? 'main';
}
