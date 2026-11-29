import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { GitError, isSafeRef, toGit, type Git, type Repo } from './git.js';

/**
 * The only commands oIDE runs against a remote. They use the user's own git credentials
 * (credential helper, SSH agent) and never prompt: `GIT_TERMINAL_PROMPT=0` and
 * `GCM_INTERACTIVE=never` are always set by the runner. Only `fetch` runs without a click.
 */

const NETWORK_TIMEOUT = 5 * 60_000;

export interface RemoteResult {
  ok: boolean;
  /** git's own message, for a toast. */
  output: string;
}

export async function fetch(repo: Repo, opts: { remote?: string; prune?: boolean; all?: boolean } = {}): Promise<RemoteResult> {
  const args = ['fetch', '--quiet'];
  if (opts.prune !== false) args.push('--prune');
  if (opts.all) args.push('--all');
  else if (opts.remote) args.push(opts.remote);
  const r = await toGit(repo).run(args, { timeoutMs: NETWORK_TIMEOUT });
  return { ok: true, output: (r.stderr + r.stdout).trim() };
}

/** `git pull --ff-only`: never creates a merge commit in the user's checkout. */
export async function pull(repo: Repo, opts: { remote?: string; branch?: string } = {}): Promise<RemoteResult> {
  const args = ['pull', '--ff-only', '--no-rebase'];
  if (opts.remote) args.push(opts.remote);
  if (opts.remote && opts.branch) args.push(opts.branch);
  const r = await toGit(repo).run(args, { timeoutMs: NETWORK_TIMEOUT });
  return { ok: true, output: (r.stderr + r.stdout).trim() };
}

/**
 * The remote a push of `branch` (default: the checked-out branch) goes to when the caller names
 * none: what git itself would pick (`branch.<name>.pushRemote`, `remote.pushDefault`,
 * `branch.<name>.remote`), else `origin`, else the only remote there is. A repo whose one remote is
 * called `github` or `upstream` used to fail with "'origin' does not appear to be a git repository".
 */
