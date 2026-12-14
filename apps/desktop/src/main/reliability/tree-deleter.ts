import { fork as cpFork } from 'node:child_process';
import { basename, join } from 'node:path';
import { isInside, plainFsPromises, removeTree, type TreeDeleteReply, type TreeDeleteRequest } from '@oide/git';

// Not node:fs: in Electron it treats `*.asar` files as folders and keeps them open (@oide/git plain-fs).
const { mkdir, readdir, rename } = plainFsPromises;

/**
 * Deletes worktree folders outside Electron's main process (docs/wiki/pages/git-worktrees.md, "How a
 * worktree is deleted"; ADR 0045).
 *
 * A recursive delete of a worktree with a full `node_modules` issues tens of thousands of
 * `unlink` / `rmdir` / `lstat` calls. In main they filled libuv's shared thread pool (4 threads), and
 * every other file read in main (the artifact preview, the artifact store) waited behind them until
 * the delete finished. `worker_threads` share that pool, so the delete runs in a helper process
 * (`@oide/git` tree-delete-worker.ts, the same `removeTree`): one helper, started on the first
 * delete and stopped after `idleMs` without work.
 *
 * `deleteTree` (what `WorktreeManager` gets) first moves the folder into `trashDir` (a rename: same
 * volume, instant), so the worktree path is free at once and git prune and the branch delete follow
 * right away; the trash folder is then deleted in the background. When the rename fails (another
 * drive, a program holding the folder) the folder is deleted in place, in the helper, and its error
 * (errno `code` kept: `isLockError`) reaches the caller, which queues it (cleanup-queue.ts). A trash
 * folder that cannot be deleted goes to `onTrashFailed` (the cleanup queue); one a quit or a helper
 * exit left behind is deleted by `sweepTrash`, at start and on every cleanup tick (5 minutes).
 *
 * Without `fork` (plain-Node tests, web mode) everything runs in this process, as before.
 */

/** Error code of a delete the helper did not finish because it exited (crashed, killed). Worth retrying. */
export const HELPER_EXITED = 'EOIDEHELPEREXIT';

