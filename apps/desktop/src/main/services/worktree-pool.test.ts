import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorktreeInUseError } from '@oide/git';
import { WORKTREE_POOL_DEFAULT, WORKTREE_POOL_MAX, worktreePoolOf, type Settings } from '@oide/protocol';
import { WorktreePool, isBuilder } from './worktree-pool.js';

/** The pool's own rules, on fake git (real repositories: packages/git recycle.test.ts, test/integration/warm-worktrees.test.ts). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function harness(opts: { size?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oide-pool-'));
  dirs.push(root);
  const state = { trusted: true, open: true, size: opts.size ?? 2, branch: undefined as string | undefined, adoptError: undefined as Error | undefined, recycle: async () => {} };
  const store = new Map<string, string>();
  const dropped: string[] = [];
  const events: string[] = [];
  const worktrees = join(root, 'worktrees');
  const projectPath = join(root, 'repo');
  mkdirSync(projectPath);
  let now = 0;
  const make = () =>
    new WorktreePool({
      kv: { get: (k) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined), set: (k, v) => void store.set(k, JSON.stringify(v)), delete: (k) => store.delete(k) },
      worktrees: {
        root: () => worktrees,
        list: async () => [...dirsOf].map((path) => ({ path, detached: !state.branch, ...(state.branch ? { branch: state.branch } : {}), bare: false, locked: false, prunable: false, main: false })),
        recycle: () => state.recycle(),
        adopt: async (o) => {
          if (state.adoptError) throw state.adoptError;
          return { path: o.path, branch: `oide/${o.agentSlug}`, slug: o.agentSlug, baseRef: 'main', baseSha: 'abc' };
        },
        // Pre-warming: worktree-prewarm.test.ts.
        prepare: async () => '',
        refresh: async () => {},
      },
      settings: () => ({ agents: { worktreeLocation: 'app-data', worktrees: { pool: { p1: state.size } } } }) as unknown as Settings,
      project: () => (state.open ? { path: projectPath, trusted: state.trusted } : undefined),
      afterPushes: (_id, fn) => fn(),
      drop: async (_p, path, deleteBranch) => void (dropped.push(deleteBranch ? `${path} + branch` : path), rmSync(path, { recursive: true, force: true })),
      setup: async () => ({ ok: true }),
      mainNeeds: async () => 'k1',
      track: (e) => void events.push(e),
      now: () => ++now,
    });
  const dirsOf = new Set<string>();
  const folder = (name: string) => {
    const p = join(worktrees, name);
    mkdirSync(p, { recursive: true });
    dirsOf.add(p);
    return p;
  };
  const pool = make();
  pool.restore();
  const put = (name: string, on = pool) => on.put({ agentId: name, projectId: 'p1', path: folder(name), discarded: false });
  const take = (on = pool) => on.take({ projectId: 'p1', projectPath, agentSlug: 'next', base: 'main' });
  return { state, store, dropped, events, pool, make, folder, put, take, projectPath, root };
}

describe('worktreePoolOf', () => {
  it('is the default unless set, kept between 0 and the most', () => {
    const s = (pool?: Record<string, number>) => ({ agents: { worktrees: { ...(pool ? { pool } : {}) } } });
    expect([worktreePoolOf(s(), 'p'), worktreePoolOf({ agents: {} }, 'p'), worktreePoolOf(s({ p: 0 }), 'p'), worktreePoolOf(s({ p: 99 }), 'p')]).toEqual([WORKTREE_POOL_DEFAULT, WORKTREE_POOL_DEFAULT, 0, WORKTREE_POOL_MAX]);
  });
});

describe('WorktreePool', () => {
  it('takes the oldest first, and only as many go in as the project keeps, also when they arrive together', async () => {
    const h = harness();
    expect((await Promise.all([h.put('a'), h.put('b'), h.put('c')])).sort()).toEqual([false, true, true]);
    expect((await h.take())?.path).toBe(join(h.root, 'worktrees', 'a'));
    expect((await h.take())?.path).toBe(join(h.root, 'worktrees', 'b'));
    expect(await h.take()).toBeUndefined();
    expect(h.events).toEqual(['kept', 'kept', 'reused', 'reused']);
  });

  it('two agents starting at once never get the same folder', async () => {
    const h = harness();
    await h.put('a');
    await h.put('b');
    const [x, y, z] = await Promise.all([h.take(), h.take(), h.take()]);
    expect(new Set([x!.path, y!.path]).size).toBe(2);
    expect(z).toBeUndefined();
  });

  it('never keeps one after a failed or unfinished setup, one outside its worktree folder, or the project folder', async () => {
    const h = harness();
    h.pool.noteSetup('failed', 'failed');
    h.pool.noteSetup('cut', 'running');
    h.pool.noteSetup('fine', 'done', 'pnpm install|abc');
    expect([await h.put('failed'), await h.put('cut'), await h.put('fine')]).toEqual([false, false, true]);
    expect(h.pool.ready('p1')).toMatchObject([{ setupKey: 'pnpm install|abc' }]);
    // The agent's note went with its worktree.
    expect(h.store.has('worktreeSetup:fine')).toBe(false);
    const elsewhere = join(h.root, 'base-checks', 'x');
    mkdirSync(elsewhere, { recursive: true });
    expect(await h.pool.put({ agentId: 'x', projectId: 'p1', path: elsewhere, discarded: false })).toBe(false);
    expect(await h.pool.put({ agentId: 'x', projectId: 'p1', path: h.projectPath, discarded: false })).toBe(false);
  });

  it('what git cannot empty is left to the caller to delete', async () => {
    const h = harness();
    h.state.recycle = () => Promise.reject(new Error('locked'));
    expect(await h.put('a')).toBe(false);
    expect(h.pool.paths('p1')).toEqual([]);
    expect(h.events).toEqual(['keep_failed']);
  });

  it('counts a folder being emptied as its own, and lets it go when the pool was turned off meanwhile', async () => {
    const h = harness();
    let go = () => {};
    h.state.recycle = () => new Promise<void>((r) => (go = r));
    const run = h.put('a');
    expect(h.pool.paths('p1')).toHaveLength(1);
    expect(h.pool.ready('p1')).toEqual([]);
    h.state.size = 0;
    go();
    expect(await run).toBe(false);
    expect(h.pool.paths('p1')).toEqual([]);
  });

  it('one that cannot be used is deleted; one a person checked a branch out in is left alone', async () => {
    const h = harness();
    await h.put('a');
    h.state.adoptError = new Error('git refuses');
    expect(await h.take()).toBeUndefined();
    await h.pool.idle();
    expect(h.dropped).toEqual([join(h.root, 'worktrees', 'a')]);

    await h.put('b');
    h.state.adoptError = new WorktreeInUseError('in use');
    expect(await h.take()).toBeUndefined();
    await h.put('c');
    h.state.branch = 'mine';
    h.state.size = 0;
    h.pool.trim();
    await h.pool.idle();
    expect(h.dropped).toHaveLength(1);
    // Not the pool's any more: they show under Agent branches and worktrees.
    expect(h.pool.paths('p1')).toEqual([]);
  });

  it('a folder an agent’s setup failed in is deleted with the branch made there, also after a quit in the middle', async () => {
    const h = harness();
    await h.put('a');
    const wt = (await h.take())!;
    h.state.branch = wt.branch;
    h.pool.reject({ projectId: 'p1', projectPath: h.projectPath, path: wt.path, branch: wt.branch });
    expect(h.pool.ready('p1')).toEqual([]);
    expect(h.pool.paths('p1')).toEqual([wt.path]);
    const next = h.make();
    await h.pool.idle();
    expect(h.dropped).toEqual([`${wt.path} + branch`]);
    expect(h.events.at(-1)).toBe('reuse_failed');
    h.folder('a');
    next.restore();
    await next.idle();
    expect(h.dropped).toHaveLength(2);
  });

  it('a throwaway agent leaves none, also after a restart and whatever its setup says', async () => {
    const h = harness();
    h.pool.markThrowaway('r');
    h.pool.noteSetup('r', 'done', 'pnpm install|abc');
    const next = h.make();
    next.restore();
    expect(next.isThrowaway('r')).toBe(true);
    expect(await h.put('r', next)).toBe(false);
    next.forgetAgent('r');
    expect(next.isThrowaway('r')).toBe(false);
  });

  it('a restart keeps them, drops folders that are gone, and finishes a delete it was in the middle of', async () => {
    const h = harness({ size: 3 });
    for (const n of ['a', 'b', 'c']) await h.put(n);
    rmSync(join(h.root, 'worktrees', 'a'), { recursive: true });
    const saved = JSON.parse(h.store.get('worktreePool')!) as Array<{ path: string; leaving?: true }>;
    saved[1]!.leaving = true;
    h.store.set('worktreePool', JSON.stringify([...saved, { broken: 1 }]));
    const next = h.make();
    // Before the projects are read again, a settings change deletes nothing.
    h.state.open = false;
    next.trim();
    h.state.open = true;
    next.restore();
    await next.idle();
    expect(next.ready('p1').map((e) => e.path)).toEqual([join(h.root, 'worktrees', 'c')]);
    expect(h.dropped).toEqual([join(h.root, 'worktrees', 'b')]);
  });

  it('a delete that ends after the store closed writes nothing, and the next start ends it', async () => {
    const h = harness();
    await h.put('a');
    h.state.size = 0;
    h.pool.trim();
    const stored = h.store.get('worktreePool');
    expect(JSON.parse(stored!)).toMatchObject([{ leaving: true }]);
    h.pool.close();
    await h.pool.idle();
    expect(h.store.get('worktreePool')).toBe(stored);
    const next = h.make();
    next.restore();
    await next.idle();
    expect(next.paths('p1')).toEqual([]);
  });

  it('a project no longer trusted takes none, leaves none and keeps none', async () => {
    const h = harness();
    await h.put('a');
    h.state.trusted = false;
    expect(await h.take()).toBeUndefined();
    expect(await h.put('b')).toBe(false);
    h.pool.trim();
    await h.pool.idle();
    expect(h.pool.paths('p1')).toEqual([]);
    expect(h.dropped).toEqual([join(h.root, 'worktrees', 'a')]);
  });
});

describe('isBuilder', () => {
  it('is an agent with a worktree of its own for its own work', () => {
    expect(isBuilder({ workIn: 'worktree-from-main' })).toBe(true);
    expect(isBuilder({ workIn: 'worktree-from-current' })).toBe(true);
    expect(isBuilder({ workIn: 'project-folder' })).toBe(false);
    expect(isBuilder({ workIn: 'artifact-folder', artifactId: 'x' })).toBe(false);
    expect(isBuilder({ workIn: 'worktree-from-main', reviewOf: 'a' })).toBe(false);
  });
});
