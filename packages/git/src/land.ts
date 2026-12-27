import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { GitError, isSafeRef, toGit, type Repo } from './git.js';
import { parseBlockedByLocalChanges } from './merge.js';
import { isPushRejected } from './remote.js';
import { parseWorktreeList } from './worktrees.js';

/**
 * Local landing without the project folder (ADR 0038 amendment 2026-12-10): the merge commit is built with
 * `git commit-tree` from the verified branch's own tree, the target ref is advanced as a fast-forward (a plain
 * push, or `update-ref` compare-and-swap), and a checkout of the target branch only follows with
 * `git merge --ff-only`, which git itself refuses over a person's local changes or commits.
 */

const ENV = { GIT_OPTIONAL_LOCKS: '0' };
const SHA = /^[0-9a-f]{40,64}$/;
const NETWORK_TIMEOUT = 5 * 60_000;

const firstLines = (text: string, n = 4) =>
  text
    .trim()
    .split(/\r?\n/)
    .filter((l) => l && !/^hint:/.test(l))
    .slice(0, n)
    .join(' ');

/**
 * The remote the base branch lands on with "and push": `branch.<base>.remote` when it names a configured remote,
 * else `origin` when there is one. Undefined: no remote to push to.
 */
export async function landingRemote(repo: Repo, base: string): Promise<string | undefined> {
  if (!isSafeRef(base)) return undefined;
  const git = toGit(repo);
  const remotes = (await git.out(['remote'], { env: ENV }).catch(() => ''))
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter((r) => r && isSafeRef(r));
  const cfg = (await git.run(['config', '--get', `branch.${base}.remote`], { okExitCodes: [0, 1], env: ENV }).catch(() => ({ stdout: '' }))).stdout.trim();
  if (cfg && remotes.includes(cfg)) return cfg;
  return remotes.includes('origin') ? 'origin' : undefined;
}

/**
 * The checkout (main checkout or any worktree) that has `branch` checked out; undefined when none does. A checkout in
 * the middle of rebasing `branch` counts: its HEAD is detached then (`git worktree list` names no branch), yet the
 * rebase ends by moving `refs/heads/<branch>` from the commit it started on.
 */
export async function checkoutOf(repo: Repo, branch: string): Promise<string | undefined> {
  const git = toGit(repo);
  const out = await git.out(['worktree', 'list', '--porcelain', '-z'], { env: ENV });
  const list = parseWorktreeList(out).filter((w) => !w.bare && !w.prunable);
  const on = list.find((w) => w.branch === branch);
  if (on) return on.path;
  for (const w of list) {
    if (w.detached && (await rebasingBranch(git.at(w.path))) === `refs/heads/${branch}`) return w.path;
  }
  return undefined;
}

/** The branch a rebase in progress in `checkout` will move when it ends (`rebase-merge|rebase-apply/head-name`). */
async function rebasingBranch(checkout: Repo): Promise<string | undefined> {
  const git = toGit(checkout);
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    const p = (await git.out(['rev-parse', '--git-path', `${dir}/head-name`], { env: ENV }).catch(() => '')).trim();
    const file = p && (isAbsolute(p) ? p : join(git.cwd, p));
    if (file && existsSync(file)) return readFileSync(file, 'utf8').trim() || undefined;
  }
  return undefined;
}

/** An unfinished git operation. `am`: `git am` stopped on a patch (it shares `rebase-apply` with rebase). */
export type GitOperation = 'merge' | 'rebase' | 'revert' | 'cherry-pick' | 'am';

/**
 * The merge, rebase, revert, cherry-pick or `git am` in progress in `checkout`; undefined when there is none. A rebase
 * is looked for first: while it stops on a commit it can have a CHERRY_PICK_HEAD or MERGE_HEAD of its own.
 */
export async function operationInProgress(checkout: Repo): Promise<GitOperation | undefined> {
  const git = toGit(checkout);
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    const p = (await git.out(['rev-parse', '--git-path', dir], { env: ENV }).catch(() => '')).trim();
    const abs = p && (isAbsolute(p) ? p : join(git.cwd, p));
    if (abs && existsSync(abs)) return existsSync(join(abs, 'applying')) ? 'am' : 'rebase';
  }
  for (const [ref, op] of [['MERGE_HEAD', 'merge'], ['REVERT_HEAD', 'revert'], ['CHERRY_PICK_HEAD', 'cherry-pick']] as const) {
    if (await git.test(['rev-parse', '--verify', '--quiet', ref], { env: ENV })) return op;
  }
  return undefined;
}

