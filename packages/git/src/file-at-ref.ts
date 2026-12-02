import { isSafeRef, toGit, type Repo } from './git.js';
import { defaultBranch } from './worktrees.js';

/** Files read from a commit larger than this are refused (they are small JSON documents). */
const MAX_FILE_AT_REF_BYTES = 1024 * 1024;

/**
 * The text of `path` (repo-relative, forward slashes) as committed on `ref`, without touching any
 * checkout. Undefined when the ref or the file does not exist there, when it is not a plain file (a
 * link, a folder, a submodule) or when it is larger than `max` bytes. Never throws for those; a git that
 * cannot run does.
 */
export async function readFileAtRef(repo: Repo, ref: string, path: string, max = MAX_FILE_AT_REF_BYTES): Promise<string | undefined> {
  if (!isSafeRef(ref) || !path || path.startsWith('/') || path.split('/').some((s) => s === '..' || s === '')) return undefined;
  const git = toGit(repo);
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  // `ls-tree` gives the mode, type and size in one call: only a regular blob (100644 or 100755) counts.
  const r = await git.run(['ls-tree', '-l', '--end-of-options', ref, '--', path], { env, okExitCodes: [0, 128] });
  if (r.exitCode !== 0) return undefined;
  const line = r.stdout.split('\n').find((l) => l.endsWith(`\t${path}`));
  const m = line ? /^(100644|100755) blob ([0-9a-f]{40,64})\s+(\d+)\t/.exec(line) : null;
  if (!m || Number(m[3]) > max) return undefined;
  return git.out(['cat-file', 'blob', m[2]!], { env });
}

/**
 * A file as committed on the project's default branch (`defaultBranch`): the local branch first (what
 * this machine merged into), then `origin/<branch>` (a pull request merged on the host and not pulled
 * yet). The ref it came from, or undefined when neither has it. Throws when git fails (cannot run, times
 * out, the repository is broken): a caller that reads a declared list must not take that for "no file"
 * (ADR 0036 › checks-missing).
 */
export async function readFileOnDefaultBranch(repo: Repo, path: string): Promise<{ text: string; ref: string } | undefined> {
  const git = toGit(repo);
  const name = await defaultBranch(git);
  if (!name || !isSafeRef(name)) return undefined;
  // Exact refs only: a bare `main` resolves to a tag `main` first (an agent can create one from its
  // worktree), and even `refs/heads/main`, when missing, falls back to `refs/tags/refs/heads/main` and
  // the like. `show-ref --verify` does no such guessing; the file is then read from that commit.
  for (const [full, label] of [
    [`refs/heads/${name}`, name],
    [`refs/remotes/origin/${name}`, `origin/${name}`],
  ] as const) {
    const r = await git.run(['show-ref', '--verify', '--hash', '--', full], { env: { GIT_OPTIONAL_LOCKS: '0' }, okExitCodes: [0, 1, 128] });
    const sha = r.exitCode === 0 ? r.stdout.trim() : '';
    if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
    const text = await readFileAtRef(git, sha, path);
    if (text !== undefined) return { text, ref: label };
  }
  return undefined;
}
