import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { GitError, toGit, type Git, type Repo } from './git.js';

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

/** `git push`. Without an upstream it pushes HEAD to `remote` (default `origin`) and sets upstream. */
export async function push(repo: Repo, opts: { remote?: string; branch?: string; setUpstream?: boolean } = {}): Promise<RemoteResult> {
  const git = toGit(repo);
  const hasUpstream = await git.test(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const args = ['push'];
  if (!hasUpstream || opts.setUpstream || opts.branch) {
    args.push('--set-upstream', opts.remote ?? 'origin', opts.branch ?? 'HEAD');
  } else if (opts.remote) args.push(opts.remote);
  const r = await git.run(args, { timeoutMs: NETWORK_TIMEOUT });
  return { ok: true, output: (r.stderr + r.stdout).trim() };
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
