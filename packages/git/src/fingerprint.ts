import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { toGit, type Repo } from './git.js';

/**
 * A fingerprint of a checkout's working tree as it is right now: the tree id git would commit if
 * every change were staged (`git add -A`), so it moves when a tracked file is edited without a
 * commit and when an untracked (not ignored) file appears, and stays put when the same content is
 * committed. Used by the verification gate ("Changed since these checks ran", ADR 0033).
 *
 * Neither the real index nor any file is touched: `git add -A` and `git write-tree` run against a
 * temporary index file (`GIT_INDEX_FILE`) that starts as a copy of the real one (so stat data is
 * reused and unchanged files are not re-hashed), in a temp folder that is removed afterwards.
 * `write-tree` only adds objects to the object store, which git does for any status call anyway.
 */
export async function worktreeFingerprint(repo: Repo, opts: { timeoutMs?: number } = {}): Promise<string> {
  const git = toGit(repo);
  const gitDirRaw = (await git.out(['rev-parse', '--git-dir'])).trim();
  const gitDir = isAbsolute(gitDirRaw) ? gitDirRaw : resolve(git.cwd, gitDirRaw);
  const realIndex = join(gitDir, 'index');
  const tmp = await mkdtemp(join(tmpdir(), 'oide-fp-'));
  const index = join(tmp, 'index');
  try {
    await copyFile(realIndex, index).catch((e: NodeJS.ErrnoException) => {
      // A fresh repo without an index yet: start from an empty one.
      if (e.code !== 'ENOENT') throw e;
    });
    const env = { GIT_INDEX_FILE: index, GIT_OPTIONAL_LOCKS: '0' };
    const timeoutMs = opts.timeoutMs ?? 120_000;
    await git.run(['add', '-A', '--ignore-errors'], { env, timeoutMs, okExitCodes: [0, 1] });
    const tree = (await git.out(['write-tree'], { env, timeoutMs })).trim();
    if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Error('git write-tree returned no tree id');
    return tree;
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}
