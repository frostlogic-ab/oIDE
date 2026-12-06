import type { BranchList, BranchSource } from '@oide/protocol';
import { GitError, isSafeRef, toGit, type Repo } from './git.js';

/** At most this many local and this many remote branches are listed (a filter finds the rest). */
export const MAX_BRANCHES = 1000;

const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0' };
const FORMAT = ['%(refname)', '%(refname:short)', '%(upstream:short)', '%(worktreepath)', '%(HEAD)', '%(committerdate:unix)', '%(symref)'].join('%00');

/**
 * The branches a checkout can switch to: every local branch (the current one marked, the ones checked
 * out in another worktree carry its folder, since git refuses to switch to them here), and the remote
 * branches that have no local branch of the same name yet, newest first.
 */
export async function listBranches(repo: Repo): Promise<BranchList> {
  const git = toGit(repo);
  const [out, remotesOut, current] = await Promise.all([
    git.out(['for-each-ref', '--sort=-committerdate', `--format=${FORMAT}`, 'refs/heads', 'refs/remotes'], { env: GIT_ENV }),
    git.out(['remote'], { env: GIT_ENV }).catch(() => ''),
    git.currentBranch(),
  ]);
  // Longest first, so a remote named `a/b` wins over `a` for `refs/remotes/a/b/x`.
  const remotes = remotesOut
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const local: BranchList['local'] = [];
  const remote: BranchList['remote'] = [];
  for (const line of out.split(/\r?\n/)) {
    const [ref, short, upstream, worktree, head, at, symref] = line.split('\0');
    if (!ref || !short || symref) continue;
    const committedAt = (Number(at) || 0) * 1000;
    if (ref.startsWith('refs/heads/')) {
      const name = ref.slice('refs/heads/'.length);
      const isCurrent = head === '*';
      local.push({
        name,
        current: isCurrent,
        ...(upstream ? { upstream } : {}),
        ...(worktree && !isCurrent ? { worktree } : {}),
        committedAt,
      });
    } else if (ref.startsWith('refs/remotes/')) {
      const rest = ref.slice('refs/remotes/'.length);
      const r = remotes.find((x) => rest.startsWith(`${x}/`));
      if (!r) continue;
      remote.push({ name: rest, remote: r, branch: rest.slice(r.length + 1), committedAt });
    }
  }
  const localNames = new Set(local.map((b) => b.name));
  return {
    ...(current ? { current } : {}),
    local: local.slice(0, MAX_BRANCHES),
    remote: remote.filter((b) => b.branch && !localNames.has(b.branch)).slice(0, MAX_BRANCHES),
  };
}

/**
 * Switch the checkout to another branch and return the branch it is on afterwards.
 * - `local`: an existing local branch (`git switch --no-guess <name>`).
 * - `remote`: a remote branch such as `origin/feature`; creates the local `feature` tracking it.
 * - `new`: a new branch from the current commit (`git switch -c <name>`).
 * Uncommitted changes come along, as in git; when they clash with the other branch nothing changes
 * and the error says which files are in the way.
 */
export async function switchBranch(repo: Repo, opts: { branch: string; source: BranchSource }): Promise<string> {
  const git = toGit(repo);
  const { branch, source } = opts;
  if (!isSafeRef(branch)) throw new Error(`"${branch}" is not a valid branch name.`);
  if (source === 'new') {
    if (!(await git.test(['check-ref-format', '--branch', branch]))) throw new Error(`"${branch}" is not a valid branch name.`);
    if (await git.test(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])) throw new Error(`A branch named "${branch}" already exists.`);
  }
  const args =
    source === 'new' ? ['switch', '-c', branch] : source === 'remote' ? ['switch', '--track', branch] : ['switch', '--no-guess', branch];
  try {
    await git.run(args, { timeoutMs: 5 * 60_000 });
  } catch (err) {
    throw new Error(switchErrorMessage(err, branch), { cause: err });
  }
  const now = await git.currentBranch();
  if (!now) throw new Error('Switched, but the checkout is not on a branch now.');
  return now;
}

/** git's error for a failed switch, in a sentence a person can act on. */
export function switchErrorMessage(err: unknown, branch: string): string {
  const stderr = err instanceof GitError ? err.stderr : '';
  const lines = stderr.split(/\r?\n/);
  const overwritten = lines.findIndex((l) => /would be overwritten by checkout|untracked working tree files would be overwritten/.test(l));
  if (overwritten >= 0) {
    const files = lines
      .slice(overwritten + 1)
      .filter((l) => /^\s/.test(l) && l.trim())
      .map((l) => l.trim());
    const shown = files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');
    return `Your uncommitted changes${shown ? ` to ${shown}` : ''} would be overwritten by ${branch}. Commit or revert them, then switch again.`;
  }
  const elsewhere = /already (?:checked out|used by worktree) at '([^']+)'/.exec(stderr);
  if (elsewhere) return `${branch} is checked out in another worktree (${elsewhere[1]}), so it can't be checked out here too.`;
  if (/you need to resolve your current index first|unmerged/i.test(stderr)) return 'The checkout has unresolved merge conflicts. Resolve or abort them first, then switch.';
  return (err as Error).message;
}