/**
 * Build the landing merge commit with no checkout: `pinned`'s own tree (the tree the gate verified: `target` must
 * already be in `pinned`), parents `target` then `pinned`. Fails closed: the new commit's tree and parents are read
 * back and must be exactly these.
 */
export async function buildMergeCommit(repo: Repo, o: { target: string; pinned: string; message: string[] }): Promise<{ sha: string; tree: string }> {
  const git = toGit(repo);
  if (!SHA.test(o.target) || !SHA.test(o.pinned)) throw new Error('Not a commit id.');
  if (!(await git.test(['merge-base', '--is-ancestor', o.target, o.pinned], { env: ENV }))) throw new Error('The target is not in the branch: merge it in first.');
  const tree = (await git.out(['rev-parse', '--verify', '--end-of-options', `${o.pinned}^{tree}`], { env: ENV })).trim();
  return commitTree(git, tree, [o.target, o.pinned], o.message);
}

/** `git commit-tree` of `tree` with `parents`, read back (fail closed). */
export async function commitTree(repo: Repo, tree: string, parents: string[], message: string[]): Promise<{ sha: string; tree: string }> {
  const git = toGit(repo);
  if (!SHA.test(tree) || parents.some((p) => !SHA.test(p))) throw new Error('Not an object id.');
  const msg = message.map((m) => m.replace(/\r/g, '').trim()).filter(Boolean);
  const sha = (await git.out(['commit-tree', ...parents.flatMap((p) => ['-p', p]), ...msg.flatMap((m) => ['-m', m]), tree])).trim();
  if (!SHA.test(sha)) throw new Error('git commit-tree gave no commit.');
  const back = (await git.out(['rev-parse', '--verify', '--end-of-options', `${sha}^{tree}`], { env: ENV })).trim();
  const line = (await git.out(['rev-list', '--parents', '-n', '1', '--end-of-options', sha], { env: ENV })).trim().split(/\s+/);
  if (back !== tree || line[0] !== sha || line.slice(1).join(' ') !== parents.join(' ')) throw new Error('The commit git built is not the verified tree: nothing landed.');
  return { sha, tree };
}

/**
 * One link of a batch's chain (ADR 0038, Batches): `pinned` merged onto `onto` with no checkout (`git merge-tree
 * --write-tree`, git 2.38+), then committed with parents `onto` and `pinned`, read back as `commitTree` does.
 * `conflicts`: they do not merge cleanly; nothing was made.
 */
export async function stackMergeCommit(repo: Repo, o: { onto: string; pinned: string; message: string[] }): Promise<{ sha: string; tree: string } | { conflicts: string[] }> {
  const git = toGit(repo);
  if (!SHA.test(o.onto) || !SHA.test(o.pinned)) throw new Error('Not a commit id.');
  const r = await git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', o.onto, o.pinned], { okExitCodes: [0, 1], env: ENV });
  const [tree, ...files] = (r.stdout.split('\0\0')[0] ?? '').split('\0').filter(Boolean);
  if (r.exitCode === 1) return { conflicts: [...new Set(files)].sort() };
  if (!tree || !SHA.test(tree)) throw new Error('git merge-tree gave no tree.');
  return commitTree(git, tree, [o.onto, o.pinned], o.message);
}

/**
 * Push `sha` to `refs/heads/<branch>` on `remote`, never forced: the remote takes it only as a fast-forward.
 * `moved`: rejected as non-fast-forward (the remote moved since the last fetch). Throws on any other refusal
 * (a protected branch, no rights, offline) with git's reason.
 */
export async function pushCommit(repo: Repo, remote: string, sha: string, branch: string): Promise<'pushed' | 'moved'> {
  const git = toGit(repo);
  if (!isSafeRef(remote) || !isSafeRef(branch) || !SHA.test(sha)) throw new Error('Invalid push target.');
  const args = ['push', '--quiet', '--end-of-options', remote, `${sha}:refs/heads/${branch}`];
  const r = await git.run(args, { okExitCodes: [0, 1, 128], timeoutMs: NETWORK_TIMEOUT });
  if (r.exitCode === 0) {
    // The remote-tracking ref follows (git does so through the fetch refspec; set it when that maps elsewhere).
    const tracking = `refs/remotes/${remote}/${branch}`;
    if ((await git.revParse(tracking).catch(() => undefined)) !== sha) await git.run(['update-ref', tracking, sha], { okExitCodes: [0, 1, 128] });
    return 'pushed';
  }
  if (isPushRejected({ stderr: r.stderr })) return 'moved';
  throw new GitError(firstLines(r.stderr || r.stdout) || `git push exited with ${r.exitCode}`, args, r.exitCode, r.stderr, r.stdout);
}

