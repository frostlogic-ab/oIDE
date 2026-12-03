import { Git, isSafeRef } from './git.js';

const SHA = /^[0-9a-f]{7,64}$/i;

/**
 * Whether a pull request found by branch name holds a branch's work: the branch's head commit is the
 * PR's head or one of its ancestors. `gh pr view <branch>` answers with the newest PR whose head
 * branch has that name, merged and closed ones included, so an agent that got a branch name an older
 * agent already used (its branch deleted after its PR merged) is handed that older PR. Archiving the
 * new agent for it would delete work that was never pushed.
 *
 * A PR head missing locally (pushed from elsewhere, its branch deleted on the forge) is fetched once
 * from `refs/pull/<n>/head` of `remote`. Undecidable (no PR head, fetch failed) counts as not held,
 * so nothing is archived on a guess. A branch that no longer exists holds nothing to lose: true; git
 * itself failing (not a repo, a timeout) is a guess: false.
 *
 * A gh too old to report the PR's head commit (`headRefOid`) leaves `prHead` empty: every finished PR
 * found by branch name then counts as not held (the agent is archived by hand, landing opens a new PR).
 */
export async function prHoldsBranch(
  repo: string,
  opts: { branch: string; prHead: string | undefined; prNumber: number; remote?: string },
): Promise<boolean> {
  if (!isSafeRef(opts.branch)) return false;
  const git = new Git({ cwd: repo });
  // Exit 1: no such branch. git failing (not a repo, timeout, no git) throws: not a reason to archive.
  const found = await git.run(['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${opts.branch}^{commit}`], { okExitCodes: [0, 1] }).catch(() => undefined);
  if (!found) return false;
  if (found.exitCode === 1) return true;
  const head = found.stdout.trim();
  if (!SHA.test(head)) return false;
  const prHead = opts.prHead?.toLowerCase();
  if (!prHead || !SHA.test(prHead)) return false;
  if (head.toLowerCase().startsWith(prHead) || prHead.startsWith(head.toLowerCase())) return true;
  const contains = async (): Promise<boolean | undefined> => {
    // 0: an ancestor; 1: not; 128: an object git does not have.
    const r = await git.run(['merge-base', '--is-ancestor', head, prHead], { okExitCodes: [0, 1, 128] }).catch(() => undefined);
    return r?.exitCode === 0 ? true : r?.exitCode === 1 ? false : undefined;
  };
  const known = await contains();
  if (known !== undefined) return known;
  const remote = opts.remote ?? 'origin';
  if (!Number.isSafeInteger(opts.prNumber) || opts.prNumber <= 0 || !isSafeRef(remote)) return false;
  await git.run(['fetch', '--quiet', '--no-tags', remote, `refs/pull/${opts.prNumber}/head`], { okExitCodes: [0, 1, 128], timeoutMs: 60_000 }).catch(() => undefined);
  return (await contains()) ?? false;
}