export async function pushRemote(repo: Repo, branch?: string): Promise<string> {
  const git = toGit(repo);
  const remotes = (await git.out(['remote']).catch(() => ''))
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  const name = (branch ?? (await git.currentBranch()) ?? '').replace(/^refs\/heads\//, '');
  const perBranch = name && isSafeRef(name);
  const keys = [...(perBranch ? [`branch.${name}.pushRemote`] : []), 'remote.pushDefault', ...(perBranch ? [`branch.${name}.remote`] : [])];
  for (const key of keys) {
    const v = (await git.run(['config', '--get', key], { okExitCodes: [0, 1] }).catch(() => ({ stdout: '' }))).stdout.trim();
    if (v && remotes.includes(v)) return v;
  }
  return remotes.length === 1 && !remotes.includes('origin') ? remotes[0]! : 'origin';
}

/** git refused the push because the remote branch has commits the local one lacks (non-fast-forward). */
export function isPushRejected(err: unknown): boolean {
  const e = err as { stderr?: unknown; message?: unknown } | null;
  const text = `${String(e?.stderr ?? '')}\n${String(e?.message ?? '')}`;
  return /!\s*\[rejected\]|non-fast-forward|\(fetch first\)|git push rejected/i.test(text);
}

/** Message of a push git refused as non-fast-forward (its own text ends in hints). */
export const PUSH_REJECTED = 'git push rejected: the remote branch has commits that are not in yours. Pull (or merge) them first, then push again.';

/** `git push`. Without an upstream it pushes HEAD to `remote` (default: `pushRemote`) and sets upstream. */
export async function push(repo: Repo, opts: { remote?: string; branch?: string; setUpstream?: boolean } = {}): Promise<RemoteResult> {
  const git = toGit(repo);
  const hasUpstream = await git.test(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const args = ['push'];
  if (!hasUpstream || opts.setUpstream || opts.branch) {
    args.push('--set-upstream', opts.remote ?? (await pushRemote(git, opts.branch)), opts.branch ?? 'HEAD');
  } else if (opts.remote) args.push(opts.remote);
  try {
    const r = await git.run(args, { timeoutMs: NETWORK_TIMEOUT });
    return { ok: true, output: (r.stderr + r.stdout).trim() };
  } catch (err) {
    if (err instanceof GitError && isPushRejected(err)) throw new GitError(PUSH_REJECTED, err.args, err.exitCode, err.stderr, err.stdout, err.timedOut);
    throw err;
  }
}

/**
 * The remote branch moved since the last push (a commit made on GitHub, "Update branch", a
 * co-author's push): fetch `remote/branch` and merge it into the checked-out branch (never a
 * rebase), so the next push fast-forwards. A conflict aborts the merge, so the checkout is as it was,
 * and returns the conflicting files. `merged` is false when there was nothing new to take.
 */
export async function mergeRemoteBranch(repo: Repo, remote: string, branch: string): Promise<{ ok: boolean; conflicts: string[]; merged: boolean }> {
  const git = toGit(repo);
  const name = branch.replace(/^refs\/heads\//, '');
  if (!isSafeRef(name) || !isSafeRef(remote)) throw new Error(`Invalid branch or remote: ${remote}/${name}`);
  const tracking = `refs/remotes/${remote}/${name}`;
  await git.run(['fetch', '--quiet', '--end-of-options', remote, `+refs/heads/${name}:${tracking}`], { timeoutMs: NETWORK_TIMEOUT });
  const before = await git.revParse('HEAD');
  const r = await git.run(['merge', '--no-edit', '--end-of-options', tracking], { okExitCodes: [0, 1, 2, 128], timeoutMs: NETWORK_TIMEOUT });
  if (r.exitCode === 0) return { ok: true, conflicts: [], merged: (await git.revParse('HEAD')) !== before };
  const conflicts = (await git.out(['diff', '--name-only', '--diff-filter=U', '-z']).catch(() => '')).split('\0').filter(Boolean);
  if (await git.test(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) await git.run(['merge', '--abort'], { okExitCodes: [0, 1, 128] });
  if (conflicts.length) return { ok: false, conflicts: conflicts.sort(), merged: false };
  const first = (r.stderr || r.stdout).trim().split(/\r?\n/).filter((l) => l && !/^hint:/.test(l)).slice(-2).join(' ');
  throw new GitError(`git merge failed: ${first || `exit code ${r.exitCode}`}`, ['merge', tracking], r.exitCode, r.stderr, r.stdout);
}

export type DivergedStrategy = 'rebase' | 'merge';

export interface DivergedPullResult extends RemoteResult {
  /** Files that conflicted. When set, the rebase or merge was aborted and the checkout is as it was. */
  conflicts: string[];
}

/**
 * The way out of "Not possible to fast-forward": the branch has local commits the upstream lacks and
 * the upstream has commits the branch lacks. `rebase` replays the local commits on top of the upstream
 * (linear history); `merge` makes a merge commit. Uncommitted files are stashed and put back
 * (`--autostash`). A conflict never leaves the checkout half-way: the rebase or merge is aborted and
 * the conflicting files are returned, so the caller can hand them to someone (or an agent) to resolve.
 */
export async function pullDiverged(repo: Repo, strategy: DivergedStrategy): Promise<DivergedPullResult> {
  const git = toGit(repo);
  const args = strategy === 'rebase' ? ['pull', '--rebase', '--autostash'] : ['pull', '--no-rebase', '--no-ff', '--no-edit', '--autostash'];
  const r = await git.run(args, { timeoutMs: NETWORK_TIMEOUT, okExitCodes: [0, 1] });
  const output = (r.stderr + r.stdout).trim();
  if (r.exitCode === 0) return { ok: true, output, conflicts: [] };
  const conflicts = (await git.out(['diff', '--name-only', '--diff-filter=U', '-z']).catch(() => '')).split('\0').filter(Boolean);
  const inRebase = (await git.test(['rev-parse', '-q', '--verify', 'REBASE_HEAD'])) || (await isRebasing(git));
  const inMerge = await git.test(['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  if (inRebase) await git.run(['rebase', '--abort'], { okExitCodes: [0, 1, 128] });
  else if (inMerge) await git.run(['merge', '--abort'], { okExitCodes: [0, 1, 128] });
  if (conflicts.length || inRebase || inMerge) return { ok: false, output, conflicts };
  // Not a conflict (network, auth, no upstream): same error shape as any other failed git command.
  const first = r.stderr.trim().split(/\r?\n/).filter((l) => l && !/^hint:/.test(l)).slice(-2).join(' ');
  throw new GitError(`git pull failed: ${first || `exit code ${r.exitCode}`}`, args, r.exitCode, r.stderr, r.stdout);
}

/** A rebase stopped on a conflict before REBASE_HEAD was written (old git) still has its state folder. */
async function isRebasing(git: Git): Promise<boolean> {
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    const p = (await git.out(['rev-parse', '--git-path', dir]).catch(() => '')).trim();
    if (p && existsSync(isAbsolute(p) ? p : join(git.cwd, p))) return true;
  }
  return false;
}
