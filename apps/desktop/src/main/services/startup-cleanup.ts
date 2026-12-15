import type { RunResult } from '../reliability/cleanup-queue.js';
import { folderName } from '../reliability/cleanup-queue.js';

/**
 * The worktree cleanup oIDE does at every start, off the path to the first window (docs/wiki/pages/git-worktrees.md):
 * the pending-delete queue, `git worktree prune` and the orphan scan of every project, the worktree trash, and the
 * archived agents' worktrees. `createCoreServices` starts it with `void` once agents are restored; nothing it does is
 * needed before the window opens, and its results arrive as notices when they are known.
 */

export interface StartupNotice {
  level: 'info' | 'warning' | 'error';
  message: string;
}

/** The notices of the cleanup queue, the same at start and on a background tick (CleanupScheduler callbacks). */
export const cleanupNotices = {
  removed: (path: string): StartupNotice => ({ level: 'info', message: `Finished removing ${folderName(path)}` }),
  stillLocked: (path: string): StartupNotice => ({
    level: 'warning',
    message: `Still could not delete ${path}: a program is using a file in it. Close programs using this folder; oIDE keeps trying in the background (Settings › Diagnostics shows which programs).`,
  }),
  gaveUp: (path: string): StartupNotice => ({
    level: 'warning',
    message: `oIDE stopped trying to delete ${path}. Delete the folder yourself when no program is using it, or use Retry now in Settings › Diagnostics.`,
  }),
  projectMissing: (path: string): StartupNotice => ({ level: 'warning', message: `Project folder not found: ${path}` }),
  orphans: (project: string, n: number): StartupNotice => ({
    level: 'info',
    message: `${project}: ${n} orphaned worktree${n === 1 ? '' : 's'} found. Clean them up in Settings › Projects › Agent branches and worktrees.`,
  }),
};

export interface StartupCleanupProject {
  id: string;
  name: string;
  path: string;
}

export interface StartupCleanupDeps {
  /**
   * The pending-delete queue, every folder with no backoff (`CleanupScheduler.runAtStart`). Its own callbacks report
   * what was removed and what it gave up on; the job reports the folders still held.
   */
  runPendingAtStart: () => Promise<RunResult>;
  projects: readonly StartupCleanupProject[];
  exists: (path: string) => boolean;
  /** `git worktree prune` of a project. */
  prune: (projectPath: string) => Promise<unknown>;
  /** Worktrees under oIDE's folders for this project that no agent owns (`WorktreeManager.orphans`). */
  orphans: (project: StartupCleanupProject) => Promise<readonly unknown[]>;
  /** Last, one after another: the worktree trash, then the archived agents' worktrees. */
  sweeps: ReadonlyArray<{ name: string; run: () => Promise<unknown> }>;
  notify: (n: StartupNotice) => void;
  log: { warn(...a: unknown[]): void };
  /** oIDE is quitting: no further step starts (the one running finishes on its own). */
  stopped?: () => boolean;
  /** Projects pruned and scanned at the same time (default 2). */
  concurrency?: number;
}

/**
 * Reports missing project folders at once (only `existsSync`), then returns the background part: the queue, then each
 * project's prune and orphan scan (at most `concurrency` at a time), then the sweeps, in that order, so the git and disk
 * work at start never runs all at once. One step failing never stops the next; failures are logged.
 */
export function runStartupCleanup(d: StartupCleanupDeps): Promise<void> {
  const present: StartupCleanupProject[] = [];
  for (const p of d.projects) {
    if (d.exists(p.path)) present.push(p);
    else d.notify(cleanupNotices.projectMissing(p.path));
  }
  return background(d, present);
}

async function background(d: StartupCleanupDeps, present: readonly StartupCleanupProject[]): Promise<void> {
  try {
    const r = await d.runPendingAtStart();
    for (const p of r.stillLocked) d.notify(cleanupNotices.stillLocked(p));
  } catch (err) {
    d.log.warn('retrying pending worktree deletes at start failed', errText(err));
  }
  const stopped = d.stopped ?? (() => false);
  await eachLimited(present, Math.max(1, d.concurrency ?? 2), async (p) => {
    if (stopped()) return;
    await d.prune(p.path).catch(() => undefined);
    const orphans = await d.orphans(p).catch(() => []);
    if (orphans.length) d.notify(cleanupNotices.orphans(p.name, orphans.length));
  });
  for (const s of d.sweeps) if (!stopped()) await s.run().catch((err: unknown) => d.log.warn(`${s.name} failed`, errText(err)));
}

async function eachLimited<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function errText(err: unknown): unknown {
  return err instanceof Error ? err.message : err;
}
