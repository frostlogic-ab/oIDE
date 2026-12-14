import { posix } from 'node:path';
import { Git } from '@oide/git';
import { SETUP_FILES } from './default-setup.js';

/**
 * Fix rounds (wiki verification.md › Fix rounds): after a check-failure send-back the gate reruns only the checks that
 * failed, and the others keep their pass (`ChecksRunCheck.carried`). This says when that is not safe and the whole
 * list must run instead, from what changed in the agent's worktree since the failed run:
 *
 * - `setup`: `.oide/setup`, `.oide/checks.json` or a lockfile (any folder) differs between the failed run's tree and
 *   the worktree now: what a check runs with changed, so a pass from before says nothing.
 * - `merged`: a merge commit landed on the branch since (the agent merged its base, or anything else).
 * - `history`: the commit the failed run was on is no longer in the branch (a reset, a rebase).
 * - `unknown`: git could not tell (a missing object, a timeout): the whole list, never a guess.
 *
 * Read-only git: `diff-tree` on two tree ids (the worktree fingerprints, `worktreeFingerprint`, are tree ids already in
 * the object store), `merge-base --is-ancestor` and `rev-list --merges`.
 */

export type WholeListWhy = 'setup' | 'merged' | 'history' | 'unknown';

/** Where the failed run stood: the worktree fingerprint (a tree id) and the commit HEAD was on. */
export interface RunPoint {
  tree: string;
  head: string;
}

export type GitRun = (cwd: string, args: string[]) => Promise<{ stdout: string; exitCode: number }>;

const SHA = /^[0-9a-f]{40,64}$/;
const LOCKFILES = new Set(SETUP_FILES);

/** A path (repository-relative, `/`-separated) whose change means the whole list runs. */
export function touchesSetup(path: string): boolean {
  const p = path.replace(/\\/g, '/').replace(/^\/+/, '');
  return p === '.oide/checks.json' || p === '.oide/setup' || p.startsWith('.oide/setup.') || p.startsWith('.oide/setup/') || LOCKFILES.has(posix.basename(p));
}

const defaultGit: GitRun = async (cwd, args) => {
  const r = await new Git({ cwd }).run(args, { env: { GIT_OPTIONAL_LOCKS: '0' }, timeoutMs: 60_000, okExitCodes: [0, 1] });
  return { stdout: r.stdout, exitCode: r.exitCode };
};

/** The commit HEAD is on in `cwd`, or undefined when git cannot say. */
export async function headOf(cwd: string, git: GitRun = defaultGit): Promise<string | undefined> {
  try {
    const r = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    const sha = r.stdout.trim();
    return r.exitCode === 0 && SHA.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why the whole list must run on the worktree `cwd` (now on tree `nowTree`) rather than only the checks that failed at
 * `from`; undefined when nothing of the above changed, and carrying the passes is safe.
 */
export async function wholeListWhy(cwd: string, from: RunPoint, nowTree: string, git: GitRun = defaultGit): Promise<WholeListWhy | undefined> {
  if (!SHA.test(from.tree) || !SHA.test(from.head) || !SHA.test(nowTree)) return 'unknown';
  try {
    if (from.tree !== nowTree) {
      const diff = await git(cwd, ['diff-tree', '-r', '--name-only', '--no-renames', '-z', from.tree, nowTree]);
      if (diff.exitCode !== 0) return 'unknown';
      if (diff.stdout.split('\0').some((f) => f && touchesSetup(f))) return 'setup';
    }
    const ancestor = await git(cwd, ['merge-base', '--is-ancestor', from.head, 'HEAD']);
    if (ancestor.exitCode === 1) return 'history';
    if (ancestor.exitCode !== 0) return 'unknown';
    const merges = await git(cwd, ['rev-list', '--merges', '--count', `${from.head}..HEAD`]);
    if (merges.exitCode !== 0) return 'unknown';
    const n = Number.parseInt(merges.stdout.trim(), 10);
    if (!Number.isFinite(n)) return 'unknown';
    return n > 0 ? 'merged' : undefined;
  } catch {
    return 'unknown';
  }
}
