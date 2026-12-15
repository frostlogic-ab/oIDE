import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLEANUP_INTERVAL_MS, CleanupQueue, CleanupScheduler, MAX_ATTEMPTS, type PendingCleanup } from './cleanup-queue.js';
import { removeSync } from './fs-safe.js';

/**
 * The cleanup queue never loses a folder: one oIDE stops trying on its own is kept (marked `gaveUp`), listed in
 * Settings › Diagnostics, skipped by the background tick, and Retry now still removes it.
 */
const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-cleanup-queue-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) removeSync(d);
});

const EBUSY = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });

describe('CleanupQueue: folders oIDE gave up on', () => {
  it('after MAX_ATTEMPTS the entry stays in pending-cleanup.json marked gave-up, the tick skips it, and Retry now removes it', async () => {
    const userData = tmp();
    const folder = join(userData, 'worktrees', 'p1', 'held');
    mkdirSync(folder, { recursive: true });
    let held = true;
    let tries = 0;
    let clock = 1_000;
    const rm = async (p: string) => {
      tries++;
      if (held) throw EBUSY();
      removeSync(p);
    };
    const q = new CleanupQueue(userData, { rm, now: () => clock });
    q.schedule(folder, 'C:\\proj', { lastError: 'locked' });
    const gaveUp: string[] = [];
    const s = new CleanupScheduler({ queue: q, onGaveUp: (p) => gaveUp.push(p) });
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      clock += 3 * 60 * 60_000;
      await s.tick();
    }
    expect(tries).toBe(MAX_ATTEMPTS);
    expect(gaveUp).toEqual([folder]);
    // Kept on disk and in the file, with what Settings › Diagnostics lists.
    const saved = JSON.parse(readFileSync(join(userData, 'pending-cleanup.json'), 'utf8')) as PendingCleanup[];
    expect(saved).toEqual([expect.objectContaining({ path: folder, projectPath: 'C:\\proj', attempts: MAX_ATTEMPTS, lastError: 'locked', gaveUp: true })]);
    expect(saved[0]!.nextAttemptAt).toBeUndefined();
    expect(q.find(folder)?.gaveUp).toBe(true);

    // The background tick (and a start-up run) leave it alone.
    clock += 3 * 60 * 60_000;
    expect(await s.tick()).toEqual({ removed: [], stillLocked: [], gaveUp: [] });
    expect(await q.runPending()).toEqual({ removed: [], stillLocked: [], gaveUp: [] });
    expect(tries).toBe(MAX_ATTEMPTS);

    // Retry now while still held: tried, still kept, not reported as a new give-up.
    expect(await s.retryNow(folder)).toEqual({ removed: [], stillLocked: [folder], gaveUp: [] });
    expect(q.list()).toEqual([expect.objectContaining({ path: folder, attempts: MAX_ATTEMPTS + 1, gaveUp: true })]);
    expect(gaveUp).toEqual([folder]);

    // The program let go: Retry now (every folder) removes it.
    held = false;
    const removed: PendingCleanup[] = [];
    const t = new CleanupScheduler({ queue: q, onRemoved: (e) => removed.push(e) });
    expect((await t.retryNow()).removed).toEqual([folder]);
    expect(existsSync(folder)).toBe(false);
    expect(q.list()).toEqual([]);
    expect(removed).toEqual([expect.objectContaining({ path: folder, attempts: MAX_ATTEMPTS + 2 })]);
  });

  it('a gave-up folder the person deleted themselves is dropped from the list at the next start or tick, with no notice', async () => {
    const userData = tmp();
    const a = join(userData, 'a');
    const b = join(userData, 'b');
    mkdirSync(a);
    mkdirSync(b);
    let tries = 0;
    const q = new CleanupQueue(userData, { rm: async () => { tries++; throw new Error('weird'); } });
    q.schedule(a);
    q.schedule(b);
    for (let i = 0; i < 3; i++) await q.runPending();
    expect(q.list().map((e) => e.gaveUp)).toEqual([true, true]);
    tries = 0;
    // Deleted in Explorer, then oIDE restarts: the start-up run drops it without trying anything.
    removeSync(a);
    expect(await q.runPending()).toEqual({ removed: [], stillLocked: [], gaveUp: [] });
    expect(q.list().map((e) => e.path)).toEqual([b]);
    // The same on a background tick.
    removeSync(b);
    const removed: string[] = [];
    const s = new CleanupScheduler({ queue: q, onRemoved: (e) => removed.push(e.path) });
    await s.tick();
    expect(q.list()).toEqual([]);
    expect(existsSync(join(userData, 'pending-cleanup.json'))).toBe(false);
    expect(removed).toEqual([]);
    expect(tries).toBe(0);
  });

  it('a folder scheduled again after oIDE gave up on it is tried afresh', async () => {
    const userData = tmp();
    const folder = join(userData, 'wt');
    mkdirSync(folder);
    const q = new CleanupQueue(userData, { rm: async () => { throw new Error('weird'); } });
    q.schedule(folder);
    for (let i = 0; i < 3; i++) await q.runPending();
    expect(q.list()[0]).toMatchObject({ gaveUp: true, lastError: 'other' });
    q.schedule(folder, undefined, { lastError: 'locked' });
    expect(q.list()).toEqual([expect.objectContaining({ path: folder, attempts: 0, lastError: 'locked' })]);
    expect(q.list()[0]!.gaveUp).toBeUndefined();
    // Not a duplicate while it is still being tried.
    q.schedule(folder);
    expect(q.list()).toHaveLength(1);
  });
});

