import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainFsPromises } from './plain-fs.js';

// Not node:fs: in Electron it treats `*.asar` files as folders and keeps them open (plain-fs.ts).
// Only `node:` imports and plain-fs here: the folder-delete helper process (tree-delete-worker.ts)
// runs this file too.
const { lstat, readdir, rm, rmdir, unlink } = plainFsPromises;

const RETRY_DELETE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

export interface RemoveTreeOptions {
  retries?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * `fs.rm(recursive)` of a folder tree, retried as a whole `retries` times (linear `delayMs`) on
 * errors that may clear (a held file, a running exe, a file being written). Not `fs.rm`'s own
 * `maxRetries`: it retries per directory level, so one held folder deep in a pnpm tree multiplied
 * the waits and the delete hung for minutes. `fs.rm` removes junctions and symlinks without
 * following them, and handles paths over 260 characters.
 *
 * Some Node releases (seen on 24.11, Windows) make `fs.rm` return without deleting anything when
 * the path holds characters outside ASCII (`C:\Users\Zoë\…`), with no error: when the folder is
 * still there afterwards, the tree is walked and removed entry by entry (`unlink` / `rmdir` are not
 * affected), again without following junctions.
 *
 * In the app this runs in the folder-delete helper process, not in Electron's main process (a
 * large `node_modules` filled main's libuv thread pool; docs/wiki/pages/git-worktrees.md).
 */
export async function removeTree(path: string, opts: RemoveTreeOptions = {}): Promise<void> {
  const retries = opts.retries ?? 5;
  const delay = opts.delayMs ?? 300;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 0 });
      if (await exists(path)) await walkRemove(path);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= retries || !code || !RETRY_DELETE_CODES.has(code)) throw err;
      await sleep(delay * (attempt + 1));
    }
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

/** Depth-first delete; a junction or symlink is removed as a link (its target is never entered). */
async function walkRemove(p: string): Promise<void> {
  let st;
  try {
    st = await lstat(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  if (st.isDirectory()) {
    for (const name of await readdir(p)) await walkRemove(join(p, name));
    await rmdir(p);
    return;
  }
  try {
    await unlink(p);
  } catch (err) {
    // A directory junction or symlink on Windows: `rmdir` removes the link itself.
    if (!st.isSymbolicLink()) throw err;
    await rmdir(p);
  }
}

/** One delete for the folder-delete helper process (tree-delete-worker.ts). */
export interface TreeDeleteRequest {
  id: number;
  path: string;
  retries?: number;
  delayMs?: number;
}

/** The helper's answer; `error` keeps the errno `code` so `isLockError` works on it in main. */
export type TreeDeleteReply = { id: number; ok: true; ms: number } | { id: number; ok: false; ms: number; error: { message: string; code?: string; name?: string } };

/** The helper's source entry (TypeScript; the Electron build emits `out/main/tree-delete.js`). Tests fork this. */
export const TREE_DELETE_WORKER_SOURCE = fileURLToPath(new URL('./tree-delete-worker.ts', import.meta.url));
