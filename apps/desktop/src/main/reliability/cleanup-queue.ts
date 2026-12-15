import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isLockError, plainFsPromises } from '@oide/git';
import { removeSync } from './fs-safe.js';
import { basename, dirname, join } from 'node:path';
import { describeHolders, type FolderHolder } from './folder-holders.js';
import { HELPER_EXITED } from './tree-deleter.js';

// Not node:fs: in Electron it treats `*.asar` files as folders and keeps them open (@oide/git plain-fs).
const { rm } = plainFsPromises;

/**
 * Worktree folders that could not be deleted (docs/wiki/pages/git-worktrees.md, "Why a worktree
 * can't be deleted on Windows"). `WorktreeManager.remove` already deleted what it could with
 * `fs.rm` and its retries; what is left is a folder some program still holds open (an editor, a
 * terminal, a dev server, Docker Desktop keeping it as its current directory) or one Windows denied
 * for now, or any other error that left the folder on disk (a git timeout, `worktree prune` failing).
 * The path is written to `<userData>/pending-cleanup.json`; `CleanupScheduler` retries it at every
 * start (in the background, once the window is open) and every 5 minutes while oIDE runs, with backoff. After MAX_ATTEMPTS tries (OTHER_ERROR_TRIES
 * for an error that is no lock or denial) it stops trying on its own: the entry is kept, marked
 * `gaveUp`, and stays listed in Settings › Diagnostics, where Retry now still tries it.
 */

export interface PendingCleanup {
  path: string;
  /** Main checkout the worktree belongs to (for `git worktree prune`). */
  projectPath?: string;
  addedAt: number;
  attempts: number;
  /** Earliest next background try (start-up tries ignore it). */
  nextAttemptAt?: number;
  /** Why the last try failed: a held file, a denial, or any other error (`other`). */
  lastError?: 'locked' | 'denied' | 'other';
  /** oIDE stopped trying on its own (kept for Settings › Diagnostics, where Retry now still tries it). */
  gaveUp?: boolean;
  /** Friendly names of the programs last seen holding it (`Docker Desktop`), never paths. */
  holders?: string[];
}

const FILE = 'pending-cleanup.json';
/** Stop trying on its own after this many tries (the entry is then reported once and kept, marked `gaveUp`). */
export const MAX_ATTEMPTS = 20;
/** The same, for an error that is no lock or denial (`lastError: 'other'`): it rarely clears up by waiting. */
export const OTHER_ERROR_TRIES = 3;
/** Background retry tick. */
export const CLEANUP_INTERVAL_MS = 5 * 60_000;
/** Backoff cap between background tries of one folder. */
export const CLEANUP_MAX_BACKOFF_MS = 2 * 60 * 60_000;

/**
 * Errors `fs.rm` retries itself and that may clear up later (a file being written, a running exe),
 * and a delete the folder-delete helper did not finish because it exited (tree-deleter.ts).
 */
const RETRYABLE_CODES = new Set(['EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE', HELPER_EXITED]);

/**
 * A delete that failed because a program holds a file or folder open: `EBUSY`, or Windows'
 * sharing-violation text ("being used by another process"). Not `ENOTEMPTY`, `EPERM` or git's
 * "Directory not empty" / "Filename too long" (those were never locks).
 */
export function isLockedFileError(err: unknown): boolean {
  return isLockError(err);
}

/** Worth keeping in the queue: a lock, or a denial that `fs.rm` gave up on for now. */
export function isRetryableDeleteError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return isLockedFileError(err) || (typeof code === 'string' && RETRYABLE_CODES.has(code));
}

/** Background backoff after `attempts` failed tries: 5, 10, 20, 40 … minutes, at most 2 hours. */
export function cleanupBackoffMs(attempts: number): number {
  return Math.min(CLEANUP_MAX_BACKOFF_MS, CLEANUP_INTERVAL_MS * 2 ** Math.max(0, attempts - 1));
}

/**
 * The notice for a folder that could not be deleted yet. With holders it names them
 * ("Docker Desktop (com.docker.backend.exe) still has this folder open. Quit it, and oIDE will
 * finish removing the folder."); without, the generic advice. Only the worktree's own path appears.
 */
export function lockedFolderMessage(path: string, scheduled: boolean, holders: readonly FolderHolder[] = [], locked = true): string {
  const later = scheduled ? 'oIDE will finish removing the folder' : 'then try again';
  if (holders.length) {
    const many = holders.length > 1;
    return `Could not delete the worktree folder ${path}. ${describeHolders(holders)} still ${many ? 'have' : 'has'} this folder open. Quit ${many ? 'them' : 'it'}, and ${later}.`;
  }
  if (!locked) {
    return `Could not delete the worktree folder ${path} yet: Windows denied access to a file in it.${scheduled ? ' oIDE keeps trying in the background and at the next start.' : ' Try again in a moment.'}`;
  }
  return `Could not delete the worktree folder ${path} because a program is using a file in it. Close programs using this folder (editors, terminals, dev servers, Docker Desktop, file explorers)${scheduled ? '; oIDE keeps trying in the background and at the next start' : ' and try again'}.`;
}

