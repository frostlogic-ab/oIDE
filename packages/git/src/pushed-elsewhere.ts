import { isSafeRef, toGit, type Repo } from './git.js';

export interface PushedElsewhere {
  /** The remote it went to, e.g. `origin`. */
  remote: string;
  /** The branch on that remote, e.g. `feat/user-roles` (the head branch of a pull request opened before). */
  branch: string;
}

/**
 * The remote branches an agent pushed its work to that are not its own branch: the remote-tracking refs
 * whose tip is the worktree's HEAD, other than `<remote>/<own>` and `<remote>/<base>` (and `<remote>/HEAD`).
 * An agent asked to fix a pull request that was already open checks it out and pushes to that PR's branch
 * (`git push origin HEAD:feat/x`, or `gh pr checkout` then `git push`); git moves `origin/feat/x` to the
 * pushed commit, so this needs no network. Empty when HEAD is already in `base` (nothing of the agent's own),
 * when nothing points at HEAD, or when git cannot say. Sorted by remote then branch; `origin` first.
 */
export async function pushedElsewhere(
  repo: Repo,
  opts: { own: string; base?: string },
): Promise<PushedElsewhere[]> {
  const git = toGit(repo);
  const head = await git.revParse('HEAD');
  if (!head) return [];
  const base = opts.base?.replace(/^refs\/heads\//, '');
  if (base && isSafeRef(base)) {
    // Work already in what it lands on is not the agent's to push anywhere (a branch that only points at main).
    for (const ref of [base, `origin/${base.replace(/^origin\//, '')}`]) {
      const sha = await git.revParse(ref);
      if (sha && (await git.test(['merge-base', '--is-ancestor', '--end-of-options', head, sha]))) return [];
    }
  }
  const remotes = (await git.out(['remote']).catch(() => ''))
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter((r) => r && isSafeRef(r))
    // Longest first: a remote named `a/b` wins over `a` for `refs/remotes/a/b/x`.
    .sort((x, y) => y.length - x.length);
  if (!remotes.length) return [];
  const refs = (
    await git
      .out(['for-each-ref', '--points-at', head, '--format=%(refname)', 'refs/remotes/'])
      .catch(() => '')
  )
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  const own = opts.own.replace(/^refs\/heads\//, '');
  const baseName = base?.replace(/^origin\//, '');
  const out: PushedElsewhere[] = [];
  for (const ref of refs) {
    const rest = ref.slice('refs/remotes/'.length);
    const remote = remotes.find((r) => rest.startsWith(`${r}/`));
    if (!remote) continue;
    const branch = rest.slice(remote.length + 1);
    if (!branch || branch === 'HEAD' || branch === own || branch === baseName || !isSafeRef(branch)) continue;
    out.push({ remote, branch });
  }
  return out.sort(
    (x, y) =>
      Number(y.remote === 'origin') - Number(x.remote === 'origin') ||
      x.remote.localeCompare(y.remote) ||
      x.branch.localeCompare(y.branch),
  );
}