describe('CleanupScheduler: the sweep on every tick', () => {
  it('runs `sweep` after the queue on each tick (even with an empty queue), one at a time, and not after stop()', async () => {
    const q = new CleanupQueue(tmp());
    let release: () => void = () => {};
    const sweep = vi.fn(() => new Promise<void>((r) => (release = r)));
    const s = new CleanupScheduler({ queue: q, sweep });
    const first = s.tick();
    const second = s.tick();
    await vi.waitFor(() => expect(sweep).toHaveBeenCalledTimes(1));
    release();
    await Promise.all([first, second]);
    expect(sweep).toHaveBeenCalledTimes(1);
    sweep.mockImplementation(async () => {});
    await s.tick();
    expect(sweep).toHaveBeenCalledTimes(2);
    // Retry now is the queue's alone.
    await s.retryNow();
    expect(sweep).toHaveBeenCalledTimes(2);
    s.stop();
    await s.tick();
    expect(sweep).toHaveBeenCalledTimes(2);
  });

  it('a failing sweep is logged and the tick still resolves', async () => {
    const warn = vi.fn();
    const s = new CleanupScheduler({ queue: new CleanupQueue(tmp()), sweep: async () => { throw new Error('boom'); }, log: { debug: () => {}, warn } });
    await expect(s.tick()).resolves.toEqual({ removed: [], stillLocked: [], gaveUp: [] });
    expect(warn).toHaveBeenCalledWith('background worktree sweep failed', 'boom');
  });

  it('start() ticks every CLEANUP_INTERVAL_MS and runs the sweep each time', async () => {
    vi.useFakeTimers();
    try {
      const sweep = vi.fn(async () => {});
      const s = new CleanupScheduler({ queue: new CleanupQueue(tmp()), sweep });
      s.start();
      await vi.advanceTimersByTimeAsync(CLEANUP_INTERVAL_MS);
      await vi.advanceTimersByTimeAsync(CLEANUP_INTERVAL_MS);
      expect(sweep).toHaveBeenCalledTimes(2);
      s.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CleanupScheduler: the start-up run', () => {
  it('runAtStart tries every folder with no backoff, and never at the same time as a tick or Retry now', async () => {
    const userData = tmp();
    const folder = join(userData, 'wt');
    mkdirSync(folder);
    const q = new CleanupQueue(userData);
    // Scheduled now: its first background try is 5 minutes away, the start-up run ignores that.
    q.schedule(folder);
    let active = 0;
    let most = 0;
    const calls: Array<{ dueOnly?: boolean; only?: string; withGaveUp?: boolean }> = [];
    const finish: Array<() => void> = [];
    vi.spyOn(q, 'runPending').mockImplementation(async (_after, opts = {}) => {
      calls.push(opts);
      active++;
      most = Math.max(most, active);
      await new Promise<void>((r) => finish.push(r));
      active--;
      return { removed: [], stillLocked: [], gaveUp: [] };
    });
    const s = new CleanupScheduler({ queue: q });
    const atStart = s.runAtStart();
    const tick = s.tick();
    const retry = s.retryNow();
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    expect(calls).toEqual([{}]);
    for (let i = 0; i < 3; i++) {
      await vi.waitFor(() => expect(finish.length).toBeGreaterThan(i));
      finish[i]!();
    }
    await Promise.all([atStart, tick, retry]);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({});
    expect(most).toBe(1);
  });
});
