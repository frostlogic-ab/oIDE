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
 * A remote name that is safe on a git command line: repository config can name a remote anything,
 * `--receive-pack=<command>` included, which git would read as an option (SEC-21).
 */
function isSafeRemote(name: string): boolean {
  return isSafeRef(name); // SAFE_REF already refuses a leading `-`
}

/**
 * The remote a push of `branch` (default: the checked-out branch) goes to when the caller names
 * none: what git itself would pick (`branch.<name>.pushRemote`, `remote.pushDefault`, and
 * `branch.<name>.remote` when the branch tracks its own name there), else `origin`, else the only
 * remote there is. A repo whose one remote is called `github` or `upstream` used to fail with
 * "'origin' does not appear to be a git repository". An agent branch made from `upstream/main`
 * tracks `upstream` for its base, not for its PR: that is not a push target, so `origin` stays.
 * Names that could read as an option are never returned.
 */
export async function pushRemote(repo: Repo, branch?: string): Promise<string> {
  const git = toGit(repo);
  const remotes = (await git.out(['remote']).catch(() => ''))
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter((r) => r && isSafeRemote(r));
  const name = (branch ?? (await git.currentBranch()) ?? '').replace(/^refs\/heads\//, '');
  const perBranch = Boolean(name) && isSafeRef(name);
  const cfg = async (key: string) => (await git.run(['config', '--get', key], { okExitCodes: [0, 1] }).catch(() => ({ stdout: '' }))).stdout.trim();
  const keys = [...(perBranch ? [`branch.${name}.pushRemote`] : []), 'remote.pushDefault'];
  // The branch's upstream remote only when the upstream is the branch itself there.
  if (perBranch && (await cfg(`branch.${name}.merge`)) === `refs/heads/${name}`) keys.push(`branch.${name}.remote`);
  for (const key of keys) {
    const v = await cfg(key);
    if (v && remotes.includes(v)) return v;
  }
  return remotes.length === 1 && !remotes.includes('origin') ? remotes[0]! : 'origin';
}

/** Message of a push git refused as non-fast-forward (its own text ends in hints). */
export const PUSH_REJECTED = 'git push rejected: the remote branch has commits that are not in yours. Pull (or merge) them first, then push again.';

/**
 * git refused the push because the remote branch has commits the local one lacks: a per-ref status
 * line ` ! [rejected]  a -> b (fetch first | non-fast-forward)`, or `PUSH_REJECTED`. Not a hook or
 * branch-protection refusal (`[remote rejected]`), and not a branch or URL that merely contains the words.
 */
export function isPushRejected(err: unknown): boolean {
  const e = err as { stderr?: unknown; message?: unknown } | null;
  if (String(e?.message ?? '').startsWith(PUSH_REJECTED)) return true;
  return /^\s*!\s*\[rejected\]\s+\S+\s+->\s+\S+\s+\((?:fetch first|non-fast-forward)\)\s*$/m.test(String(e?.stderr ?? ''));
}

/** `git push`. Without an upstream it pushes HEAD to `remote` (default: `pushRemote`) and sets upstream. */
export async function push(repo: Repo, opts: { remote?: string; branch?: string; setUpstream?: boolean } = {}): Promise<RemoteResult> {
  const git = toGit(repo);
  if (opts.remote !== undefined && !isSafeRemote(opts.remote)) throw new Error(`Invalid remote: ${opts.remote}`);
  if (opts.branch !== undefined && !isSafeRef(opts.branch)) throw new Error(`Invalid branch: ${opts.branch}`);
  const hasUpstream = await git.test(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const args = ['push'];
  if (!hasUpstream || opts.setUpstream || opts.branch) {
    args.push('--set-upstream', '--end-of-options', opts.remote ?? (await pushRemote(git, opts.branch)), opts.branch ?? 'HEAD');
  } else if (opts.remote) args.push('--end-of-options', opts.remote);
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
 * co-author's push): fetch `remote/branch` and merge it into `branch` (never a rebase), so the next
 * push fast-forwards. `branch` must be checked out. A conflict aborts the merge, so the checkout is as
 * it was, and returns the conflicting files. `merged` is false when there was nothing new to take.
 * A remote branch that was rewritten (force-pushed, "Update with rebase") is refused: merging it
 * would put every commit in twice. `agent` adds the `Oide-Agent` trailer to the merge commit.
 */
export async function mergeRemoteBranch(repo: Repo, remote: string, branch: string, opts: { agent?: string } = {}): Promise<{ ok: boolean; conflicts: string[]; merged: boolean }> {
  const git = toGit(repo);
  const name = branch.replace(/^refs\/heads\//, '');
  if (!isSafeRef(name) || !isSafeRemote(remote)) throw new Error(`Invalid branch or remote: ${remote}/${name}`);
  if ((await git.currentBranch()) !== name) throw new Error(`${name} is not checked out here, so its remote commits cannot be merged into it.`);
  const tracking = `refs/remotes/${remote}/${name}`;
  const known = await git.revParse(tracking);
  await git.run(['fetch', '--quiet', '--end-of-options', remote, `+refs/heads/${name}:${tracking}`], { timeoutMs: NETWORK_TIMEOUT });
  const now = await git.revParse(tracking);
  if (!now) throw new Error(`${remote}/${name} does not exist.`);
  const why = await rewritten(git, tracking, known, now);
  if (why === 'rewritten') throw new Error(`${remote}/${name} was rewritten (force-pushed or rebased), so oIDE does not merge it. Combine the two by hand.`);
  if (why === 'duplicate') throw new Error(`${remote}/${name} and this worktree hold the same change as different commits (a rebase, or the same fix made twice), so oIDE does not merge them. Combine the two by hand.`);
  const before = await git.revParse('HEAD');
  const message = [`Merge ${remote}/${name} into ${name}`, ...(opts.agent ? [`Oide-Agent: ${opts.agent.replace(/[\r\n]+/g, ' ').trim()}`] : [])];
  // --ff: a user's merge.ff=only must not turn a real divergence into a failure.
  const r = await git.run(['merge', '--ff', '--no-edit', ...message.flatMap((m) => ['-m', m]), '--end-of-options', tracking], { okExitCodes: [0, 1, 2, 128], timeoutMs: NETWORK_TIMEOUT });
  if (r.exitCode === 0) return { ok: true, conflicts: [], merged: (await git.revParse('HEAD')) !== before };
  const conflicts = (await git.out(['diff', '--name-only', '--diff-filter=U', '-z']).catch(() => '')).split('\0').filter(Boolean);
  if (await git.test(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) await git.run(['merge', '--abort'], { okExitCodes: [0, 1, 128] });
  if (conflicts.length) return { ok: false, conflicts: conflicts.sort(), merged: false };
  const first = (r.stderr || r.stdout).trim().split(/\r?\n/).filter((l) => l && !/^hint:/.test(l)).slice(-2).join(' ');
  throw new GitError(`git merge failed: ${first || `exit code ${r.exitCode}`}`, ['merge', tracking], r.exitCode, r.stderr, r.stdout);
}

/**
 * Did the remote branch drop history this checkout built on? A background fetch (shared by every
 * worktree) may already have moved the tracking ref past the rewrite, so the tip before this fetch is
 * not enough. Rewritten when an earlier tip of the tracking ref (its reflog, plus `known`) is in HEAD
 * but no longer in the remote branch, or when both sides hold the same change as different commits
 * (`--cherry-mark` `=`: a rebase or amend of commits that were pushed).
 */
async function rewritten(git: Git, tracking: string, known: string | undefined, now: string): Promise<'rewritten' | 'duplicate' | undefined> {
  const log = (await git.out(['reflog', 'show', '--format=%H', '-n', '50', '--end-of-options', tracking]).catch(() => '')).split(/\r?\n/).filter((l) => /^[0-9a-f]{40,64}$/.test(l));
  for (const tip of new Set([...(known ? [known] : []), ...log])) {
    if (tip === now) continue;
    if ((await git.test(['merge-base', '--is-ancestor', tip, 'HEAD'])) && !(await git.test(['merge-base', '--is-ancestor', tip, now]))) return 'rewritten';
  }
  const marks = await git.out(['rev-list', '--left-right', '--cherry-mark', `HEAD...${now}`, '--']).catch(() => '');
  return marks.split(/\r?\n/).some((l) => l.startsWith('=')) ? 'duplicate' : undefined;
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
