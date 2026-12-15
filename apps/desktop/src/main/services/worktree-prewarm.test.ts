import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorktreeInUseError } from '@oide/git';
import type { AutopilotBoardStatus, AutopilotHoldReason, ReadyWorktrees, Settings } from '@oide/protocol';
import { WorktreePool } from './worktree-pool.js';
import { PREWARM_WAIT_MS, WorktreePrewarmer, wanted } from './worktree-prewarm.js';

/**
 * Pre-warming on the real pool, with a fake Autopilot status, fake git and a fake setup command the test ends (real git
 * and the real Autopilot: test/integration/warm-worktrees.test.ts).
 */

const dirs: string[] = [];
const open: WorktreePrewarmer[] = [];
beforeEach(() => void vi.useFakeTimers());
afterEach(async () => {
  const closing = open.splice(0).map((p) => p.dispose());
  await vi.advanceTimersByTimeAsync(20_000);
  await Promise.all(closing);
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Setup {
  path: string;
  end(ok: boolean): Promise<void>;
  signal: AbortSignal;
}

function harness(opts: { eligible?: number; slots?: number; size?: number; holding?: AutopilotHoldReason } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oide-prewarm-'));
  dirs.push(root);
  const worktrees = join(root, 'worktrees');
  const projectPath = join(root, 'repo');
  mkdirSync(projectPath);
  const state = { trusted: true, open: true, size: opts.size ?? 2, eligible: opts.eligible ?? 3, paused: false, holding: opts.holding as AutopilotHoldReason | undefined, slots: opts.slots ?? 2, cpu: 0.1 as number | undefined, main: 'k1', refreshError: undefined as Error | undefined, unreadable: false, onRefresh: undefined as (() => void) | undefined };
  const store = new Map<string, string>();
  const setups: Setup[] = [];
  const events: string[] = [];
  const statuses: string[] = [];
  const dropped: string[] = [];
  const flush = async () => void (await vi.advanceTimersByTimeAsync(0));
  let n = 0;
  const mainNeeds = async () => {
    if (state.unreadable) throw new Error('git failed');
    return state.main || undefined;
  };
  const start = () => {
    const pool: WorktreePool = new WorktreePool({
      kv: { get: (k) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined), set: (k, v) => void store.set(k, JSON.stringify(v)), delete: (k) => store.delete(k) },
      worktrees: {
        root: () => worktrees,
        list: async () => [],
        recycle: async () => {},
        adopt: async (o) => ({ path: o.path, branch: `oide/${o.agentSlug}`, slug: o.agentSlug, baseRef: 'main', baseSha: 'abc' }),
        prepare: async (_o, onPath) => {
          const path = join(worktrees, `ready-${++n}`);
          onPath?.(path);
          mkdirSync(path, { recursive: true });
          return path;
        },
        refresh: async () => {
          if (state.refreshError) throw state.refreshError;
          state.onRefresh?.();
        },
      },
      settings: () => ({ agents: { worktreeLocation: 'app-data', worktrees: { pool: { p1: state.size } } } }) as unknown as Settings,
      project: () => (state.open ? { path: projectPath, trusted: state.trusted } : undefined),
      afterPushes: (_id, fn) => fn(),
      drop: async (_p, path) => void (dropped.push(path), rmSync(path, { recursive: true, force: true })),
      // Like runShellCommand: an abort ends it, as a failure.
      setup: (_id, path, signal) =>
        new Promise((resolve) => {
          const key = state.main;
          signal.addEventListener('abort', () => resolve({ ok: false }));
          setups.push({ path, signal, end: async (ok) => (resolve({ ok, ...(key ? { key } : {}) }), await flush()) });
        }),
      mainNeeds,
      track: (e, prewarmed) => void events.push(prewarmed ? `${e} prewarmed` : e),
      onChange: (s: ReadyWorktrees) => {
        statuses.push(`${s.ready}${s.preparing ? ' +' : ''}`);
        prewarmer.poke();
      },
    });
    const prewarmer = new WorktreePrewarmer({
      pool,
      projects: () => (state.open ? [{ id: 'p1', path: projectPath, trusted: state.trusted }] : []),
      autopilot: async () => ({ paused: state.paused, boards: [{ boardId: 'b1', projectId: 'p1', enabled: true, eligible: state.eligible, ...(state.holding ? { holding: state.holding } : {}), waiting: 0, unapproved: 0, running: 0, startsToday: 0 } as AutopilotBoardStatus, { boardId: 'b2', projectId: 'other', enabled: true, eligible: 9 } as AutopilotBoardStatus] }),
      freeSlots: () => state.slots,
      setupKey: mainNeeds,
      cpuLoad: () => state.cpu,
    });
    open.push(prewarmer);
    pool.restore();
    prewarmer.start();
    return { pool, prewarmer };
  };
  const app = start();
  const take = (pool = app.pool) => pool.take({ projectId: 'p1', projectPath, agentSlug: 'next', base: 'main' });
  return { ...app, state, store, setups, events, statuses, dropped, start, take, projectPath, worktrees };
}
const soon = (ms = 1_000) => vi.advanceTimersByTimeAsync(ms);

describe('pre-warming', () => {
  it('3 eligible cards, 2 free slots, an empty pool of 2: two are prepared one after another, and the next start takes one', async () => {
    const h = harness();
    await soon();
    expect(h.setups).toHaveLength(1);
    expect(h.pool.status('p1')).toEqual({ projectId: 'p1', ready: 0, preparing: true });
    // One at a time, and one in preparation is nobody's.
    await soon(5 * 60_000);
    expect(h.setups).toHaveLength(1);
    expect(await h.take()).toBeUndefined();

    await h.setups[0]!.end(true);
    expect(h.pool.ready('p1')).toMatchObject([{ path: h.setups[0]!.path, setupKey: 'k1' }]);
    await soon();
    expect(h.setups).toHaveLength(2);
    expect(h.setups[1]!.path).not.toBe(h.setups[0]!.path);
    await h.setups[1]!.end(true);
    await soon(5 * 60_000);
    // Full: no third.
    expect(h.setups).toHaveLength(2);
    expect(h.pool.status('p1')).toEqual({ projectId: 'p1', ready: 2, preparing: false });
    expect(h.statuses.at(-1)).toBe('2');

    // Autopilot starts two cards: one card is left, so one ready worktree is enough.
    h.state.slots = 0;
    h.state.eligible = 1;
    expect((await h.take())?.path).toBe(h.setups[0]!.path);
    await soon(5 * 60_000);
    expect(h.setups).toHaveLength(2);
    expect(h.events).toEqual(['prepared', 'prepared', 'reused prewarmed']);
  });

  it.each([
    ['the CPU is above the threshold', { cpu: 0.9 }],
    ['the CPU load is not known', { cpu: undefined }],
    ['the project is not trusted', { trusted: false }],
    ['the pool is at 0', { size: 0 }],
    ['no card is eligible', { eligible: 0 }],
    ['no slot is free on a board held by another reason', { slots: 0, holding: 'review_wip' }],
    ['Autopilot is paused', { paused: true }],
    ['Autopilot is paused, with every slot taken', { paused: true, slots: 0, holding: 'no_slot' }],
    ['the board holds on paused', { holding: 'paused' }],
    ['the project has nothing to install', { main: '' }],
  ])('prepares nothing while %s', async (_why, off) => {
    const h = harness();
    Object.assign(h.state, off);
    await soon(10 * 60_000);
    expect(h.setups).toEqual([]);
    expect(existsSync(h.worktrees)).toBe(false);
    // Over: it starts with the next look.
    Object.assign(h.state, { cpu: 0.1, trusted: true, size: 2, eligible: 3, slots: 2, paused: false, holding: undefined, main: 'k1' });
    await soon(61_000);
    expect(h.setups).toHaveLength(1);
  });

  it('Max running 1, its one slot taken, two eligible cards on a board that holds on no_slot, Keep up to 2: both are prepared', async () => {
    const h = harness({ slots: 0, eligible: 2, holding: 'no_slot' });
    await soon();
    expect(h.setups).toHaveLength(1);
    await h.setups[0]!.end(true);
    await soon();
    expect(h.setups).toHaveLength(2);
    await h.setups[1]!.end(true);
    await soon(5 * 60_000);
    // Never more than Keep up to N, though more cards wait.
    h.state.eligible = 5;
    h.prewarmer.poke();
    await soon(5 * 60_000);
    expect(h.setups).toHaveLength(2);
    expect(h.pool.status('p1')).toEqual({ projectId: 'p1', ready: 2, preparing: false });
    // The builder ends its turn: the card Autopilot starts takes a ready one.
    expect((await h.take())?.path).toBe(h.setups[0]!.path);
    expect(h.events).toEqual(['prepared', 'prepared', 'reused prewarmed']);
  });

  it('every slot taken on a no_slot board: a busy machine still stops the preparation, and it waits before going on', async () => {
    const h = harness({ slots: 0, holding: 'no_slot' });
    await soon();
    expect(h.setups).toHaveLength(1);
    h.state.cpu = 0.95;
    await soon(5_000);
    expect(h.setups[0]!.signal.aborted).toBe(true);
    h.state.cpu = 0.1;
    await soon(PREWARM_WAIT_MS - 20_000);
    expect(h.setups).toHaveLength(1);
    await soon(2 * 60_000);
    expect(h.setups).toHaveLength(2);
    expect(h.events).toEqual(['prepare_stopped']);
  });

  it.each(['main_failing', 'review_wip', 'daily_cap', 'usage_ceiling', 'rate_limited', 'signed_out', 'untrusted'] as const)(
    'a board held by %s wants no more ready worktrees than there are free slots',
    async (holding) => {
      const h = harness({ slots: 1, eligible: 3, holding });
      await soon();
      await h.setups[0]!.end(true);
      await soon(5 * 60_000);
      expect(h.setups).toHaveLength(1);
      expect(h.pool.ready('p1')).toHaveLength(1);
    },
  );

  it('wanted: no_slot and unheld boards count every eligible card, other holds only up to the free slots', () => {
    const b = (holding: AutopilotHoldReason | undefined, eligible: number, extra: Partial<AutopilotBoardStatus> = {}) => ({ projectId: 'p1', enabled: true, eligible, ...(holding ? { holding } : {}), ...extra });
    expect(wanted([b('no_slot', 2)], 'p1', 0)).toBe(2);
    // A slot kept free for work being verified (gate_reserve) counts like no_slot.
    expect(wanted([b('gate_reserve', 2)], 'p1', 0)).toBe(2);
    expect(wanted([b(undefined, 2)], 'p1', 0)).toBe(2);
    expect(wanted([b('review_wip', 3)], 'p1', 1)).toBe(1);
    expect(wanted([b('review_wip', 3)], 'p1', -2)).toBe(0);
    expect(wanted([b('paused', 3)], 'p1', 3)).toBe(0);
    expect(wanted([b('no_slot', 2), b('daily_cap', 4), b('main_failing', 4)], 'p1', 1)).toBe(3);
    expect(wanted([b('no_slot', 2, { enabled: false }), b('no_slot', 2, { projectId: 'other' })], 'p1', 3)).toBe(0);
  });

  it('a machine that gets busy stops it at once; it goes on in the same folder later, with a longer wait each time', async () => {
    const h = harness();
    await soon();
    h.state.cpu = 0.95;
    await soon(5_000);
    expect(h.setups[0]!.signal.aborted).toBe(true);
    expect(h.pool.ready('p1')).toEqual([]);
    expect(h.pool.status('p1').preparing).toBe(false);
    expect(h.dropped).toEqual([]);

    h.state.cpu = 0.1;
    await soon(PREWARM_WAIT_MS - 20_000);
    expect(h.setups).toHaveLength(1);
    await soon(2 * 60_000);
    expect(h.setups).toHaveLength(2);
    expect(h.setups[1]!.path).toBe(h.setups[0]!.path);
    h.state.cpu = 0.95;
    await soon(5_000);
    h.state.cpu = 0.1;
    await soon(PREWARM_WAIT_MS * 2 - 20_000);
    expect(h.setups).toHaveLength(2);
    await soon(2 * 60_000);
    expect(h.setups).toHaveLength(3);
    await h.setups[2]!.end(true);
    expect(h.pool.ready('p1').map((e) => e.path)).toEqual([h.setups[0]!.path]);
    expect(h.events).toEqual(['prepare_stopped', 'prepare_stopped', 'prepared']);
  });

  it.each([
    ['the pool is turned off', (h: ReturnType<typeof harness>) => void (h.state.size = 0)],
    ['the project loses its trust', (h: ReturnType<typeof harness>) => void (h.state.trusted = false)],
  ])('stops at once, and deletes the folder, when %s', async (_why, change) => {
    const h = harness();
    await soon();
    change(h);
    // What core.ts does on a settings or trust change.
    h.pool.trim();
    h.prewarmer.poke();
    expect(h.setups[0]!.signal.aborted).toBe(true);
    await soon();
    expect(h.dropped).toEqual([h.setups[0]!.path]);
    expect(h.pool.paths('p1')).toEqual([]);
  });

  it('a project that is removed: stopped and deleted, and none is started while the removal runs', async () => {
    const h = harness();
    await soon();
    const gone = h.prewarmer.stopProject('p1').then(() => h.pool.removeProject('p1'));
    expect(h.setups[0]!.signal.aborted).toBe(true);
    await soon();
    await gone;
    expect(h.dropped).toEqual([h.setups[0]!.path]);
    // Still on the project list until its agents are gone.
    await soon(5 * 60_000);
    expect(h.setups).toHaveLength(1);
    expect(h.pool.paths('p1')).toEqual([]);
  });

  it('a lockfile change on main refreshes the ready worktrees one by one, whatever Autopilot has to start', async () => {
    const h = harness();
    await soon();
    await h.setups[0]!.end(true);
    await soon();
    await h.setups[1]!.end(true);
    h.state.eligible = 0;
    h.state.main = 'k2';
    h.prewarmer.poke();
    await soon();
    expect(h.setups).toHaveLength(3);
    // The one being refreshed is not handed out; the other still is.
    expect(h.pool.ready('p1').map((e) => e.path)).toEqual([h.setups[1]!.path]);
    await h.setups[2]!.end(true);
    await soon();
    await h.setups[3]!.end(true);
    await soon(5 * 60_000);
    expect(h.setups.slice(2).map((s) => s.path)).toEqual(h.setups.slice(0, 2).map((s) => s.path));
    expect(h.pool.ready('p1').map((e) => e.setupKey)).toEqual(['k2', 'k2']);
    expect(h.setups).toHaveLength(4);
    expect(h.events.slice(2)).toEqual(['refreshed', 'refreshed']);
  });

  it('main has no lockfile any more: ready worktrees with its dependencies are deleted, also on a busy machine', async () => {
    const h = harness();
    await soon();
    await h.setups[0]!.end(true);
    await soon();
    await h.setups[1]!.end(true);
    // One an agent left for which nothing was installed: nothing in it to take out.
    h.state.size = 3;
    h.state.eligible = 0;
    h.pool.noteSetup('bare', 'done');
    const bare = join(h.worktrees, 'bare');
    mkdirSync(bare, { recursive: true });
    expect(await h.pool.put({ agentId: 'bare', projectId: 'p1', path: bare, discarded: false })).toBe(true);

    // Not known is not nothing.
    h.state.cpu = 0.95;
    h.state.main = '';
    h.state.unreadable = true;
    await soon(5 * 60_000);
    expect(h.dropped).toEqual([]);
    expect(h.pool.ready('p1')).toHaveLength(3);

    h.state.unreadable = false;
    await soon(61_000);
    expect(h.dropped).toEqual(h.setups.map((s) => s.path));
    expect(h.pool.ready('p1').map((e) => e.path)).toEqual([bare]);
    expect(h.setups).toHaveLength(2);
  });

  it('main lost its lockfile just before an agent starts: it does not get the old dependencies', async () => {
    const h = harness({ size: 1 });
    await soon();
    await h.setups[0]!.end(true);
    h.state.main = '';
    expect(await h.take()).toBeUndefined();
    await h.pool.idle();
    expect(h.dropped).toEqual([h.setups[0]!.path]);
  });

  it('main loses its lockfile during a refresh: the worktree is deleted, not kept as if nothing were in it', async () => {
    const h = harness({ size: 1 });
    await soon();
    await h.setups[0]!.end(true);
    h.state.main = 'k2';
    // The look saw k2; by the checkout main has none.
    h.state.onRefresh = () => void (h.state.main = '');
    h.prewarmer.poke();
    await soon();
    await h.setups[1]!.end(true);
    expect(h.pool.ready('p1')).toEqual([]);
    expect(h.dropped).toEqual([h.setups[0]!.path]);
  });

  it('a refresh stopped half way goes when a finished agent’s worktree fills the pool', async () => {
    const h = harness();
    await soon();
    await h.setups[0]!.end(true);
    await soon();
    await h.setups[1]!.end(true);
    h.state.main = 'k2';
    await soon(61_000);
    h.state.cpu = 0.95;
    await soon(5_000);
    expect(h.pool.paths('p1')).toHaveLength(2);
    expect(h.pool.ready('p1')).toHaveLength(1);
    const done = join(h.worktrees, 'done');
    mkdirSync(done, { recursive: true });
    expect(await h.pool.put({ agentId: 'a', projectId: 'p1', path: done, discarded: false })).toBe(true);
    await h.pool.idle();
    expect(h.dropped).toEqual([h.setups[2]!.path]);
    expect(h.pool.paths('p1')).toEqual([h.setups[1]!.path, done]);
  });

  it('main moves again during a refresh: the worktree is refreshed once more', async () => {
    const h = harness({ size: 1 });
    await soon();
    h.state.main = 'k2';
    await h.setups[0]!.end(true);
    expect(h.pool.ready('p1')).toMatchObject([{ setupKey: 'k1' }]);
    await soon();
    await h.setups[1]!.end(true);
    expect(h.pool.ready('p1')).toMatchObject([{ setupKey: 'k2' }]);
  });

  it('one that cannot be refreshed is deleted; one a person checked a branch out in is left alone', async () => {
    const h = harness({ size: 1 });
    await soon();
    await h.setups[0]!.end(true);
    h.state.eligible = 0;
    h.state.main = 'k2';
    await soon(61_000);
    await h.setups[1]!.end(false);
    await soon();
    expect(h.dropped).toEqual([h.setups[0]!.path]);

    h.state.eligible = 1;
    await soon(5 * 60_000);
    await h.setups[2]!.end(true);
    h.state.main = 'k3';
    h.state.refreshError = new WorktreeInUseError('in use');
    h.state.eligible = 0;
    await soon(61_000);
    expect(h.pool.paths('p1')).toEqual([]);
    expect(h.dropped).toHaveLength(1);
    expect(existsSync(h.setups[2]!.path)).toBe(true);
  });

  it('a setup that fails is not tried again in a loop, but at once when main changes what it installs', async () => {
    const h = harness();
    await soon();
    await h.setups[0]!.end(false);
    expect(h.dropped).toEqual([h.setups[0]!.path]);
    await soon(PREWARM_WAIT_MS - 5_000);
    expect(h.setups).toHaveLength(1);
    await soon(65_000);
    expect(h.setups).toHaveLength(2);
    await h.setups[1]!.end(false);
    h.state.main = 'k2';
    h.prewarmer.poke();
    await soon();
    expect(h.setups).toHaveLength(3);
    expect(h.events).toEqual(['prepare_failed', 'prepare_failed']);
  });

  it('quitting during preparation leaves no half-made worktree in the pool after the next start', async () => {
    const h = harness({ size: 1 });
    await soon();
    await h.prewarmer.dispose();
    expect(h.setups[0]!.signal.aborted).toBe(true);
    // Not deleted at quit (a big folder would hold it up), and known to be half made.
    expect(existsSync(h.setups[0]!.path)).toBe(true);
    h.state.eligible = 0;
    const next = h.start();
    expect(next.pool.ready('p1')).toEqual([]);
    await next.pool.idle();
    expect(next.pool.paths('p1')).toEqual([]);
    expect(existsSync(h.setups[0]!.path)).toBe(false);
    expect(await h.take(next.pool)).toBeUndefined();
    expect(h.events).toEqual([]);
  });

  it('a kill during a refresh leaves it out of the pool too', async () => {
    const h = harness({ size: 1 });
    await soon();
    await h.setups[0]!.end(true);
    h.state.main = 'k2';
    h.prewarmer.poke();
    await soon();
    expect(h.setups).toHaveLength(2);
    // No dispose: the process was killed. Only what is stored counts.
    h.state.eligible = 0;
    const next = h.start();
    expect(next.pool.ready('p1')).toEqual([]);
    await next.pool.idle();
    expect(h.dropped).toEqual([h.setups[0]!.path]);
  });

  it('a finished agent’s worktree that fills the pool meanwhile wins over the one being prepared', async () => {
    const h = harness({ size: 1 });
    await soon();
    const done = join(h.worktrees, 'done');
    mkdirSync(done, { recursive: true });
    expect(await h.pool.put({ agentId: 'a', projectId: 'p1', path: done, discarded: false })).toBe(true);
    expect(h.setups[0]!.signal.aborted).toBe(true);
    await soon();
    expect(h.pool.paths('p1')).toEqual([done]);
    // Its setup key is not known: brought to main's dependencies.
    expect(h.setups[1]).toMatchObject({ path: done });
  });
});
