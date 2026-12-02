import { copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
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
 * temporary index file (`GIT_INDEX_FILE`) that starts as a copy of the real one, mtime included (so
 * stat data is reused and unchanged files are not re-hashed, see `copyIndex`), in a temp folder that
 * is removed afterwards.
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
    await copyIndex(realIndex, index);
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

/**
 * Copies the index and gives the copy the real index's mtime, rounded down to the second. Git reads
 * an index's own mtime to spot "racy" entries: a file changed in the same second the index was
 * written can still match the cached stat (same size, same mtime second), so git re-hashes every
 * entry that is not older than the index. A copy with a fresh mtime (Linux and macOS copies get
 * one; Windows CopyFile keeps it) would make those entries look safely old, and a same-size edit
 * made right after a commit would be missed. Reading the mtime before copying, and rounding it
 * down, can only make more entries racy (a few more re-hashes), never fewer.
 */
async function copyIndex(realIndex: string, index: string): Promise<void> {
  let mtimeSec: number;
  try {
    mtimeSec = Math.floor((await stat(realIndex)).mtimeMs / 1000);
    await copyFile(realIndex, index);
  } catch (e) {
    // A fresh repo without an index yet: start from an empty one.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  await utimes(index, mtimeSec, mtimeSec);
}