/** A running helper, as Electron's `utilityProcess.fork` or `child_process.fork` gives it. */
export interface DeleteHelper {
  postMessage(msg: TreeDeleteRequest): void;
  onMessage(cb: (msg: unknown) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
}

export type ForkDeleteHelper = () => DeleteHelper;

/** Structural type of Electron's `utilityProcess` module (no Electron import here). */
export interface UtilityProcessLike {
  fork(
    modulePath: string,
    args?: string[],
    options?: { serviceName?: string; stdio?: 'pipe' | 'ignore' | 'inherit' },
  ): {
    postMessage(message: unknown): void;
    on(event: 'message', cb: (message: unknown) => void): void;
    on(event: 'exit', cb: (code: number) => void): void;
    kill(): boolean;
  };
}

/** Electron: the helper is a `utilityProcess` running the bundled `out/main/tree-delete.js`. */
export function utilityProcessDeleteHelper(up: UtilityProcessLike, entry: string): ForkDeleteHelper {
  return () => {
    const child = up.fork(entry, [], { serviceName: 'oIDE folder delete', stdio: 'ignore' });
    return {
      postMessage: (m) => child.postMessage(m),
      onMessage: (cb) => child.on('message', cb),
      onExit: (cb) => child.on('exit', (code) => cb(code)),
      kill: () => void child.kill(),
    };
  };
}

/** Plain Node (tests): `child_process.fork` of the worker entry. */
export function nodeDeleteHelper(entry: string, opts: { execArgv?: string[] } = {}): ForkDeleteHelper {
  return () => {
    const child = cpFork(entry, [], { execArgv: opts.execArgv ?? [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
    return {
      postMessage: (m) => {
        if (child.connected) child.send(m);
      },
      onMessage: (cb) => child.on('message', cb),
      onExit: (cb) => child.on('exit', (code) => cb(code)),
      kill: () => void child.kill(),
    };
  };
}

export interface TreeDeleterOptions {
  /** Starts the helper; none = delete in this process (no trash step). */
  fork?: ForkDeleteHelper;
  /** `<userData>/worktree-trash`: folders being deleted in the background. Same volume as app-data worktrees. */
  trashDir: string;
  /** Stop the helper after this long without work (default 60 s). */
  idleMs?: number;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** A folder moved into the trash could not be deleted (a held file): queue it for later. */
  onTrashFailed?: (trashPath: string, err: unknown) => void;
}

interface Pending {
  helper: DeleteHelper;
  path: string;
  resolve: () => void;
  reject: (err: unknown) => void;
}

type DeleteOpts = { retries?: number; delayMs?: number };

export class TreeDeleter {
  private helper: DeleteHelper | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly background = new Set<Promise<void>>();
  /** Trash folders being deleted right now (a sweep must not start a second delete of one). */
  private readonly deleting = new Set<string>();
  private disposed = false;

  constructor(private readonly o: TreeDeleterOptions) {}

  get trashDir(): string {
    return this.o.trashDir;
  }

  /** A folder inside the trash folder (no "Finished removing" notice for those). */
  isTrash(path: string): boolean {
    return isInside(this.o.trashDir, path) && !isInside(path, this.o.trashDir);
  }

  /**
   * `WorktreeManager`'s `deleteTree`: move the folder into the trash and delete it in the background,
   * or (rename failed) delete it in place in the helper and wait. Resolves once `path` is gone.
   */
  async deleteTree(path: string, opts: DeleteOpts = {}): Promise<void> {
    if (!this.o.fork || this.disposed) return this.deleteInPlace(path, opts);
    const trashed = await this.moveToTrash(path);
    if (!trashed) return this.deleteInPlace(path, opts);
    this.deleteTrashed(trashed, opts);
  }

  /** Delete `path` where it is (in the helper when there is one); rejects with the delete error. */
  async deleteInPlace(path: string, opts: DeleteOpts = {}): Promise<void> {
    if (!this.o.fork || this.disposed) return this.inProcess(path, opts);
    return this.inHelper(path, opts);
  }

  /**
   * At start and on every cleanup tick: delete what a quit or a helper exit left in the trash folder (in the
   * background). Skips folders being deleted already and `skip` ones (queued in the cleanup queue). Returns how many
   * deletes it started.
   */
  async sweepTrash(skip?: (path: string) => boolean): Promise<number> {
    if (this.disposed) return 0;
    const names = await readdir(this.o.trashDir).catch(() => [] as string[]);
    let n = 0;
    for (const name of names) {
      const p = join(this.o.trashDir, name);
      if (this.disposed) break;
      if (this.deleting.has(p) || skip?.(p)) continue;
      this.deleteTrashed(p, {});
      n++;
    }
    if (n) this.o.log?.debug('deleting folders left in the worktree trash', { count: n });
    return n;
  }

  /** Resolves when every background delete started so far has finished (tests, quit). */
  async idle(): Promise<void> {
    while (this.background.size) await Promise.allSettled([...this.background]);
  }

  /** Quit: stop the helper. Unfinished trash folders are deleted at the next start. */
  dispose(): void {
    this.disposed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const h = this.helper;
    this.helper = undefined;
    h?.kill();
  }

  private async moveToTrash(path: string): Promise<string | undefined> {
    const target = join(this.o.trashDir, `${basename(path)}~${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    try {
      await mkdir(this.o.trashDir, { recursive: true });
      await rename(path, target);
      return target;
    } catch (err) {
      // Another drive (EXDEV), a program holding the folder (EBUSY / EPERM / EACCES), or already gone.
      this.o.log?.debug('could not move the folder into the worktree trash; deleting it in place', { code: (err as NodeJS.ErrnoException).code });
      return undefined;
    }
  }

  private async inProcess(path: string, opts: DeleteOpts): Promise<void> {
    const started = Date.now();
    try {
      await removeTree(path, opts);
    } finally {
      this.o.log?.debug('tree delete (main process)', { ms: Date.now() - started });
    }
  }

  private deleteTrashed(trashPath: string, opts: DeleteOpts): void {
    this.deleting.add(trashPath);
    const p = this.deleteInPlace(trashPath, opts)
      .catch((err: unknown) => {
        if (this.disposed) return;
        this.o.log?.warn('a folder in the worktree trash could not be deleted yet', { code: (err as NodeJS.ErrnoException).code });
        this.o.onTrashFailed?.(trashPath, err);
      })
      .finally(() => this.deleting.delete(trashPath));
    this.background.add(p);
    void p.finally(() => this.background.delete(p));
  }

  private inHelper(path: string, opts: DeleteOpts): Promise<void> {
    let helper: DeleteHelper;
    try {
      helper = this.ensureHelper();
    } catch (err) {
      // The helper cannot start (a broken build): delete in this process rather than not at all.
      this.o.log?.warn('folder-delete helper did not start; deleting in the main process', { error: (err as Error).message });
      return this.inProcess(path, opts);
    }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const id = this.nextId++;
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, { helper, path, resolve, reject });
      helper.postMessage({ id, path, ...(opts.retries !== undefined ? { retries: opts.retries } : {}), ...(opts.delayMs !== undefined ? { delayMs: opts.delayMs } : {}) });
    });
  }

  private ensureHelper(): DeleteHelper {
    if (this.helper) return this.helper;
    const h = this.o.fork!();
    this.helper = h;
    h.onMessage((m) => this.onReply(m as TreeDeleteReply));
    h.onExit((code) => this.onExit(h, code));
    return h;
  }

  private onReply(r: TreeDeleteReply): void {
    const p = typeof r?.id === 'number' ? this.pending.get(r.id) : undefined;
    if (!p) return;
    this.pending.delete(r.id);
    this.o.log?.debug('tree delete (helper process)', { ok: r.ok, ms: r.ms });
    if (r.ok) p.resolve();
    else p.reject(Object.assign(new Error(r.error.message), r.error.code ? { code: r.error.code } : {}));
    this.armIdle();
  }

  /** The helper ended: every delete it had not answered rejects (never hangs). */
  private onExit(h: DeleteHelper, code: number | null): void {
    if (this.helper === h) this.helper = undefined;
    for (const [id, p] of this.pending) {
      if (p.helper !== h) continue;
      this.pending.delete(id);
      p.reject(Object.assign(new Error(`The folder-delete helper stopped (exit code ${code ?? 'none'}) before ${p.path} was deleted.`), { code: HELPER_EXITED }));
    }
    if (this.pending.size === 0 && this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private armIdle(): void {
    if (this.pending.size || !this.helper) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.pending.size) return;
      const h = this.helper;
      this.helper = undefined;
      h?.kill();
    }, this.o.idleMs ?? 60_000);
    this.idleTimer.unref?.();
  }
}