/** Fetch one branch of `remote` into `refs/remotes/<remote>/<branch>`. */
export async function fetchBranchOf(repo: Repo, remote: string, branch: string): Promise<void> {
  if (!isSafeRef(remote) || !isSafeRef(branch)) throw new Error('Invalid fetch target.');
  await toGit(repo).run(['fetch', '--quiet', '--end-of-options', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], { timeoutMs: NETWORK_TIMEOUT });
}

/** Why a checkout did not follow a landing. */
export type FollowRefusal = 'local_changes' | 'local_commits' | 'busy' | 'other';
export type FollowResult = { ok: true; moved: boolean } | { ok: false; why: FollowRefusal; blockedBy?: string[]; error?: string };

/**
 * Bring a checkout of the target branch to `sha` with `git merge --ff-only` (best effort). Git refuses when that would
 * overwrite a local change or the branch has commits of its own; nothing is then changed: never a stash, reset,
 * rebase or commit of a person's files. A merge, rebase, revert or cherry-pick in progress is left alone (`busy`).
 */
export async function followCheckout(checkout: Repo, sha: string): Promise<FollowResult> {
  const git = toGit(checkout);
  if (!SHA.test(sha)) return { ok: false, why: 'other', error: 'Not a commit id.' };
  const before = await git.revParse('HEAD');
  if (before === sha) return { ok: true, moved: false };
  if (await operationInProgress(git)) return { ok: false, why: 'busy' };
  const r = await git.run(['merge', '--ff-only', '--quiet', '--end-of-options', sha], { okExitCodes: [0, 1, 128] });
  if (r.exitCode === 0) return { ok: true, moved: (await git.revParse('HEAD')) !== before };
  const blockedBy = parseBlockedByLocalChanges(r.stderr);
  if (blockedBy) return { ok: false, why: 'local_changes', blockedBy };
  const behindOnly = before ? await git.test(['merge-base', '--is-ancestor', before, sha], { env: ENV }) : false;
  return { ok: false, why: behindOnly ? 'other' : 'local_commits', error: firstLines(r.stderr || r.stdout) || `git merge exited with ${r.exitCode}` };
}

/** Commits in `sha` that the checkout's HEAD lacks (0 when it cannot tell). */
export async function behindCount(checkout: Repo, sha: string): Promise<number> {
  if (!SHA.test(sha)) return 0;
  const out = await toGit(checkout)
    .out(['rev-list', '--count', `HEAD..${sha}`], { env: ENV })
    .catch(() => '0');
  return Number(out.trim()) || 0;
}

/** The installed git is at least `major.minor` (false when it cannot tell). */
export async function gitAtLeast(repo: Repo, major: number, minor: number): Promise<boolean> {
  const out = await toGit(repo)
    .out(['version'], { env: ENV })
    .catch(() => '');
  const m = /(\d+)\.(\d+)/.exec(out);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a > major || (a === major && b >= minor);
}

/**
 * The tree of reverting merge `merge` on top of `tip`, with no checkout (git 2.40+): a three-way merge of `tip` and
 * `merge^1` on the base `merge`. `conflicts` names the files when later commits conflict with undoing it.
 */
export async function revertTree(repo: Repo, merge: string, tip: string): Promise<{ tree: string } | { conflicts: string[] }> {
  const git = toGit(repo);
  if (!SHA.test(merge) || !SHA.test(tip)) throw new Error('Not a commit id.');
  const r = await git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `--merge-base=${merge}`, tip, `${merge}^1`], { okExitCodes: [0, 1], env: ENV });
  const [tree, ...files] = (r.stdout.split('\0\0')[0] ?? '').split('\0').filter(Boolean);
  if (r.exitCode === 1) return { conflicts: [...new Set(files)].sort() };
  if (!tree || !SHA.test(tree)) throw new Error('git merge-tree gave no tree.');
  return { tree };
}