export interface RunResult {
  removed: string[];
  stillLocked: string[];
  gaveUp: string[];
}

export class CleanupQueue {
  private readonly file: string;

  constructor(
    userDataDir: string,
    private readonly o: { rm?: (path: string) => Promise<void>; now?: () => number } = {},
  ) {
    this.file = join(userDataDir, FILE);
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  list(): PendingCleanup[] {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
      if (!Array.isArray(v)) return [];
      return v.filter((x): x is PendingCleanup => !!x && typeof (x as PendingCleanup).path === 'string');
    } catch {
      return [];
    }
  }

  /** The queued entry for `path`, if any (IPC commands only act on queued folders). */
  find(path: string): PendingCleanup | undefined {
    return this.list().find((e) => samePathLoose(e.path, path));
  }

  private save(list: PendingCleanup[]): void {
    try {
      if (!list.length) {
        removeSync(this.file);
        return;
      }
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
      renameSync(tmp, this.file);
    } catch {}
  }

  schedule(path: string, projectPath?: string, info: { lastError?: PendingCleanup['lastError'] } = {}): void {
    const list = this.list();
    const had = list.find((e) => samePathLoose(e.path, path));
    if (had && !had.gaveUp) return;
    // A folder oIDE had stopped trying is to be deleted again: tried afresh.
    if (had) list.splice(list.indexOf(had), 1);
    list.push({ path, ...(projectPath ? { projectPath } : {}), addedAt: this.now(), attempts: 0, nextAttemptAt: this.now() + CLEANUP_INTERVAL_MS, ...(info.lastError ? { lastError: info.lastError } : {}) });
    this.save(list);
  }

  /** Remember who held the folder (friendly names only), for Settings › Diagnostics. */
  noteHolders(path: string, holders: readonly FolderHolder[]): void {
    const list = this.list();
    const e = list.find((x) => samePathLoose(x.path, path));
    if (!e) return;
    e.holders = holders.map((h) => h.label).slice(0, 6);
    this.save(list);
  }

  /**
   * Retry pending folders: all of them (`dueOnly` false, at start or "Retry now"), only those
   * whose backoff has passed (`dueOnly`), or only `only`. Folders oIDE gave up on are tried only when
   * named (`only`) or with `withGaveUp` (Retry now); one whose folder is gone (deleted by hand) is dropped from the
   * list by any run, with no notice. Returns what was removed, what is still held, and
   * what was given up on in this run. `afterRemove` runs per removed folder (`git worktree prune`).
   */
  async runPending(afterRemove?: (e: PendingCleanup) => Promise<void>, opts: { dueOnly?: boolean; only?: string; withGaveUp?: boolean } = {}): Promise<RunResult> {
    const removed: string[] = [];
    const stillLocked: string[] = [];
    const gaveUp: string[] = [];
    // One try per round (fs.rm's own maxRetries compounds per directory level and can hang for minutes).
    // The app passes the folder-delete helper's in-place delete (tree-deleter.ts), so this never runs in main.
    const del = this.o.rm ?? ((p: string) => rm(p, { recursive: true, force: true, maxRetries: 0 }));
    const now = this.now();
    const outcome = new Map<string, PendingCleanup | null>();
    for (const e of this.list()) {
      const named = opts.only !== undefined && samePathLoose(e.path, opts.only);
      if (e.gaveUp && !named && !opts.withGaveUp) {
        // The person deleted it themselves (as the give-up notice asks): nothing left to list. Any run drops it.
        if (!existsSync(e.path)) outcome.set(e.path, null);
        continue;
      }
      if (opts.only !== undefined && !named) continue;
      if (opts.dueOnly && (e.nextAttemptAt ?? 0) > now) continue;
      try {
        if (existsSync(e.path)) await del(e.path);
        removed.push(e.path);
        outcome.set(e.path, null);
        await afterRemove?.({ ...e, attempts: e.attempts + 1 }).catch(() => undefined);
      } catch (err) {
        const attempts = e.attempts + 1;
        const retryable = isRetryableDeleteError(err);
        const lastError: PendingCleanup['lastError'] = isLockedFileError(err) ? 'locked' : retryable ? 'denied' : 'other';
        if (e.gaveUp || attempts >= (retryable ? MAX_ATTEMPTS : OTHER_ERROR_TRIES)) {
          // Kept, never dropped: the folder is still on disk, and Settings › Diagnostics lists it with Retry now.
          const kept: PendingCleanup = { ...e, attempts, lastError, gaveUp: true };
          delete kept.nextAttemptAt;
          if (e.gaveUp) stillLocked.push(e.path);
          else gaveUp.push(e.path);
          outcome.set(e.path, kept);
        } else {
          stillLocked.push(e.path);
          outcome.set(e.path, { ...e, attempts, nextAttemptAt: this.now() + cleanupBackoffMs(attempts), lastError });
        }
      }
    }
    // Re-read: a folder scheduled while this ran must not be lost.
    const next = this.list().flatMap((e) => {
      const key = [...outcome.keys()].find((k) => samePathLoose(k, e.path));
      if (key === undefined) return [e];
      const o = outcome.get(key);
      return o ? [o] : [];
    });
    this.save(next);
    return { removed, stillLocked, gaveUp };
  }
}

