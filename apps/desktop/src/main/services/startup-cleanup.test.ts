import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CleanupQueue, CleanupScheduler, MAX_ATTEMPTS, type PendingCleanup } from '../reliability/cleanup-queue.js';
import { removeSync } from '../reliability/fs-safe.js';
import { cleanupNotices, runStartupCleanup, type StartupCleanupDeps, type StartupCleanupProject, type StartupNotice } from './startup-cleanup.js';

/**
 * The start-up worktree cleanup runs in the background (the window does not wait for it), and still reports what it
 * finds: the same notices oIDE showed when start waited for it.
 */
const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-startup-cleanup-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) removeSync(d);
});

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const EBUSY = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });

describe('runStartupCleanup', () => {
  it('returns at once while the queue, prune and orphan scan hang; once they finish, the same notices as before are sent', async () => {
    const userData = tmp();
    const done = join(userData, 'wt-done');
    const locked = join(userData, 'wt-locked');
    const last = join(userData, 'wt-last-try');
    for (const p of [done, locked, last]) mkdirSync(p);
    const entries: PendingCleanup[] = [
      { path: done, addedAt: 1, attempts: 1 },
      { path: locked, addedAt: 1, attempts: 1 },
      { path: last, addedAt: 1, attempts: MAX_ATTEMPTS - 1 },
    ];
    writeFileSync(join(userData, 'pending-cleanup.json'), JSON.stringify(entries));
    // Every helper delete waits until the test lets it go.
    const rmGate = deferred();
    const queue = new CleanupQueue(userData, {
      rm: async (p) => {
        await rmGate.promise;
        if (p !== done) throw EBUSY();
      },
    });
    const notices: StartupNotice[] = [];
    const notify = (n: StartupNotice) => void notices.push(n);
    // Wired as core.ts wires it: removed and given-up folders are reported by the scheduler's own callbacks.
    const scheduler = new CleanupScheduler({ queue, onRemoved: (e) => notify(cleanupNotices.removed(e.path)), onGaveUp: (p) => notify(cleanupNotices.gaveUp(p)) });
    const gitGate = deferred();
    const prune = vi.fn(() => gitGate.promise);
    const orphans = vi.fn(async () => {
      await gitGate.promise;
      return [{}, {}];
    });
    const sweep = vi.fn(async () => undefined);
    const project: StartupCleanupProject = { id: 'p1', name: 'shop', path: userData };

    let settled = false;
    const job = runStartupCleanup({ runPendingAtStart: () => scheduler.runAtStart(), projects: [project], exists: () => true, prune, orphans, sweeps: [{ name: 'sweep', run: sweep }], notify, log: { warn: vi.fn() } });
    void job.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 20));
    // Nothing is known yet, and nothing after the queue has started.
    expect(settled).toBe(false);
    expect(notices).toEqual([]);
    expect(prune).not.toHaveBeenCalled();

    rmGate.resolve();
    await vi.waitFor(() => expect(prune).toHaveBeenCalledWith(userData));
    expect(notices).toEqual([
      { level: 'info', message: 'Finished removing wt-done' },
      { level: 'warning', message: `oIDE stopped trying to delete ${last}. Delete the folder yourself when no program is using it, or use Retry now in Settings › Diagnostics.` },
      { level: 'warning', message: `Still could not delete ${locked}: a program is using a file in it. Close programs using this folder; oIDE keeps trying in the background (Settings › Diagnostics shows which programs).` },
    ]);
    expect(settled).toBe(false);
    expect(sweep).not.toHaveBeenCalled();

    gitGate.resolve();
    await job;
    expect(notices.at(-1)).toEqual({ level: 'info', message: 'shop: 2 orphaned worktrees found. Clean them up in Settings › Projects › Agent branches and worktrees.' });
    expect(orphans).toHaveBeenCalledWith(project);
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it('prunes and scans at most 2 projects at a time; a missing project folder is reported at once and skipped', async () => {
    const projects: StartupCleanupProject[] = ['a', 'b', 'gone', 'c', 'd'].map((n) => ({ id: n, name: n, path: `/p/${n}` }));
    const gates = new Map<string, ReturnType<typeof deferred<void>>>();
    let active = 0;
    let most = 0;
    const prune = vi.fn(async (path: string) => {
      active++;
      most = Math.max(most, active);
      const g = deferred();
      gates.set(path, g);
      await g.promise;
    });
    const orphans = vi.fn(async () => {
      active--;
      return [];
    });
    const notices: StartupNotice[] = [];
    const runPendingAtStart = vi.fn(async () => ({ removed: [], stillLocked: [], gaveUp: [] }));
    const sweeps: StartupCleanupDeps['sweeps'] = [];
    const job = runStartupCleanup({ runPendingAtStart, projects, exists: (p) => p !== '/p/gone', prune, orphans, sweeps, notify: (n) => void notices.push(n), log: { warn: vi.fn() } });
    // Reported before the background part starts.
    expect(notices).toEqual([{ level: 'warning', message: 'Project folder not found: /p/gone' }]);
    for (const p of ['/p/a', '/p/b', '/p/c', '/p/d']) {
      await vi.waitFor(() => expect(gates.has(p)).toBe(true));
      expect(active).toBeLessThanOrEqual(2);
      gates.get(p)!.resolve();
    }
    await job;
    expect(most).toBe(2);
    expect(prune.mock.calls.map((c) => c[0])).toEqual(['/p/a', '/p/b', '/p/c', '/p/d']);
    expect(orphans).toHaveBeenCalledTimes(4);
    expect(notices).toHaveLength(1);
  });

  it('a step that fails is logged and the next one still runs, in order', async () => {
    const warn = vi.fn();
    const order: string[] = [];
    await runStartupCleanup({
      runPendingAtStart: async () => {
        order.push('queue');
        throw new Error('queue broke');
      },
      projects: [{ id: 'p', name: 'p', path: '/p' }],
      exists: () => true,
      prune: async () => {
        order.push('prune');
        throw new Error('git broke');
      },
      orphans: async () => {
        order.push('orphans');
        return [];
      },
      sweeps: [
        {
          name: 'sweeping the worktree trash',
          run: async () => {
            order.push('trash');
            throw new Error('trash broke');
          },
        },
        { name: 'archived worktree sweep', run: async () => (order.push('archived'), undefined) },
      ],
      notify: () => {},
      log: { warn },
    });
    expect(order).toEqual(['queue', 'prune', 'orphans', 'trash', 'archived']);
    expect(warn).toHaveBeenCalledWith('retrying pending worktree deletes at start failed', 'queue broke');
    expect(warn).toHaveBeenCalledWith('sweeping the worktree trash failed', 'trash broke');
  });
});
