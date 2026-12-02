import { join } from 'node:path';
import { plainFsPromises } from './plain-fs.js';
import { isSafeRef, toGit, type Repo } from './git.js';
import { BRANCH_PREFIX } from './worktrees.js';

// Not node:fs: in Electron it treats `*.asar` files as folders and keeps them open (plain-fs.ts).
const { readdir, lstat } = plainFsPromises;

/** One local `oide/*` branch. */
export interface AgentBranch {
  /** Short name, `oide/<slug>`. */
  branch: string;
  sha: string;
  /** Committer date of the tip, ms since the epoch. */
  committedAt: number;
}

/** A commit a branch has that the base lacks. */
export interface BranchCommit {
  sha: string;
  subject: string;
}

const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0' };

/** Every local `oide/*` branch (`git for-each-ref refs/heads/oide/`), sorted by name. */
export async function listAgentBranches(repo: Repo): Promise<AgentBranch[]> {
  const out = await toGit(repo).out(['for-each-ref', '--format=%(refname:short)%00%(objectname)%00%(committerdate:unix)', `refs/heads/${BRANCH_PREFIX}`], { env: GIT_ENV });
  const branches: AgentBranch[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [branch, sha, at] = line.split('\0');
    if (!branch || !sha || !branch.startsWith(BRANCH_PREFIX)) continue;
    branches.push({ branch, sha, committedAt: (Number(at) || 0) * 1000 });
  }
  return branches.sort((a, b) => a.branch.localeCompare(b.branch));
}

/**
 * The bases a branch counts as merged into: the local default branch and `origin/<default>`, each
 * when it exists. A branch whose tip is reachable from any of them has nothing to lose.
 */
export async function mergeBases(repo: Repo, defaultBranch: string): Promise<string[]> {
  const git = toGit(repo);
  if (!isSafeRef(defaultBranch)) return [];
  const out: string[] = [];
  for (const ref of [`refs/heads/${defaultBranch}`, `refs/remotes/origin/${defaultBranch}`]) {
    if (await git.test(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { env: GIT_ENV })) out.push(ref);
  }
  return out;
}

/** The `oide/*` branches whose tips are reachable from any of `bases` (`for-each-ref --merged`). */
export async function mergedAgentBranches(repo: Repo, bases: readonly string[]): Promise<Set<string>> {
  const git = toGit(repo);
  const merged = new Set<string>();
  for (const base of bases) {
    const out = await git.out(['for-each-ref', `--merged=${base}`, '--format=%(refname:short)', `refs/heads/${BRANCH_PREFIX}`], { env: GIT_ENV });
    for (const line of out.split(/\r?\n/)) if (line.trim()) merged.add(line.trim());
  }
  return merged;
}

/**
 * Commits on `branch` that none of `bases` has (`git log <branch> --not <bases>`): the commits a
 * delete would lose. `count` is all of them; `commits` the newest `limit`.
 */
export async function commitsNotIn(repo: Repo, branch: string, bases: readonly string[], limit = 10): Promise<{ count: number; commits: BranchCommit[] }> {
  if (!isSafeRef(branch)) throw new Error(`Invalid branch name: ${branch}`);
  const git = toGit(repo);
  const not = bases.length ? ['--not', ...bases] : [];
  const [countOut, logOut] = await Promise.all([
    git.out(['rev-list', '--count', `refs/heads/${branch}`, ...not, '--'], { env: GIT_ENV }),
    git.out(['log', `--max-count=${Math.max(1, limit)}`, '--format=%H%x00%s', `refs/heads/${branch}`, ...not, '--'], { env: GIT_ENV }),
  ]);
  const commits = logOut
    .split(/\r?\n/)
    .map((l) => l.split('\0'))
    .filter((p): p is [string, string] => !!p[0])
    .map(([sha, subject]) => ({ sha, subject: subject ?? '' }));
  return { count: Number(countOut.trim()) || 0, commits };
}

/** Files with uncommitted changes in a worktree (`git status --porcelain`; ignored files do not count). */
export async function uncommittedCount(worktreePath: string): Promise<number> {
  const out = await toGit(worktreePath).out(['status', '--porcelain', '-z', '--ignore-submodules=none'], { env: GIT_ENV });
  const fields = out.split('\0');
  let n = 0;
  for (let i = 0; i < fields.length; i++) {
    const e = fields[i]!;
    if (e.length < 4 || e.startsWith('!!')) continue;
    n++;
    // A rename or copy carries its old path as the next field.
    if (/^[RC]|^.[RC]/.test(e)) i++;
  }
  return n;
}

export interface FolderSize {
  bytes: number;
  files: number;
  /** The walk stopped at `maxEntries`: the real size is larger. */
  capped: boolean;
}

/**
 * Bytes on disk under `path`, walked without following symlinks or junctions (a pnpm
 * `node_modules` points into a shared store that is not this folder's to count). Stops after
 * `maxEntries` entries so a huge tree cannot hang the caller.
 */
export async function folderSize(path: string, opts: { maxEntries?: number } = {}): Promise<FolderSize> {
  const max = opts.maxEntries ?? 300_000;
  let bytes = 0;
  let files = 0;
  let seen = 0;
  const stack = [path];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++seen > max) return { bytes, files, capped: true };
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        stack.push(p);
        continue;
      }
      try {
        const st = await lstat(p);
        if (st.isSymbolicLink()) continue;
        // On Windows a junction can read as neither a file nor a symlink in Dirent; lstat says.
        if (st.isDirectory()) continue;
        bytes += st.size;
        files++;
      } catch {
        // Gone or unreadable: not counted.
      }
    }
  }
  return { bytes, files, capped: false };
}