export interface CleanupSchedulerOptions {
  queue: CleanupQueue;
  /** After a folder is gone (`git worktree prune` of its project). */
  afterRemove?: (e: PendingCleanup) => Promise<void>;
  /** A folder was removed by a retry (`attempts` includes this try). */
  onRemoved?: (e: PendingCleanup) => void;
  onGaveUp?: (path: string) => void;
  /**
   * More background cleanup on every tick, after the queue (core: the archived-agent worktree sweep and the worktree
   * trash). One run at a time: a tick while one is running waits for it instead of starting another.
   */
  sweep?: () => Promise<unknown>;
  intervalMs?: number;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
}

/**
 * Retries the queue every `intervalMs` (5 min) while oIDE runs; each folder waits out its own
 * backoff (`cleanupBackoffMs`), and folders oIDE gave up on wait for Retry now. Then `sweep` runs
 * (archived agents' worktrees, the worktree trash), so a delete never waits for a restart.
 * `retryNow` (Settings › Diagnostics › Retry now) ignores the backoff. One run at a time.
 */
export class CleanupScheduler {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<RunResult> | undefined;
  private sweeping: Promise<void> | undefined;
  private isStopped = false;

  constructor(private readonly o: CleanupSchedulerOptions) {}

  /** `stop` was called (oIDE quits): the start-up cleanup starts no further step. */
  get stopped(): boolean {
    return this.isStopped;
  }

  get queue(): CleanupQueue {
    return this.o.queue;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.o.intervalMs ?? CLEANUP_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.isStopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One background round: only folders whose backoff has passed, then `sweep`. */
  async tick(): Promise<RunResult> {
    const r = await this.run({ dueOnly: true });
    await this.sweepOnce();
    return r;
  }

  private sweepOnce(): Promise<void> {
    if (!this.o.sweep || this.isStopped) return Promise.resolve();
    if (this.sweeping) return this.sweeping;
    const p = this.o
      .sweep()
      .then(
        () => undefined,
        (err: unknown) => this.o.log?.warn('background worktree sweep failed', err instanceof Error ? err.message : err),
      )
      .finally(() => {
        if (this.sweeping === p) this.sweeping = undefined;
      });
    this.sweeping = p;
    return p;
  }

  /**
   * The start-up try (services/startup-cleanup.ts, in the background after the window opens): every queued folder
   * with no backoff, those oIDE gave up on left for Retry now. Waits for, and is waited for by, a tick or Retry now.
   */
  runAtStart(): Promise<RunResult> {
    return this.run({});
  }

  /** Every queued folder now, those oIDE gave up on included (or just `path`). */
  retryNow(path?: string): Promise<RunResult> {
    return this.run(path !== undefined ? { only: path } : { withGaveUp: true });
  }

  private async run(opts: { dueOnly?: boolean; only?: string; withGaveUp?: boolean }): Promise<RunResult> {
    // A loop, not one wait: two runs waiting for the same one must not both start when it ends.
    while (this.running) await this.running.catch(() => undefined);
    if (!this.o.queue.list().length) return { removed: [], stillLocked: [], gaveUp: [] };
    const removedEntries: PendingCleanup[] = [];
    const p = this.o.queue.runPending(async (e) => {
      removedEntries.push(e);
      await this.o.afterRemove?.(e);
    }, opts);
    this.running = p;
    try {
      const r = await p;
      for (const e of removedEntries) this.o.onRemoved?.(e);
      for (const g of r.gaveUp) this.o.onGaveUp?.(g);
      if (r.removed.length || r.gaveUp.length) this.o.log?.debug('worktree cleanup', { removed: r.removed.length, stillLocked: r.stillLocked.length, gaveUp: r.gaveUp.length });
      return r;
    } finally {
      if (this.running === p) this.running = undefined;
    }
  }
}

function samePathLoose(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '');
  return process.platform === 'win32' || process.platform === 'darwin' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

/** Short label for a folder in notices (its last two segments). */
export function shortFolder(path: string): string {
  return join(basename(dirname(path)), basename(path));
}

/** The folder's own name, for "Finished removing <name>". */
export function folderName(path: string): string {
  return basename(path.replace(/[\\/]+$/, '')) || path;
}
