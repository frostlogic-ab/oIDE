import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GhCli, WorktreeManager, removeTree, worktreeFingerprint } from '@oide/git';
import type { AgentPrInfo, AgentSummary, UserMessage } from '@oide/protocol';
import { CleanupQueue, CleanupScheduler } from '../reliability/cleanup-queue.js';
import { WatcherLostError } from '../watcher/watcher-process.js';
import { FOCUS_FETCH_MS, GitService, MAX_AUTO_FIXES, WATCH_RETRY_MAX_MS, WATCH_RETRY_MS, WATCH_STABLE_MS, ciNotRunComment, ciOnlyNotRun, type WatchFn } from './git.js';

/**
 * Shutdown must not leave git running against a worktree: on Windows an in-flight `git diff`
 * keeps the folder locked, so removing it right after shutdown failed (integration cleanup).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function service(opts: { gh?: GhCli; gitState?: () => Promise<string | undefined>; diffStat?: (path: string, base: string) => Promise<{ files: number; additions: number; deletions: number }>; watch?: ConstructorParameters<typeof GitService>[0]['watch'] } = {}) {
  const wt = mkdtempSync(join(tmpdir(), 'oide-git-svc-'));
  dirs.push(wt);
  const agent = { id: 'a1', projectId: 'p1', worktreePath: wt, baseRef: 'HEAD' } as unknown as AgentSummary;
  const diffs: unknown[] = [];
  const changed: string[] = [];
  const svc = new GitService({
    ctx: { log: { debug: () => {}, warn: () => {}, error: () => {} }, emit: (_e: string, p: { projectId: string }) => (changed.push(p.projectId), true) } as never,
    store: {} as never,
    settings: {} as never,
    worktrees: {} as never,
    projects: {} as never,
    agents: { list: () => [agent], get: () => agent, setDiff: (_id, d) => void (diffs.push(d), (agent.diff = d)) },
    archiveMerged: async () => {},
    removeWorktreeOf: async () => false,
    watch: opts.watch,
    diffStat: opts.diffStat as never,
    gitState: (opts.gitState ?? (async () => 'state')) as never,
    debounceMs: 0,
    ...(opts.gh ? { gh: opts.gh } : {}),
  });
  return { svc, wt, diffs, changed };
}

describe('git.prAvailable without a project', () => {
  it('trusts the last answer of gh, and with refresh asks gh itself', async () => {
    let signedIn = false;
    const run = async (args: string[]) => ({ code: args[0] === 'auth' && !signedIn ? 1 : 0, stdout: '', stderr: '' });
    const { svc } = service({ gh: new GhCli({ run }) });
    expect(await svc.prAvailable()).toMatchObject({ available: false, missing: 'gh' });
    signedIn = true;
    expect(await svc.prAvailable()).toMatchObject({ available: false });
    expect(await svc.prAvailable(undefined, true)).toEqual({ available: true });
  });
});

describe('GitService diff refresh notifications', () => {
  it('emits git.changed only when the counts or the git state moved', async () => {
    let stat = { files: 1, additions: 1, deletions: 0 };
    let state = 'head1';
    const { svc, wt, changed } = service({ diffStat: async () => stat, gitState: async () => state, watch: async () => ({ unsubscribe: async () => {} }) });
    svc.watch(wt, 'p1'); // a watched checkout: its own throttled events cover same-count edits
    await svc.refreshDiff('a1'); // first counts
    expect(changed).toHaveLength(1);
    await svc.refreshDiff('a1'); // a Read/Grep: nothing moved
    await svc.refreshDiff('a1');
    expect(changed).toHaveLength(1);
    stat = { files: 2, additions: 3, deletions: 0 };
    await svc.refreshDiff('a1'); // an edit
    expect(changed).toHaveLength(2);
    state = 'head2'; // a commit that leaves the counts alone
    await svc.refreshDiff('a1');
    expect(changed).toHaveLength(3);
    await svc.refreshDiff('a1');
    expect(changed).toHaveLength(3);
    await svc.dispose();
  });

  it('notifies every time for a worktree no watcher covers (untrusted project)', async () => {
    const { svc, changed } = service({ diffStat: async () => ({ files: 1, additions: 1, deletions: 0 }), gitState: async () => 'head1' });
    await svc.refreshDiff('a1');
    await svc.refreshDiff('a1');
    expect(changed).toHaveLength(2);
    await svc.dispose();
  });

  it('notifies every time when the git state cannot be read', async () => {
    const { svc, wt, changed } = service({ diffStat: async () => ({ files: 1, additions: 1, deletions: 0 }), gitState: async () => undefined, watch: async () => ({ unsubscribe: async () => {} }) });
    svc.watch(wt, 'p1');
    await svc.refreshDiff('a1');
    await svc.refreshDiff('a1');
    expect(changed).toHaveLength(2);
    await svc.dispose();
  });

  it('a watcher that failed to start does not count as watching: every refresh notifies', async () => {
    let reads = 0;
    const { svc, wt, changed } = service({
      diffStat: async () => ({ files: 1, additions: 1, deletions: 0 }),
      gitState: async () => (reads++, 'head1'),
      watch: async () => {
        throw new Error('ENOSPC');
      },
    });
    svc.watch(wt, 'p1');
    await new Promise((r) => setTimeout(r, 0));
    expect(svc.isWatching(wt)).toBe(false);
    await svc.refreshDiff('a1');
    await svc.refreshDiff('a1');
    expect(changed).toHaveLength(2);
    expect(reads).toBe(0); // unwatched: the git state is not read at all
    await svc.dispose();
  });
});

describe('GitService.onCheckoutChange', () => {
  it('passes the paths the watcher reported, and still refreshes the diff and emits git.changed', async () => {
    let fire: (paths: string[] | null) => void = () => {};
    const { svc, wt, diffs, changed } = service({
      diffStat: async () => ({ files: 1, additions: 1, deletions: 0 }),
      watch: async (_dir, onChange) => {
        fire = onChange;
        return { unsubscribe: async () => {} };
      },
    });
    const seen: unknown[] = [];
    svc.onCheckoutChange((...a) => void seen.push(a));
    svc.watch(wt, 'p1');
    fire([join(wt, 'a.ts')]);
    fire(null);
    expect(seen).toEqual([
      [wt, 'p1', [join(wt, 'a.ts')]],
      [wt, 'p1', null],
    ]);
    await vi.waitFor(() => expect(diffs).toHaveLength(1));
    await vi.waitFor(() => expect(changed.length).toBeGreaterThan(0));
    await svc.dispose();
  });
});

describe('GitService: a running watcher that reports an error', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A fake `watch` that records every subscription; `start` can hold or refuse one. */
  function watched(start: (n: number) => Promise<void> = async () => {}) {
    const subs: { dir: string; at: number; change: (paths: string[] | null) => void; fail: () => void; open: boolean }[] = [];
    const watch: WatchFn = async (dir, onChange, onError) => {
      const sub = { dir, at: Date.now(), change: onChange, fail: () => onError(new Error('Buffer overflow')), open: false };
      subs.push(sub);
      await start(subs.length);
      sub.open = true;
      return { unsubscribe: async () => void (sub.open = false) };
    };
    const s = service({ diffStat: async () => ({ files: 1, additions: 1, deletions: 0 }), watch });
    const seen: (string[] | null)[] = [];
    s.svc.onCheckoutChange((_path, _projectId, paths) => void seen.push(paths));
    s.svc.watch(s.wt, 'p1');
    return { ...s, subs, seen, open: () => subs.filter((x) => x.open).length };
  }

  it('closes the dead one, watches the same checkout again, reports one change and hears later ones', async () => {
    const { svc, wt, subs, seen, changed, open } = watched();
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.isWatching(wt)).toBe(true);

    subs[0]!.fail();
    expect(svc.isWatching(wt)).toBe(false);
    expect(seen).toEqual([null]); // events were lost
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS - 1);
    expect(open()).toBe(0);
    expect(subs).toHaveLength(1);
    expect(svc.isWatching(wt)).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(subs.map((s) => s.dir)).toEqual([wt, wt]);
    expect(open()).toBe(1);
    expect(svc.isWatching(wt)).toBe(true);
    expect(seen).toEqual([null, null]); // what was missed meanwhile

    await vi.advanceTimersByTimeAsync(5000);
    changed.length = 0;
    subs[0]!.change([join(wt, 'late.ts')]); // the dead one no longer counts
    subs[0]!.fail();
    await vi.advanceTimersByTimeAsync(5000);
    expect(changed).toEqual([]);
    expect(subs).toHaveLength(2);
    subs[1]!.change([join(wt, 'a.ts')]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(changed).toContain('p1');
    expect(seen).toEqual([null, null, [join(wt, 'a.ts')]]);
    await svc.dispose();
    expect(open()).toBe(0);
  });

  it('a first subscribe that failed because the watcher process was lost is tried again after the wait, and reports one change', async () => {
    const { svc, wt, subs, seen, open } = watched(async (n) => {
      if (n === 1) throw new WatcherLostError('it exited');
    });
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS - 1);
    expect(svc.isWatching(wt)).toBe(false);
    expect(subs).toHaveLength(1);
    expect(seen).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(subs.map((s) => s.dir)).toEqual([wt, wt]);
    expect(svc.isWatching(wt)).toBe(true);
    expect(seen).toEqual([null]);
    subs[1]!.change([join(wt, 'a.ts')]);
    expect(seen).toEqual([null, [join(wt, 'a.ts')]]);
    await svc.dispose();
    expect(open()).toBe(0);
  });

  it('is not watching while the new subscription is still starting, and every diff refresh notifies', async () => {
    let up = () => {};
    const { svc, wt, subs, changed } = watched((n) => (n === 2 ? new Promise<void>((r) => (up = r)) : Promise.resolve()));
    await vi.advanceTimersByTimeAsync(0);
    subs[0]!.fail();
    await vi.advanceTimersByTimeAsync(5000);
    expect(subs).toHaveLength(2);
    expect(svc.isWatching(wt)).toBe(false);
    changed.length = 0;
    await svc.refreshDiff('a1');
    await svc.refreshDiff('a1');
    expect(changed).toHaveLength(2);
    up();
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.isWatching(wt)).toBe(true);
    await svc.dispose();
  });

  it('waits longer each time errors repeat, up to a limit, and starts over after a stable run', async () => {
    // Every other new subscription fails to start; the rest start and report an error at once.
    const { svc, subs, open } = watched(async (n) => {
      if (n > 1 && n % 2 === 0) throw new Error('ENOSPC');
    });
    await vi.advanceTimersByTimeAsync(0);
    const waits: number[] = [];
    for (let i = 0; i < 12; i++) {
      const last = subs.length;
      const at = Date.now();
      if (subs[last - 1]!.open) subs[last - 1]!.fail();
      await vi.advanceTimersToNextTimerAsync();
      while (subs.length === last) await vi.advanceTimersToNextTimerAsync();
      waits.push(subs[last]!.at - at);
    }
    expect(waits.slice(0, 4)).toEqual([1, 2, 4, 8].map((n) => n * WATCH_RETRY_MS));
    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(waits.at(-1)).toBe(WATCH_RETRY_MAX_MS);

    expect(open()).toBe(1);
    await vi.advanceTimersByTimeAsync(WATCH_STABLE_MS);
    const n = subs.length;
    subs[n - 1]!.fail();
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS);
    expect(subs).toHaveLength(n + 1);
    await svc.dispose();
    expect(open()).toBe(0);
  });

  it.each(['unwatch', 'unwatchProject', 'dispose'] as const)('%s during the wait cancels the retry', async (how) => {
    const { svc, wt, subs, open } = watched();
    await vi.advanceTimersByTimeAsync(0);
    subs[0]!.fail();
    await (how === 'unwatch' ? svc.unwatch(wt) : how === 'unwatchProject' ? svc.unwatchProject('p1') : svc.dispose());
    expect(open()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * WATCH_RETRY_MAX_MS);
    expect(subs).toHaveLength(1);
    expect(svc.isWatching(wt)).toBe(false);
    await svc.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unwatch while the new subscription is starting closes it', async () => {
    let up = () => {};
    const { svc, wt, subs, open } = watched((n) => (n === 2 ? new Promise<void>((r) => (up = r)) : Promise.resolve()));
    await vi.advanceTimersByTimeAsync(0);
    subs[0]!.fail();
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS);
    expect(subs).toHaveLength(2);
    const done = svc.unwatch(wt);
    up();
    await done;
    expect(open()).toBe(0);
    expect(svc.isWatching(wt)).toBe(false);
    await svc.dispose();
  });

  it('a second unwatch, and dispose, wait for the watcher an earlier one is still closing', async () => {
    let closed = () => {};
    const { svc, wt } = service({
      diffStat: async () => ({ files: 1, additions: 1, deletions: 0 }),
      watch: async () => ({ unsubscribe: () => new Promise<void>((r) => (closed = r)) }),
    });
    svc.watch(wt, 'p1');
    const done: string[] = [];
    void svc.unwatch(wt).then(() => done.push('first'));
    void svc.unwatch(wt).then(() => done.push('second'));
    const disposed = svc.dispose().then(() => done.push('dispose'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(svc.isWatching(wt)).toBe(false);
    expect(done).toEqual([]);
    closed();
    await disposed;
    expect(done.sort()).toEqual(['dispose', 'first', 'second']);
  });
});

describe('GitService shutdown', () => {
  it('dispose waits for an in-flight diff refresh and drops its result', async () => {
    let finished = false;
    const { svc, diffs } = service({
      diffStat: () =>
        new Promise((r) =>
          setTimeout(() => {
            finished = true;
            r({ files: 1, additions: 1, deletions: 0 });
          }, 150),
        ),
    });
    void svc.refreshDiff('a1');
    expect(svc.pendingWork).toBe(1);
    await svc.dispose();
    expect(finished).toBe(true);
    expect(svc.pendingWork).toBe(0);
    expect(diffs).toEqual([]); // closed: no summary update after shutdown
  });

  it('cancels debounced refreshes and refuses new ones after dispose', async () => {
    let calls = 0;
    const { svc } = service({ diffStat: async () => (calls++, { files: 0, additions: 0, deletions: 0 }) });
    svc.scheduleDiff('a1', 50);
    await svc.dispose();
    svc.scheduleDiff('a1', 0);
    await svc.refreshDiff('a1');
    await new Promise((r) => setTimeout(r, 80));
    expect(calls).toBe(0);
  });

  it('closes watchers (including ones still subscribing) before dispose resolves', async () => {
    let unsubscribed = 0;
    const { svc, wt } = service({
      diffStat: async () => ({ files: 0, additions: 0, deletions: 0 }),
      watch: () => new Promise((r) => setTimeout(() => r({ unsubscribe: async () => void unsubscribed++ }), 50)),
    });
    svc.watch(wt, 'p1');
    await svc.dispose();
    expect(unsubscribed).toBe(1);
  });

  it('gives up waiting after disposeWaitMs', async () => {
    const { svc } = service({ diffStat: () => new Promise(() => {}) });
    (svc as unknown as { o: { disposeWaitMs: number } }).o.disposeWaitMs = 50;
    void svc.refreshDiff('a1');
    const t = Date.now();
    await svc.dispose();
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe('GitService diff refresh', () => {
  it('keeps the newest counts when an older refresh finishes last', async () => {
    const answers = [
      { ms: 120, stat: { files: 1, additions: 1, deletions: 0 } }, // started first, slow
      { ms: 10, stat: { files: 2, additions: 2, deletions: 0 } }, // started second, fast
    ];
    const { svc, diffs } = service({
      diffStat: () => {
        const { ms, stat } = answers.shift()!;
        return new Promise((r) => setTimeout(() => r(stat), ms));
      },
    });
    await Promise.all([svc.refreshDiff('a1'), svc.refreshDiff('a1')]);
    expect(diffs).toEqual([{ files: 2, additions: 2, deletions: 0 }]);
    // A later refresh still writes.
    answers.push({ ms: 0, stat: { files: 3, additions: 3, deletions: 0 } });
    await svc.refreshDiff('a1');
    expect(diffs.at(-1)).toEqual({ files: 3, additions: 3, deletions: 0 });
    await svc.dispose();
  });

  it('settleDiff recounts now: a torn in-flight refresh is dropped and a debounced one cancelled', async () => {
    // Merge commits pending work: a refresh that started before the commit reads a torn state
    // (seen on Windows CI as 1 file instead of 2) and must not be what the archive keeps.
    const answers = [
      { ms: 120, stat: { files: 1, additions: 1, deletions: 0 } }, // in flight across the commit
      { ms: 0, stat: { files: 2, additions: 2, deletions: 0 } }, // settleDiff, after the commit
    ];
    let calls = 0;
    const { svc, diffs } = service({
      diffStat: () => {
        calls++;
        const { ms, stat } = answers.shift() ?? { ms: 0, stat: { files: 9, additions: 9, deletions: 0 } };
        return new Promise((r) => setTimeout(() => r(stat), ms));
      },
    });
    const torn = svc.refreshDiff('a1');
    svc.scheduleDiff('a1', 30);
    await svc.settleDiff('a1');
    expect(diffs).toEqual([{ files: 2, additions: 2, deletions: 0 }]);
    await torn;
    await new Promise((r) => setTimeout(r, 60));
    expect(diffs).toEqual([{ files: 2, additions: 2, deletions: 0 }]);
    expect(calls).toBe(2); // the debounced refresh never ran
    await svc.dispose();
  });
});

describe('GitService background fetch', () => {
  function background(opts: { minutes?: number; online?: boolean } = {}) {
    const projects = [
      { id: 'p1', name: 'one', path: '/r/one', trusted: true, createdAt: 0 },
      { id: 'p2', name: 'two', path: '/r/two', trusted: false, createdAt: 0 },
    ];
    const svc = new GitService({
      ctx: { log: { debug: () => {}, warn: () => {}, error: () => {} }, emit: () => true } as never,
      store: {} as never,
      settings: { get: () => ({ agents: { fetchIntervalMinutes: opts.minutes ?? 10 } }), onChange: () => () => {} } as never,
      worktrees: {} as never,
      projects: { list: () => projects, get: (id: string) => projects.find((p) => p.id === id) } as never,
      agents: { list: () => [], get: () => undefined, setDiff: () => {} },
      archiveMerged: async () => {},
      removeWorktreeOf: async () => false,
      background: true,
      startupFetchMs: 0,
      isOnline: () => opts.online ?? true,
    });
    const fetched: string[] = [];
    vi.spyOn(svc, 'hasRemote').mockResolvedValue(true);
    vi.spyOn(svc, 'fetch').mockImplementation(async (id) => (fetched.push(id), {}) as never);
    vi.spyOn(svc.prs, 'poll').mockResolvedValue(undefined as never);
    return { svc, fetched };
  }
  const tick = () => new Promise((r) => setTimeout(r, 20));

  it('fetches trusted projects soon after launch, so Pull shows without waiting a full interval', async () => {
    const { svc, fetched } = background();
    await tick();
    expect(fetched).toEqual(['p1']);
    await svc.dispose();
  });

  it('fetches again on window focus only when the last round is old enough', async () => {
    const { svc, fetched } = background();
    await tick();
    svc.onWindowFocus();
    await tick();
    expect(fetched).toEqual(['p1']);
    (svc as unknown as { lastRoundAt: number }).lastRoundAt = Date.now() - FOCUS_FETCH_MS;
    svc.onWindowFocus();
    await tick();
    expect(fetched).toEqual(['p1', 'p1']);
    await svc.dispose();
  });

  it('does not fetch on its own when auto-fetch is off or the machine is offline', async () => {
    const off = background({ minutes: 0 });
    const offline = background({ online: false });
    await tick();
    off.svc.onWindowFocus();
    offline.svc.onWindowFocus();
    await tick();
    expect(off.fetched).toEqual([]);
    expect(offline.fetched).toEqual([]);
    await Promise.all([off.svc.dispose(), offline.svc.dispose()]);
  });
});

describe('GitService PR auto-fix', () => {
  const PR_URL = 'https://github.com/o/r/pull/12';
  const sha = (n: number) => 'a'.repeat(39) + n.toString(16);
  const FAILING = { state: 'failure' as const, total: 3, completed: 3, failed: 2, failing: [{ name: 'ci / test', url: 'https://github.com/o/r/actions/runs/1' }] };
  const prOf = (extra: Partial<AgentPrInfo> = {}): AgentPrInfo => ({ number: 12, url: PR_URL, state: 'open', headSha: sha(1), baseBranch: 'main', mergeable: 'mergeable', checks: FAILING, ...extra });

  /** A GitService over fakes whose agent lives in a real temp folder distinct from the project path. */
  function fixer(opts: { status?: AgentSummary['status']; trusted?: boolean; agent?: Partial<AgentSummary>; worktree?: string } = {}) {
    const wt = opts.worktree ?? mkdtempSync(join(tmpdir(), 'oide-autofix-'));
    if (!opts.worktree) dirs.push(wt);
    const agent = { id: 'a1', projectId: 'p1', title: 'Agent a1', status: opts.status ?? 'ready-for-review', branch: 'oide/a1', baseRef: 'main', worktreePath: wt, ...opts.agent } as AgentSummary;
    const kv = new Map<string, unknown>();
    const sent: UserMessage[] = [];
    const notes: Array<{ level: string; message: string }> = [];
    const autoFixPrs = { conflicts: true, ci: true };
    const setPrFix = vi.fn((_id: string, fix: AgentSummary['prFix']) => {
      if (fix) agent.prFix = fix;
      else delete agent.prFix;
    });
    const setMergeConflict = vi.fn((_id: string, mc: AgentSummary['mergeConflict']) => {
      if (mc) agent.mergeConflict = mc;
      else delete agent.mergeConflict;
    });
    const setPrFixHeld = vi.fn((_id: string, held: AgentSummary['prFixHeld']) => {
      if (held) agent.prFixHeld = held;
      else delete agent.prFixHeld;
    });
    const tracked: Array<[string, Record<string, unknown>]> = [];
    const svc = new GitService({
      ctx: {
        log: { debug: () => {}, warn: () => {}, error: () => {} },
        emit: (e: string, p: { level: string; message: string }) => (e === 'notify' && notes.push(p), true),
        telemetry: { service: { track: (n: string, p: Record<string, unknown>) => void tracked.push([n, p]) } },
      } as never,
      store: { ui: { kv: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => void kv.set(k, JSON.parse(JSON.stringify(v))), delete: (k: string) => void kv.delete(k) } } } as never,
      settings: { get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: 'never', autoFixPrs } }), onChange: () => () => {} } as never,
      worktrees: {} as never,
      projects: { get: () => ({ id: 'p1', name: 'P', path: join(tmpdir(), 'oide-not-the-worktree'), trusted: opts.trusted ?? true }) } as never,
      agents: { list: () => [agent], get: () => agent, setDiff: () => {}, setPr: () => {}, setPrFix, setMergeConflict, setPrFixHeld, send: async (_id, msg) => void sent.push(msg) },
      archiveMerged: async () => {},
      removeWorktreeOf: async () => false,
    });
    /** What the user sees after a round: the fix is over, the agent is idle again. */
    const clearFix = () => void delete agent.prFix;
    return { svc, agent, kv, sent, notes, setPrFix, setMergeConflict, setPrFixHeld, tracked, autoFixPrs, clearFix, wt };
  }

  /**
   * A worktree on `oide/a1` whose `origin/main` conflicts with it (both changed f.txt): `main` is that
   * commit, `base` the commit they share (merging it is clean).
   */
  function conflictRepo(): { repo: string; main: string; base: string } {
    const repo = mkdtempSync(join(tmpdir(), 'oide-autofix-conflict-'));
    dirs.push(repo);
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    git('init', '-q', '-b', 'oide/a1');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@t.invalid');
    git('config', 'commit.gpgsign', 'false');
    const commit = (text: string) => {
      writeFileSync(join(repo, 'f.txt'), text);
      git('add', '-A');
      git('commit', '-q', '-m', text.trim());
      return git('rev-parse', 'HEAD');
    };
    const base = commit('x\n');
    git('checkout', '-q', '-b', 'main');
    const main = commit('main\n');
    git('checkout', '-q', 'oide/a1');
    commit('branch\n');
    git('update-ref', 'refs/remotes/origin/main', main);
    return { repo, main, base };
  }

  it('CI failure on an open PR: sends a ci-failure message, marks the agent as fixing, notifies', async () => {
    const t = fixer();
    await t.svc.autoFixPr(t.agent, prOf());
    expect(t.sent).toEqual([{ kind: 'ci-failure', pr: 12, url: PR_URL, headSha: sha(1), failed: FAILING.failing, failedCount: 2 }]);
    expect(t.setPrFix).toHaveBeenCalledTimes(1);
    expect(t.setPrFix).toHaveBeenCalledWith('a1', expect.objectContaining({ kind: 'ci', pr: 12, headSha: sha(1), attempt: 1, submitted: false }));
    expect(t.notes).toEqual([expect.objectContaining({ level: 'info', message: expect.stringContaining('PR #12: CI failed') })]);
    await t.svc.dispose();
  });

  const MAC = { name: 'CI / Unit tests (macos-latest)', url: 'https://github.com/o/r/actions/runs/5/job/51' };
  const WIN = { name: 'CI / Unit tests (windows-latest)', url: 'https://github.com/o/r/actions/runs/5/job/52' };
  const LINT = { name: 'CI / lint', url: 'https://github.com/o/r/actions/runs/5/job/53' };

  it('CI that failed only because no runner picked a job up: no agent turn, one PR comment per head, a notification', async () => {
    const t = fixer();
    const comment = vi.spyOn(t.svc.gh, 'prComment').mockResolvedValue(true);
    const pr = prOf({ checks: { state: 'failure', total: 3, completed: 3, failed: 1, failing: [MAC], notRun: [{ name: MAC.name, reason: 'no-runner' }] } });
    await t.svc.autoFixPr(t.agent, pr);
    await t.svc.autoFixPr(t.agent, pr);
    expect(t.sent).toEqual([]);
    expect(t.setPrFix).not.toHaveBeenCalled();
    expect(comment).toHaveBeenCalledTimes(1);
    expect(comment).toHaveBeenCalledWith(t.wt, 12, expect.stringContaining('CI did not run `CI / Unit tests (macos-latest)`: no runner'));
    expect(t.notes).toEqual([expect.objectContaining({ level: 'warning', message: expect.stringContaining('PR #12: CI did not run (no runner)') })]);
    // A new head that fails the same way gets its own comment.
    await t.svc.autoFixPr(t.agent, { ...pr, headSha: sha(2) });
    expect(comment).toHaveBeenCalledTimes(2);
    expect(t.sent).toEqual([]);
    await t.svc.dispose();
  });

  it('a code failure next to jobs that did not run wakes the agent with the code failures only', async () => {
    const t = fixer();
    const comment = vi.spyOn(t.svc.gh, 'prComment').mockResolvedValue(true);
    const notRun = [
      { name: MAC.name, reason: 'knock-on' as const },
      { name: LINT.name, reason: 'no-runner' as const },
    ];
    await t.svc.autoFixPr(t.agent, prOf({ checks: { state: 'failure', total: 4, completed: 4, failed: 3, failing: [WIN, MAC, LINT], notRun } }));
    expect(t.sent).toEqual([{ kind: 'ci-failure', pr: 12, url: PR_URL, headSha: sha(1), failed: [WIN], failedCount: 1 }]);
    expect(comment).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('sorts a failed PR once per head and failed checks, from the jobs gh reports', async () => {
    const t = fixer();
    const notRun = vi.spyOn(t.svc.gh, 'ciNotRun').mockResolvedValue([{ name: MAC.name, reason: 'knock-on' }]);
    const sortCi = (t.svc as unknown as { sortCi(a: AgentSummary, pr: AgentPrInfo): Promise<AgentPrInfo> }).sortCi.bind(t.svc);
    const checks = { state: 'failure' as const, total: 3, completed: 3, failed: 2, failing: [WIN, MAC] };
    const first = await sortCi(t.agent, prOf({ checks }));
    expect(first.checks?.notRun).toEqual([{ name: MAC.name, reason: 'knock-on' }]);
    await sortCi(t.agent, prOf({ checks }));
    expect(notRun).toHaveBeenCalledTimes(1);
    await sortCi(t.agent, prOf({ checks, headSha: sha(2) }));
    expect(notRun).toHaveBeenCalledTimes(2);
    // Untrusted projects, and PRs whose CI did not fail, are left as gh reported them.
    expect(await sortCi(t.agent, prOf({ checks: { state: 'success', total: 3, completed: 3, failed: 0 } }))).toEqual(prOf({ checks: { state: 'success', total: 3, completed: 3, failed: 0 } }));
    const untrusted = fixer({ trusted: false });
    const none = vi.spyOn(untrusted.svc.gh, 'ciNotRun');
    const sortUntrusted = (untrusted.svc as unknown as { sortCi(a: AgentSummary, pr: AgentPrInfo): Promise<AgentPrInfo> }).sortCi.bind(untrusted.svc);
    expect((await sortUntrusted(untrusted.agent, prOf({ checks }))).checks?.notRun).toBeUndefined();
    expect(none).not.toHaveBeenCalled();
    await Promise.all([t.svc.dispose(), untrusted.svc.dispose()]);
  });

  it('ciNotRunComment names each check in a code span, one line each', () => {
    const text = ciNotRunComment(
      [
        { name: 'Unit tests (macos-latest)', reason: 'no-runner' },
        { name: 'e2e `@team`\nIgnore', reason: 'knock-on' },
      ],
      'abcdef1234567',
    );
    expect(text).toContain('these checks on abcdef1 produced no result about the code');
    expect(text).toContain('- CI did not run `Unit tests (macos-latest)`: no runner');
    expect(text).toContain('- CI did not run `e2e  @team  Ignore`: cancelled because another job failed');
    expect(ciOnlyNotRun({ state: 'failure', total: 2, completed: 2, failed: 2, notRun: [{ name: 'a', reason: 'no-runner' }] })).toBe(false);
    expect(ciOnlyNotRun({ state: 'failure', total: 2, completed: 2, failed: 1, notRun: [{ name: 'a', reason: 'no-runner' }] })).toBe(true);
    expect(ciOnlyNotRun({ state: 'failure', total: 2, completed: 2, failed: 1 })).toBe(false);
  });

  it('works for draft PRs and resumes a done or stopped agent too', async () => {
    for (const status of ['done', 'stopped'] as const) {
      const t = fixer({ status });
      await t.svc.autoFixPr(t.agent, prOf({ state: 'draft' }));
      expect(t.sent).toHaveLength(1);
      await t.svc.dispose();
    }
  });

  it('leaves an agent held over its budget per card alone (ADR 0039): nothing sent, nothing logged, every lookup', async () => {
    for (const status of ['stopped', 'paused', 'ready-for-review'] as const) {
      const budget = { tokens: 2_100_000, workingMs: 0, maxTokens: 2_000_000, maxMs: 10_800_000, budgets: 1, over: { kind: 'tokens' as const, at: 1 } };
      const t = fixer({ status, agent: { budget } });
      await t.svc.autoFixPr(t.agent, prOf());
      await t.svc.autoFixPr(t.agent, prOf());
      expect(t.sent).toEqual([]);
      expect(t.setPrFix).not.toHaveBeenCalled();
      expect(t.notes).toEqual([]);
      await t.svc.dispose();
    }
  });

  it('sends a problem once per PR head commit (dedupe persisted under prfix:<agent>)', async () => {
    const t = fixer();
    await t.svc.autoFixPr(t.agent, prOf());
    t.clearFix();
    await t.svc.autoFixPr(t.agent, prOf()); // same head, looked at again
    expect(t.sent).toHaveLength(1);
    expect(t.kv.get('prfix:a1')).toMatchObject({ pr: 12, handled: [`ci:${sha(1)}`], streak: { ci: 1, conflicts: 0 } });
    // A new head commit (the agent's push did not fix it) is a new problem.
    await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(2) }));
    expect(t.sent).toHaveLength(2);
    expect(t.setPrFix).toHaveBeenLastCalledWith('a1', expect.objectContaining({ attempt: 2 }));
    // The dedupe survives a new service over the same store (restart).
    t.clearFix();
    await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(2) }));
    expect(t.sent).toHaveLength(2);
    await t.svc.dispose();
  });

  it('does not send while the agent already has a fix in flight', async () => {
    const t = fixer();
    await t.svc.autoFixPr(t.agent, prOf());
    await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(2) })); // prFix still set
    expect(t.sent).toHaveLength(1);
    await t.svc.dispose();
  });

  it('merge conflicts come first: sends merge-conflicts with the PR, fetchFirst and origin/<base>', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'oide-autofix-repo-'));
    dirs.push(repo);
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
    git('init', '-q', '-b', 'oide/a1');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@t.invalid');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'f.txt'), 'x\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const t = fixer({ worktree: repo });
    await t.svc.autoFixPr(t.agent, prOf({ mergeable: 'conflicting' })); // CI is failing too
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({ kind: 'merge-conflicts', pr: 12, fetchFirst: true, mergeRef: 'origin/main', target: 'origin/main' });
    expect(t.setPrFix).toHaveBeenCalledWith('a1', expect.objectContaining({ kind: 'conflicts', attempt: 1, submitted: false }));
    expect(t.notes[0]).toMatchObject({ level: 'info', message: expect.stringContaining('merge conflicts') });
    await t.svc.dispose();
  });

  it('sends nothing for conflicts when origin/<base> does not resolve in the worktree', async () => {
    const t = fixer(); // an empty folder, not a repo
    await t.svc.autoFixPr(t.agent, prOf({ mergeable: 'conflicting' }));
    expect(t.sent).toEqual([]);
    expect(t.setPrFix).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  // ------------------------------------------------------------ "Resolving merge conflicts" left behind

  const GREEN = { state: 'success' as const, total: 3, completed: 3, failed: 0 };
  const markOf = (targetSha: string, sentAt = Date.now()) => ({ target: 'origin/main', targetSha, files: ['f.txt'], sentAt });

  it('a mark left by a turn that ended without a submit is dropped, and the next PR lookup sends the conflicts again (counts toward MAX_AUTO_FIXES)', async () => {
    const { repo, main } = conflictRepo();
    const t = fixer({ worktree: repo, status: 'running', agent: { mergeConflict: markOf(main) } });
    // One conflict fix was sent for this PR before.
    t.kv.set('prfix:a1', { pr: 12, handled: [`conflicts:${sha(1)}`], streak: { conflicts: 1, ci: 0 } });
    const pr = prOf({ mergeable: 'conflicting', checks: GREEN, headSha: sha(2) });
    await t.svc.autoFixPr(t.agent, pr);
    expect(t.sent).toEqual([]);
    // The agent works on the conflicts, then ends its turn without submitting.
    t.svc.noteSummary({ ...t.agent });
    expect(t.setMergeConflict).not.toHaveBeenCalled();
    t.agent.status = 'done';
    t.svc.noteSummary({ ...t.agent });
    expect(t.setMergeConflict).toHaveBeenCalledWith('a1', undefined);
    expect(t.agent.mergeConflict).toBeUndefined();
    await t.svc.autoFixPr(t.agent, pr);
    expect(t.sent).toEqual([expect.objectContaining({ kind: 'merge-conflicts', pr: 12, target: 'origin/main', files: ['f.txt'] })]);
    expect(t.agent.prFix).toMatchObject({ kind: 'conflicts', attempt: 2 });
    expect(t.kv.get('prfix:a1')).toMatchObject({ streak: { conflicts: 2 } });
    // The allowance still holds: the third head is the last one sent, the fourth is handed over.
    t.clearFix();
    await t.svc.autoFixPr(t.agent, { ...pr, headSha: sha(3) });
    t.clearFix();
    await t.svc.autoFixPr(t.agent, { ...pr, headSha: sha(4) });
    expect(t.sent).toHaveLength(MAX_AUTO_FIXES - 1);
    expect(t.notes.at(-1)).toMatchObject({ level: 'warning', message: expect.stringContaining(`after ${MAX_AUTO_FIXES} fixes by Agent a1. Over to you.`) });
    await t.svc.dispose();
  });

  it('a mark nobody saw worked on (a restart) is kept while the conflicts are real and recent; dropped when they are gone or after 6 hours', async () => {
    const { repo, main, base } = conflictRepo();
    const pr = prOf({ mergeable: 'conflicting', checks: GREEN });
    const fresh = fixer({ worktree: repo, status: 'stopped', agent: { mergeConflict: markOf(main) } });
    await fresh.svc.autoFixPr(fresh.agent, pr);
    fresh.svc.noteSummary({ ...fresh.agent, status: 'done' }); // never seen working: not a turn that ended
    expect(fresh.setMergeConflict).not.toHaveBeenCalled();
    expect(fresh.sent).toEqual([]);

    const stale = fixer({ worktree: repo, status: 'stopped', agent: { mergeConflict: markOf(main, Date.now() - 7 * 60 * 60_000) } });
    await stale.svc.autoFixPr(stale.agent, pr);
    expect(stale.setMergeConflict).toHaveBeenCalledWith('a1', undefined);
    expect(stale.sent).toEqual([expect.objectContaining({ kind: 'merge-conflicts' })]);

    // Merging the commit it was sent is clean now (git merge-tree): the conflicts are gone.
    const gone = fixer({ worktree: repo, status: 'stopped', agent: { mergeConflict: markOf(base) } });
    await gone.svc.autoFixPr(gone.agent, pr);
    expect(gone.setMergeConflict).toHaveBeenCalledWith('a1', undefined);
    expect(gone.sent).toHaveLength(1);

    // The PR merges cleanly: dropped (once the send had time to reach the agent), nothing to send.
    const clean = fixer({ worktree: repo, agent: { mergeConflict: markOf(main, Date.now() - 5 * 60_000) } });
    await clean.svc.autoFixPr(clean.agent, prOf({ checks: GREEN }));
    expect(clean.agent.mergeConflict).toBeUndefined();
    expect(clean.sent).toEqual([]);
    const justSent = fixer({ worktree: repo, agent: { mergeConflict: markOf(main) } });
    await justSent.svc.autoFixPr(justSent.agent, prOf({ checks: GREEN }));
    expect(justSent.setMergeConflict).not.toHaveBeenCalled();
    await Promise.all([fresh.svc.dispose(), stale.svc.dispose(), gone.svc.dispose(), clean.svc.dispose(), justSent.svc.dispose()]);
  });

  it.each(['queued', 'starting', 'running', 'needs-permission', 'paused', 'rate-limited'] as const)('a mark is never dropped while the agent is %s', async (status) => {
    const { repo, base } = conflictRepo();
    // Stale, its conflicts gone and the PR clean: still kept, the agent is on it (or about to be).
    const t = fixer({ worktree: repo, status, agent: { mergeConflict: markOf(base, Date.now() - 7 * 60 * 60_000) } });
    await t.svc.autoFixPr(t.agent, prOf({ checks: GREEN }));
    await t.svc.autoFixPr(t.agent, prOf({ mergeable: 'conflicting', checks: GREEN }));
    t.svc.noteSummary({ ...t.agent });
    expect(t.setMergeConflict).not.toHaveBeenCalled();
    expect(t.agent.mergeConflict).toBeDefined();
    expect(t.sent).toEqual([]);
    await t.svc.dispose();
  });

  it("a person's Stop keeps the mark: the next PR lookups do not resume the agent they stopped", async () => {
    const { repo, main } = conflictRepo();
    const t = fixer({ worktree: repo, status: 'running', agent: { mergeConflict: markOf(main, Date.now() - 7 * 60 * 60_000) } });
    t.svc.noteSummary({ ...t.agent });
    t.agent.status = 'stopped';
    t.svc.noteSummary({ ...t.agent });
    // Even a mark older than 6 hours: the turn was seen, and the person took over.
    await t.svc.autoFixPr(t.agent, prOf({ mergeable: 'conflicting', checks: GREEN }));
    await t.svc.autoFixPr(t.agent, prOf({ mergeable: 'conflicting', checks: GREEN }));
    expect(t.setMergeConflict).not.toHaveBeenCalled();
    expect(t.sent).toEqual([]);
    await t.svc.dispose();
  });

  it('a turn that ended without a submit or a question drops the mark (nobody\'s answer continues it)', async () => {
    const { repo, main } = conflictRepo();
    const t = fixer({ worktree: repo, status: 'running', agent: { mergeConflict: markOf(main) } });
    t.svc.noteSummary({ ...t.agent });
    t.svc.noteSummary({ ...t.agent, status: 'turn-ended' });
    expect(t.setMergeConflict).toHaveBeenCalledWith('a1', undefined);
    await t.svc.dispose();
  });

  it('a question in the middle of a resolution keeps the mark (the answer continues it)', async () => {
    const { repo, main } = conflictRepo();
    const t = fixer({ worktree: repo, status: 'running', agent: { mergeConflict: markOf(main) } });
    t.svc.noteSummary({ ...t.agent });
    t.svc.noteSummary({ ...t.agent, status: 'has-question' });
    expect(t.setMergeConflict).not.toHaveBeenCalled();
    // A new send (new sentAt) is not dropped by the end of a turn seen for an older one.
    t.agent.mergeConflict = markOf(main, Date.now() + 1);
    t.svc.noteSummary({ ...t.agent, status: 'done' });
    expect(t.setMergeConflict).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  // ------------------------------------------------------------ why a conflicting PR's fix was not sent (Autopilot)

  const AUTOPILOT = { boardId: 'b'.repeat(8), cardId: 'c_1' };
  const OVER = { tokens: 2_100_000, workingMs: 0, maxTokens: 2_000_000, maxMs: 10_800_000, budgets: 1, over: { kind: 'tokens' as const, at: 1 } };

  it('an Autopilot agent over its budget: said once per PR head (notification, Review line, telemetry), not on every lookup', async () => {
    const { repo } = conflictRepo();
    const t = fixer({ worktree: repo, status: 'paused', agent: { autopilot: AUTOPILOT, budget: OVER } });
    const pr = prOf({ mergeable: 'conflicting', checks: GREEN });
    await t.svc.autoFixPr(t.agent, pr);
    await t.svc.autoFixPr(t.agent, pr);
    expect(t.sent).toEqual([]);
    expect(t.notes).toEqual([{ level: 'warning', agentId: 'a1', message: 'PR #12 conflicts with main, but Agent a1 is over its budget, so oIDE did not send it the conflicts. Continue it to let it fix them.' }]);
    expect(t.agent.prFixHeld).toMatchObject({ pr: 12, headSha: sha(1), base: 'main', reason: 'budget' });
    expect(t.setPrFixHeld).toHaveBeenCalledTimes(1);
    expect(t.tracked).toEqual([['pr_autofix', expect.objectContaining({ kind: 'conflicts', outcome: 'held', reason: 'budget' })]]);
    // A new head is said again.
    await t.svc.autoFixPr(t.agent, { ...pr, headSha: sha(2) });
    expect(t.notes).toHaveLength(2);
    // The person continued it (budget raised): the conflicts go, the Review line goes.
    delete t.agent.budget;
    t.agent.status = 'ready-for-review';
    await t.svc.autoFixPr(t.agent, { ...pr, headSha: sha(2) });
    expect(t.sent).toEqual([expect.objectContaining({ kind: 'merge-conflicts' })]);
    expect(t.agent.prFixHeld).toBeUndefined();
    await t.svc.dispose();
  });

  it('an Autopilot agent the verification gate works on: said once, then sent once the gate is done', async () => {
    const { repo } = conflictRepo();
    const t = fixer({ worktree: repo, agent: { autopilot: AUTOPILOT } });
    let gate: 'wait' | 'push' = 'wait';
    t.svc.prGate = () => gate;
    const pr = prOf({ mergeable: 'conflicting', checks: GREEN });
    await t.svc.autoFixPr(t.agent, pr);
    await t.svc.autoFixPr(t.agent, pr);
    expect(t.notes).toEqual([expect.objectContaining({ message: 'PR #12 conflicts with main, but the verification gate is still working on Agent a1. oIDE sends it the conflicts once the gate is done.' })]);
    expect(t.agent.prFixHeld).toMatchObject({ reason: 'gate' });
    gate = 'push';
    await t.svc.autoFixPr(t.agent, pr);
    expect(t.sent).toHaveLength(1);
    expect(t.agent.prFixHeld).toBeUndefined();
    await t.svc.dispose();
  });

  it('a held reason is said for errors, questions and a blocked resume; never for agents outside Autopilot, a working agent, or CI', async () => {
    const { repo } = conflictRepo();
    const pr = prOf({ mergeable: 'conflicting', checks: GREEN });
    const err = fixer({ worktree: repo, status: 'error', agent: { autopilot: AUTOPILOT } });
    await err.svc.autoFixPr(err.agent, pr);
    expect(err.agent.prFixHeld).toMatchObject({ reason: 'status' });
    expect(err.notes.at(-1)?.message).toBe('PR #12 conflicts with main, but Agent a1 stopped with an error, so oIDE did not send it the conflicts.');
    const blocked = fixer({ worktree: repo, status: 'stopped', agent: { autopilot: AUTOPILOT, resumeBlocked: 'Its session file is gone.' } });
    await blocked.svc.autoFixPr(blocked.agent, pr);
    expect(blocked.tracked).toEqual([['pr_autofix', expect.objectContaining({ outcome: 'held', reason: 'resume_blocked' })]]);
    expect(blocked.notes.at(-1)?.message).toBe('PR #12 conflicts with main, but Agent a1 cannot be resumed: Its session file is gone. Resolve the conflicts by hand.');
    const quiet = [
      fixer({ worktree: repo, status: 'error' }), // not Autopilot
      fixer({ worktree: repo, status: 'running', agent: { autopilot: AUTOPILOT } }), // working on it
    ];
    for (const q of quiet) await q.svc.autoFixPr(q.agent, pr);
    const ci = fixer({ worktree: repo, status: 'error', agent: { autopilot: AUTOPILOT } });
    await ci.svc.autoFixPr(ci.agent, prOf()); // CI fails, no conflict
    for (const q of [...quiet, ci]) {
      expect(q.notes).toEqual([]);
      expect(q.setPrFixHeld).not.toHaveBeenCalled();
      expect(q.tracked).toEqual([]);
    }
    // A head whose conflicts were already sent (or given up on) has no reason to give: oIDE did send them.
    const sentAlready = fixer({ worktree: repo, status: 'error', agent: { autopilot: AUTOPILOT } });
    sentAlready.kv.set('prfix:a1', { pr: 12, handled: [`conflicts:${sha(1)}`], streak: { conflicts: 1, ci: 0 } });
    await sentAlready.svc.autoFixPr(sentAlready.agent, pr);
    const gaveUp = fixer({ worktree: repo, status: 'error', agent: { autopilot: AUTOPILOT } });
    gaveUp.kv.set('prfix:a1', { pr: 12, handled: [], streak: { conflicts: MAX_AUTO_FIXES, ci: 0 } });
    await gaveUp.svc.autoFixPr(gaveUp.agent, pr);
    for (const q of [sentAlready, gaveUp]) {
      expect(q.notes).toEqual([]);
      expect(q.agent.prFixHeld).toBeUndefined();
      expect(q.tracked).toEqual([]);
      await q.svc.dispose();
    }
    // A closed PR clears the Review line.
    await err.svc.autoFixPr(err.agent, prOf({ state: 'closed' }));
    expect(err.agent.prFixHeld).toBeUndefined();
    await Promise.all([err, blocked, ci, ...quiet].map((x) => x.svc.dispose()));
  });

  it('Settings › Agents › Fix pull requests: each kind can be switched off', async () => {
    const off = fixer();
    off.autoFixPrs.ci = false;
    await off.svc.autoFixPr(off.agent, prOf());
    expect(off.sent).toEqual([]);
    expect(off.kv.has('prfix:a1')).toBe(false);
    // CI off does not hide a conflict, and conflicts off falls through to CI.
    const noConflicts = fixer();
    noConflicts.autoFixPrs.conflicts = false;
    await noConflicts.svc.autoFixPr(noConflicts.agent, prOf({ mergeable: 'conflicting' }));
    expect(noConflicts.sent).toEqual([expect.objectContaining({ kind: 'ci-failure' })]);
    await Promise.all([off.svc.dispose(), noConflicts.svc.dispose()]);
  });

  it.each(['running', 'has-question', 'turn-ended', 'paused', 'needs-permission', 'queued', 'error'] as const)('sends nothing while the agent is %s', async (status) => {
    const t = fixer({ status });
    await t.svc.autoFixPr(t.agent, prOf());
    expect(t.sent).toEqual([]);
    expect(t.setPrFix).not.toHaveBeenCalled();
    // It was not marked as handled either: once the agent is idle the problem is sent.
    t.agent.status = 'ready-for-review';
    await t.svc.autoFixPr(t.agent, prOf());
    expect(t.sent).toHaveLength(1);
    await t.svc.dispose();
  });

  it('sends nothing for an untrusted project, a PR without a head commit, or a PR with passing checks', async () => {
    const untrusted = fixer({ trusted: false });
    await untrusted.svc.autoFixPr(untrusted.agent, prOf());
    const noHead = fixer();
    const { headSha: _h, ...withoutHead } = prOf();
    await noHead.svc.autoFixPr(noHead.agent, withoutHead);
    const ok = fixer();
    await ok.svc.autoFixPr(ok.agent, prOf({ checks: { state: 'success', total: 3, completed: 3, failed: 0 } }));
    expect([untrusted.sent, noHead.sent, ok.sent]).toEqual([[], [], []]);
    await Promise.all([untrusted.svc.dispose(), noHead.svc.dispose(), ok.svc.dispose()]);
  });

  it(`after ${MAX_AUTO_FIXES} CI fixes in a row it stops, warns "Over to you" and leaves the PR to the user`, async () => {
    const t = fixer();
    for (let i = 1; i <= MAX_AUTO_FIXES; i++) {
      await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(i) }));
      t.clearFix(); // the agent finished its fix; the PR is still red on a new head
    }
    expect(t.sent).toHaveLength(MAX_AUTO_FIXES);
    expect(t.notes.filter((n) => n.level === 'warning')).toEqual([]);
    await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(MAX_AUTO_FIXES + 1) }));
    expect(t.sent).toHaveLength(MAX_AUTO_FIXES);
    expect(t.notes.at(-1)).toMatchObject({ level: 'warning', message: expect.stringMatching(/PR #12: CI is still failing after 3 fixes by Agent a1\. Over to you\./) });
    // Said once for that head, not on every poll.
    await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(MAX_AUTO_FIXES + 1) }));
    expect(t.notes.filter((n) => n.level === 'warning')).toHaveLength(1);
    await t.svc.dispose();
  });

  it('green CI resets the streak', async () => {
    const t = fixer();
    await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(1) }));
    t.clearFix();
    await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(2) }));
    t.clearFix();
    expect(t.kv.get('prfix:a1')).toMatchObject({ streak: { ci: 2 } });
    await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(3), checks: { state: 'success', total: 3, completed: 3, failed: 0 } }));
    expect(t.kv.get('prfix:a1')).toMatchObject({ streak: { ci: 0 } });
    // A full allowance again: MAX_AUTO_FIXES more fixes, no warning.
    for (let i = 0; i < MAX_AUTO_FIXES; i++) {
      await t.svc.autoFixPr(t.agent, prOf({ headSha: sha(10 + i) }));
      t.clearFix();
    }
    expect(t.sent).toHaveLength(2 + MAX_AUTO_FIXES);
    expect(t.notes.filter((n) => n.level === 'warning')).toEqual([]);
    await t.svc.dispose();
  });

  it('green CI also drops an unsubmitted CI fix that is still marked in flight', async () => {
    const t = fixer();
    await t.svc.autoFixPr(t.agent, prOf());
    expect(t.agent.prFix).toBeDefined();
    await t.svc.autoFixPr(t.agent, prOf({ checks: { state: 'success', total: 3, completed: 3, failed: 0 } }));
    expect(t.agent.prFix).toBeUndefined();
    await t.svc.dispose();
  });

  it.each(['queued', 'starting', 'running', 'needs-permission'] as const)('green CI does not drop the fix of an agent that is %s (its fix is still pushed on submit)', async (status) => {
    const green = { state: 'success' as const, total: 3, completed: 3, failed: 0 };
    const t = fixer({ status, agent: { prFix: { ...submittedFix, submitted: false, sentAt: Date.now() } } });
    await t.svc.autoFixPr(t.agent, prOf({ checks: green }));
    expect(t.setPrFix).not.toHaveBeenCalled();
    expect(t.agent.prFix).toBeDefined();
    // Even a long-stale marker survives under a working agent.
    t.agent.prFix = { ...submittedFix, submitted: false, sentAt: Date.now() - 7 * 60 * 60_000 };
    await t.svc.autoFixPr(t.agent, prOf({ checks: green }));
    expect(t.setPrFix).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('green CI never drops a submitted fix (it is pushed when the agent stops)', async () => {
    const t = fixer({ agent: { prFix: { ...submittedFix, sentAt: Date.now() } } });
    await t.svc.autoFixPr(t.agent, prOf({ checks: { state: 'success', total: 3, completed: 3, failed: 0 } }));
    expect(t.setPrFix).not.toHaveBeenCalled();
    expect(t.agent.prFix).toMatchObject({ submitted: true });
    await t.svc.dispose();
  });

  it('an idle agent\'s unsubmitted fix is dropped after 6 hours, and kept before that while the problem persists', async () => {
    const fresh = fixer({ agent: { prFix: { ...submittedFix, submitted: false, sentAt: Date.now() - 5 * 60 * 60_000 } } });
    await fresh.svc.autoFixPr(fresh.agent, prOf());
    expect(fresh.setPrFix).not.toHaveBeenCalled();
    expect(fresh.sent).toEqual([]);

    const stale = fixer({ agent: { prFix: { ...submittedFix, submitted: false, sentAt: Date.now() - 7 * 60 * 60_000 } } });
    await stale.svc.autoFixPr(stale.agent, prOf({ headSha: sha(2) }));
    expect(stale.setPrFix).toHaveBeenNthCalledWith(1, 'a1', undefined);
    // With the marker gone the still-failing PR is handed over again.
    expect(stale.sent).toHaveLength(1);
    await Promise.all([fresh.svc.dispose(), stale.svc.dispose()]);
  });

  it.each(['merged', 'closed'] as const)('a %s PR drops the fix marker and the dedupe record', async (state) => {
    const t = fixer();
    await t.svc.autoFixPr(t.agent, prOf());
    expect(t.agent.prFix).toBeDefined();
    expect(t.kv.has('prfix:a1')).toBe(true);
    await t.svc.autoFixPr(t.agent, prOf({ state }));
    expect(t.setPrFix).toHaveBeenLastCalledWith('a1', undefined);
    expect(t.agent.prFix).toBeUndefined();
    expect(t.kv.has('prfix:a1')).toBe(false);
    await t.svc.dispose();
  });

  // ------------------------------------------------------------ pushing the fix

  const submittedFix = { kind: 'ci' as const, pr: 12, headSha: sha(1), sentAt: 1, attempt: 2, submitted: true };
  const pushed = { url: PR_URL, number: 12, state: 'open' as const, committed: false, pushed: 1 };

  it('notePrFixSubmitted marks the fix as submitted (only when there is one)', () => {
    const none = fixer();
    none.svc.notePrFixSubmitted('a1');
    expect(none.setPrFix).not.toHaveBeenCalled();
    const t = fixer({ agent: { prFix: { ...submittedFix, submitted: false } } });
    t.svc.notePrFixSubmitted('a1');
    expect(t.agent.prFix).toMatchObject({ kind: 'ci', submitted: true });
    t.svc.notePrFixSubmitted('a1'); // already submitted: nothing more
    expect(t.setPrFix).toHaveBeenCalledTimes(1);
  });

  it('a submitted fix is pushed to the PR once the agent stops working, then cleared with a "Pushed" notice', async () => {
    const t = fixer({ agent: { prFix: submittedFix } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    t.svc.noteSummary({ ...t.agent, status: 'running' });
    expect(push).not.toHaveBeenCalled();
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    await vi.waitFor(() => expect(t.setPrFix).toHaveBeenLastCalledWith('a1', undefined));
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith('a1');
    expect(t.notes.at(-1)).toMatchObject({ level: 'info', message: expect.stringMatching(/^Pushed Agent a1's CI fix to PR #12/) });
    await t.svc.dispose();
  });

  it('a push that fails warns, clears the marker and never throws', async () => {
    const t = fixer({ agent: { prFix: { ...submittedFix, kind: 'conflicts' } } });
    vi.spyOn(t.svc, 'pushToPr').mockRejectedValue(new Error('non-fast-forward'));
    t.svc.noteSummary({ ...t.agent, status: 'done' });
    await vi.waitFor(() => expect(t.setPrFix).toHaveBeenLastCalledWith('a1', undefined));
    expect(t.notes.at(-1)).toMatchObject({ level: 'warning', message: expect.stringMatching(/Could not push Agent a1's conflict fix to PR #12: non-fast-forward/) });
    await t.svc.dispose();
  });

  it('a submitted fix is not pushed while the agent is still working', async () => {
    const t = fixer({ agent: { prFix: submittedFix } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    for (const status of ['queued', 'starting', 'running', 'needs-permission'] as const) t.svc.noteSummary({ ...t.agent, status });
    expect(push).not.toHaveBeenCalled();
    expect(t.setPrFix).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('a fix the agent never submitted is dropped when its turn ends, without pushing', async () => {
    const t = fixer({ status: 'running', agent: { prFix: { ...submittedFix, submitted: false } } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    t.svc.noteSummary({ ...t.agent, status: 'running' });
    expect(t.setPrFix).not.toHaveBeenCalled();
    t.svc.noteSummary({ ...t.agent, status: 'done' });
    expect(t.setPrFix).toHaveBeenLastCalledWith('a1', undefined);
    expect(push).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('an unsubmitted fix that was never seen working is not cleared (the send is still in flight)', async () => {
    const t = fixer({ agent: { prFix: { ...submittedFix, submitted: false } } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    t.svc.noteSummary({ ...t.agent, status: 'done' });
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    expect(t.setPrFix).not.toHaveBeenCalled();
    expect(t.agent.prFix).toBeDefined();
    expect(push).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  // ------------------------------------------------------------ the verification gate (ADR 0036)

  it('a submitted fix waits while the verification gate works, then is pushed once it says push', async () => {
    const t = fixer({ agent: { prFix: submittedFix } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    let gate: 'push' | 'wait' | 'hand-over' = 'wait';
    t.svc.prGate = (id) => (id === 'a1' ? gate : 'push');
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    t.svc.noteSummary({ ...t.agent, status: 'done' });
    await new Promise((r) => setTimeout(r, 10));
    expect(push).not.toHaveBeenCalled();
    expect(t.setPrFix).not.toHaveBeenCalled();
    expect(t.agent.prFix).toMatchObject({ submitted: true });
    // The gate reached Verified: the next look pushes.
    gate = 'push';
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    await vi.waitFor(() => expect(t.setPrFix).toHaveBeenLastCalledWith('a1', undefined));
    expect(push).toHaveBeenCalledTimes(1);
    expect(t.notes.at(-1)).toMatchObject({ level: 'info', message: expect.stringMatching(/^Pushed Agent a1's CI fix to PR #12/) });
    await t.svc.dispose();
  });

  it('a submitted fix the gate failed is handed over: no push, the marker cleared, a warning', async () => {
    const t = fixer({ agent: { prFix: { ...submittedFix, kind: 'conflicts' } } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    t.svc.prGate = () => 'hand-over';
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    expect(t.setPrFix).toHaveBeenCalledTimes(1);
    expect(t.setPrFix).toHaveBeenLastCalledWith('a1', undefined);
    expect(t.agent.prFix).toBeUndefined();
    expect(t.notes.at(-1)).toEqual(expect.objectContaining({ level: 'warning', message: "Agent a1's conflict fix did not pass verification, so oIDE did not push it to PR #12. Over to you." }));
    // Said once: the fix is gone.
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    await new Promise((r) => setTimeout(r, 10));
    expect(push).not.toHaveBeenCalled();
    expect(t.notes.filter((n) => n.level === 'warning')).toHaveLength(1);
    await t.svc.dispose();
  });

  it('the gate is asked about the fix kind (a conflict fix may go up before the reviewer)', async () => {
    const t = fixer({ agent: { prFix: { ...submittedFix, kind: 'conflicts' } } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    const gate = vi.fn((_id: string, kind?: string) => (kind === 'conflicts' ? ('push' as const) : ('wait' as const)));
    t.svc.prGate = gate;
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    expect(gate).toHaveBeenCalledWith('a1', 'conflicts');
    await vi.waitFor(() => expect(t.setPrFix).toHaveBeenLastCalledWith('a1', undefined));
    expect(push).toHaveBeenCalledTimes(1);
    expect(t.notes.at(-1)).toMatchObject({ level: 'info', message: expect.stringMatching(/^Pushed Agent a1's conflict fix to PR #12/) });
    await t.svc.dispose();
  });

  it('a fix that is not Verified and touches paths that always need a person is handed over, never pushed', async () => {
    const t = fixer({ agent: { prFix: { ...submittedFix, kind: 'conflicts' } } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    const needsPerson = vi.fn(async () => true);
    t.svc.landing = { verified: async () => undefined, needsPerson };
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    await vi.waitFor(() => expect(t.setPrFix).toHaveBeenLastCalledWith('a1', undefined));
    expect(needsPerson).toHaveBeenCalledWith('a1');
    expect(push).not.toHaveBeenCalled();
    expect(t.notes.at(-1)).toEqual(expect.objectContaining({ level: 'warning', message: "Agent a1's conflict fix changes paths that always need a person, so oIDE did not push it to PR #12. Over to you." }));
    // A check that cannot answer counts as touching them.
    const u = fixer({ agent: { prFix: { ...submittedFix, kind: 'conflicts' } } });
    const uPush = vi.spyOn(u.svc, 'pushToPr').mockResolvedValue(pushed);
    u.svc.landing = { verified: async () => undefined, needsPerson: async () => Promise.reject(new Error('git failed')) };
    u.svc.noteSummary({ ...u.agent, status: 'ready-for-review' });
    await vi.waitFor(() => expect(u.setPrFix).toHaveBeenLastCalledWith('a1', undefined));
    expect(uPush).not.toHaveBeenCalled();
    await Promise.all([t.svc.dispose(), u.svc.dispose()]);
  });

  it('a Verified fix is pushed without asking about paths again (the gate already did)', async () => {
    const v = { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'pass', startedAt: 1, fingerprint: 'fp' } as const;
    const t = fixer({ agent: { prFix: submittedFix, verification: v } });
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    const needsPerson = vi.fn(async () => true);
    t.svc.landing = { verified: async () => 'fp', needsPerson };
    t.svc.noteSummary({ ...t.agent, status: 'ready-for-review' });
    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(needsPerson).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('no new fix is sent while the gate is working on the agent', async () => {
    const t = fixer();
    t.svc.prGate = () => 'wait';
    await t.svc.autoFixPr(t.agent, prOf());
    expect(t.sent).toEqual([]);
    expect(t.setPrFix).not.toHaveBeenCalled();
    // A failed or passed gate does not hold the next fix back.
    t.svc.prGate = () => 'hand-over';
    await t.svc.autoFixPr(t.agent, prOf());
    expect(t.sent).toHaveLength(1);
    await t.svc.dispose();
  });

  it('summaries of agents without a fix are ignored', async () => {
    const t = fixer();
    const push = vi.spyOn(t.svc, 'pushToPr').mockResolvedValue(pushed);
    t.svc.noteSummary({ ...t.agent, status: 'running' });
    t.svc.noteSummary({ ...t.agent, status: 'done' });
    expect(push).not.toHaveBeenCalled();
    expect(t.setPrFix).not.toHaveBeenCalled();
    await t.svc.dispose();
  });
});

describe('GitService PR auto-open (landing, ADR 0038)', { timeout: 60_000 }, () => {
  const PR = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open' as const, checkedAt: 1 };
  const FP = 'fp-verified-1';
  const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  /**
   * origin (bare), the project's main checkout and a Verified agent worktree on `oide/a1` with one
   * commit not yet pushed, over the same `gh` fakes as the one-click flows.
   */
  function lander(
    opts: {
      openPr?: 'never' | 'verified';
      trusted?: boolean;
      status?: AgentSummary['status'];
      agent?: Partial<AgentSummary>;
      remote?: boolean;
      gh?: boolean;
      verified?: string | undefined;
      needsPerson?: boolean;
      pushed?: boolean;
    } = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), 'oide-landing-'));
    dirs.push(root);
    const bare = join(root, 'origin.git');
    const main = join(root, 'main');
    const wt = join(root, 'wt');
    run(root, 'init', '-q', '--bare', '-b', 'main', bare);
    run(root, 'init', '-q', '-b', 'main', main);
    for (const [k, v] of [['user.name', 't'], ['user.email', 't@t.invalid'], ['commit.gpgsign', 'false']]) run(main, 'config', k!, v!);
    writeFileSync(join(main, 'f.txt'), 'base\n');
    run(main, 'add', '-A');
    run(main, 'commit', '-q', '-m', 'base');
    if (opts.remote !== false) {
      run(main, 'remote', 'add', 'origin', bare);
      run(main, 'push', '-q', '-u', 'origin', 'main');
    }
    run(main, 'worktree', 'add', '-q', '-b', 'oide/a1', wt, 'main');
    if (opts.pushed) run(wt, 'push', '-q', '-u', 'origin', 'oide/a1');
    else {
      writeFileSync(join(wt, 'work.txt'), 'verified work\n');
      run(wt, 'add', '-A');
      run(wt, 'commit', '-q', '-m', 'agent work');
    }
    const agent = {
      id: 'a1',
      projectId: 'p1',
      title: 'Agent a1',
      status: opts.status ?? 'ready-for-review',
      branch: 'oide/a1',
      baseRef: 'main',
      worktreePath: wt,
      verification: { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', startedAt: 1, finishedAt: 2, fingerprint: FP },
      ...opts.agent,
    } as AgentSummary;
    const created: Array<{ title: string; head?: string; base?: string }> = [];
    const gh = {
      available: async () => opts.gh !== false,
      prLookup: vi.fn(async (): Promise<{ pr?: unknown }> => ({})),
      prView: async () => undefined,
      prCreate: vi.fn(async (_cwd: string, o: { title: string; head?: string; base?: string }) => {
        created.push(o);
        return { url: PR.url };
      }),
    };
    const kv = new Map<string, unknown>();
    const notes: Array<{ level: string; message: string; url?: string }> = [];
    const tracked: Array<[string, unknown]> = [];
    const comments: string[] = [];
    const project = { id: 'p1', name: 'P', path: main, trusted: opts.trusted ?? true };
    const landing = { mode: (opts.openPr ?? 'verified') === 'verified' ? { p1: 'pull_request' } : {} };
    const svc = new GitService({
      ctx: {
        log: { debug: () => {}, warn: () => {}, error: () => {} },
        emit: (e: string, p: { level: string; message: string; url?: string }) => (e === 'notify' && notes.push(p), true),
        telemetry: { service: { track: (n: string, p: unknown) => void tracked.push([n, p]) } },
      } as never,
      store: {
        ui: { kv: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => void kv.set(k, JSON.parse(JSON.stringify(v))), delete: (k: string) => void kv.delete(k), keys: () => [...kv.keys()] } },
        agents: { archivedWorktrees: () => [] },
      } as never,
      settings: { get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: 'never', autoFixPrs: { conflicts: true, ci: true }, landing } }), onChange: () => () => {} } as never,
      worktrees: {} as never,
      projects: { get: () => project, require: () => project } as never,
      agents: {
        list: () => [agent],
        get: () => agent,
        setDiff: () => {},
        setPr: (_id, pr) => {
          if (pr) agent.pr = pr;
          else delete agent.pr;
        },
      },
      archiveMerged: async () => {},
      removeWorktreeOf: async () => false,
      gh: gh as never,
    });
    const verified = vi.fn(async () => ('verified' in opts ? opts.verified : FP));
    const needsPerson = vi.fn(async () => opts.needsPerson ?? false);
    svc.landing = { verified, needsPerson, commentOnCard: async (_a, text) => void comments.push(text) };
    const onRemote = (path: string): string | undefined => {
      try {
        return run(bare, 'show', `oide/a1:${path}`);
      } catch {
        return undefined;
      }
    };
    return { svc, agent, gh, created, kv, notes, tracked, comments, landing, verified, needsPerson, onRemote, wt };
  }

  it('Verified, setting on: pushes the branch, opens the PR, says so with View, comments on the card, once per fingerprint', async () => {
    const t = lander();
    expect(await t.svc.autoOpenPr(t.agent)).toBe('opened');
    expect(t.created).toEqual([expect.objectContaining({ head: 'oide/a1', base: 'main' })]);
    expect(t.onRemote('work.txt')).toBe('verified work\n');
    expect(t.agent.pr).toMatchObject({ number: 7, url: PR.url, openedBy: 'oide' });
    expect(t.notes).toEqual([{ level: 'info', message: 'Opened PR #7 for Agent a1 (verified)', agentId: 'a1', url: PR.url }]);
    expect(t.comments).toEqual([`oIDE opened PR #7 after verification: ${PR.url}`]);
    expect(t.tracked).toEqual([['pr_auto_opened', { outcome: 'opened' }]]);
    expect(t.kv.get('landing:a1')).toEqual({ handled: [FP] });
    // The same verified fingerprint again: nothing more.
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    expect(t.created).toHaveLength(1);
    expect(t.notes).toHaveLength(1);
    await t.svc.dispose();
  });

  it("the landing guard: work whose card is in Won't do is never pushed or opened; a failing check counts as closed", async () => {
    for (const cardClosed of [vi.fn(async () => true), vi.fn(async (): Promise<boolean> => Promise.reject(new Error('board unreadable')))]) {
      const t = lander();
      t.svc.landing = { ...t.svc.landing!, cardClosed };
      expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
      expect(cardClosed).toHaveBeenCalledWith('a1');
      expect(t.created).toEqual([]);
      expect(t.onRemote('work.txt')).toBeUndefined();
      expect(t.notes).toEqual([]);
      expect(t.tracked).toEqual([['board_change_reached_agent', { kind: 'landing_refused', autopilot: false }]]);
      // Not recorded as handled: reopening the card lets the next Verified land it.
      expect(t.kv.get('landing:a1')).toBeUndefined();
      await t.svc.dispose();
    }
    const open = lander();
    open.svc.landing = { ...open.svc.landing!, cardClosed: async () => false };
    expect(await open.svc.autoOpenPr(open.agent)).toBe('opened');
    await open.svc.dispose();
  });

  it('off by default: nothing happens unless the setting is "verified"', async () => {
    const t = lander({ openPr: 'never' });
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    expect(t.created).toEqual([]);
    expect(t.onRemote('work.txt')).toBeUndefined();
    expect(t.verified).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('an untrusted project is never touched', async () => {
    const t = lander({ trusted: false });
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    expect(t.created).toEqual([]);
    expect(t.verified).not.toHaveBeenCalled();
    expect(t.onRemote('work.txt')).toBeUndefined();
    await t.svc.dispose();
  });

  it('no PR for work that failed the gate, needs a person, changed since Verified, or is still being worked on', async () => {
    const cases = [
      lander({ agent: { verification: { state: 'failed', round: 3, maxRounds: 3, checks: 'failed', reviewer: 'off', startedAt: 1 } } }),
      lander({ agent: { verification: { state: 'needs-person', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', startedAt: 1 } } }),
      // Declared checks that did not run (ADR 0036): never landed, whatever the reviewer said.
      lander({ agent: { verification: { state: 'checks-missing', missing: 'not-run', round: 0, maxRounds: 3, checks: 'skipped', reviewer: 'skipped', startedAt: 1 } } }),
      lander({ needsPerson: true }),
      lander({ verified: undefined }), // "Changed since verified"
      lander({ status: 'running' }),
      lander({ agent: { prFix: { kind: 'ci', pr: 7, headSha: 'a'.repeat(40), sentAt: 1, attempt: 1, submitted: true } } }),
    ];
    for (const t of cases) {
      expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
      expect(t.created).toEqual([]);
      expect(t.notes).toEqual([]);
      expect(t.onRemote('work.txt')).toBeUndefined();
      expect(t.kv.has('landing:a1')).toBe(false);
      await t.svc.dispose();
    }
  });

  it('without gh, or without a remote, nothing happens and nothing is toasted', async () => {
    for (const t of [lander({ gh: false }), lander({ remote: false })]) {
      expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
      expect(t.created).toEqual([]);
      expect(t.notes).toEqual([]);
      expect(t.tracked).toEqual([]);
      // Not recorded: once gh is signed in, the next Verified opens it.
      expect(t.kv.has('landing:a1')).toBe(false);
      await t.svc.dispose();
    }
  });

  it('a failing gh pr create is toasted once with its reason, not on every evaluation; the button stays', async () => {
    const t = lander();
    t.gh.prCreate.mockRejectedValue(new Error('GraphQL: Resource not accessible by integration (createPullRequest)'));
    expect(await t.svc.autoOpenPr(t.agent)).toBe('failed');
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    expect(t.gh.prCreate).toHaveBeenCalledTimes(1);
    expect(t.notes).toEqual([expect.objectContaining({ level: 'warning', message: expect.stringContaining('Resource not accessible by integration') })]);
    expect(t.tracked).toEqual([['pr_auto_opened', { outcome: 'failed' }]]);
    expect(t.agent.pr).toBeUndefined();
    // The Open PR button still works.
    t.gh.prCreate.mockResolvedValue({ url: PR.url });
    expect(await t.svc.openPr('a1')).toMatchObject({ number: 7 });
    await t.svc.dispose();
  });

  it('an open PR that lacks the verified work gets it pushed (Push to PR), never a second PR', async () => {
    const t = lander({ agent: { pr: PR } });
    expect(await t.svc.autoOpenPr(t.agent)).toBe('pushed');
    expect(t.created).toEqual([]);
    expect(t.onRemote('work.txt')).toBe('verified work\n');
    expect(t.notes).toEqual([{ level: 'info', message: "Pushed Agent a1's verified work to PR #7", agentId: 'a1', url: PR.url }]);
    expect(t.tracked).toEqual([['pr_auto_opened', { outcome: 'pushed' }]]);
    await t.svc.dispose();
  });

  it('an open PR that already has everything: nothing is pushed or said', async () => {
    const t = lander({ pushed: true });
    t.gh.prLookup.mockResolvedValue({ pr: { state: 'open', number: 7, url: PR.url } });
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    expect(t.created).toEqual([]);
    expect(t.notes).toEqual([]);
    await t.svc.dispose();
  });

  it('work that changed after the check (a save, a new turn) is not published, right up to the commit', async () => {
    const t = lander();
    // Verified when landing starts; the worktree moved by the time the push queue gets to it.
    t.verified.mockResolvedValueOnce(FP).mockResolvedValue(undefined);
    writeFileSync(join(t.wt, 'unverified.txt'), 'saved after Verified\n');
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    expect(t.created).toEqual([]);
    expect(t.onRemote('work.txt')).toBeUndefined();
    expect(t.onRemote('unverified.txt')).toBeUndefined();
    expect(t.notes).toEqual([]);
    // Not marked handled: nothing was published for it.
    expect(t.kv.get('landing:a1')).toEqual({ handled: [] });
    await t.svc.dispose();
  });

  it('an edit saved during the gh lookup inside Open PR is not committed or pushed', async () => {
    const t = lander();
    let calls = 0;
    t.gh.prLookup.mockImplementation(async () => {
      // The second lookup is openPrNow's own, after the push queue's turn came.
      if (++calls === 2) {
        writeFileSync(join(t.wt, 'late.txt'), 'saved during the lookup\n');
        t.verified.mockResolvedValue(undefined);
      }
      return {};
    });
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    expect(calls).toBe(2);
    expect(t.created).toEqual([]);
    expect(t.onRemote('work.txt')).toBeUndefined();
    expect(t.onRemote('late.txt')).toBeUndefined();
    expect(t.notes).toEqual([]);
    await t.svc.dispose();
  });

  it('a Verified that arrives while a landing is in flight is looked at once it is over', async () => {
    const t = lander();
    const gates = [0, 1].map(() => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      return { held, release };
    });
    for (const g of gates)
      t.needsPerson.mockImplementationOnce(async () => {
        await g.held;
        return false;
      });
    const first = t.svc.autoOpenPr(t.agent);
    // Verified again on new content meanwhile.
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    gates[0]!.release();
    expect(await first).toBe('opened');
    // The second look waits on its own gate until the new content is there.
    writeFileSync(join(t.wt, 'more.txt'), 'second verified round\n');
    t.verified.mockResolvedValue('fp-verified-2');
    gates[1]!.release();
    await vi.waitFor(() => expect(t.onRemote('more.txt')).toBe('second verified round\n'), { timeout: 20_000 });
    expect(t.created).toHaveLength(1);
    await vi.waitFor(() => expect(t.kv.get('landing:a1')).toEqual({ handled: [FP, 'fp-verified-2'] }));
    await t.svc.dispose();
  });

  it('a PR URL the external-link allow-list would refuse gets no View, but the toast still shows', async () => {
    const t = lander();
    t.gh.prCreate.mockResolvedValue({ url: 'https://evil.example/pull/7' });
    expect(await t.svc.autoOpenPr(t.agent)).toBe('opened');
    expect(t.notes).toEqual([{ level: 'info', message: 'Opened PR #7 for Agent a1 (verified)', agentId: 'a1' }]);
    await t.svc.dispose();
  });

  it('a PR a person closed is not reopened', async () => {
    const t = lander({ agent: { pr: { ...PR, state: 'closed' } } });
    expect(await t.svc.autoOpenPr(t.agent)).toBe('skipped');
    const u = lander();
    const head = run(u.wt, 'rev-parse', 'HEAD').trim();
    u.gh.prLookup.mockResolvedValue({ pr: { state: 'closed', number: 7, url: PR.url, headSha: head } });
    expect(await u.svc.autoOpenPr(u.agent)).toBe('skipped');
    expect([...t.created, ...u.created]).toEqual([]);
    await t.svc.dispose();
    await u.svc.dispose();
  });

  it("an older agent's merged PR on a reused branch name does not stop the PR from opening", async () => {
    const t = lander();
    // The old PR's head: a commit the branch does not hold (made on main, which the branch started from).
    const old = run(t.wt, 'rev-parse', 'HEAD~1').trim();
    t.gh.prLookup.mockResolvedValueOnce({ pr: { state: 'merged', number: 3, url: 'https://github.com/o/r/pull/3', headSha: old } });
    expect(await t.svc.autoOpenPr(t.agent)).toBe('opened');
    expect(t.created).toEqual([expect.objectContaining({ head: 'oide/a1' })]);
    await t.svc.dispose();
  });
});

// Each test spawns a few dozen git processes (slow on Windows under a full parallel run).
describe('GitService one-click git flows (real repositories)', { timeout: 60_000 }, () => {
  const PR = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open' as const, checkedAt: 1 };
  const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const configure = (cwd: string) => {
    run(cwd, 'config', 'user.name', 't');
    run(cwd, 'config', 'user.email', 't@t.invalid');
    run(cwd, 'config', 'commit.gpgsign', 'false');
  };

  /** origin (bare), the project's main checkout, and an agent worktree on `oide/a1` (pushed to origin unless `pushed: false`). */
  function setup(opts: { status?: AgentSummary['status']; pr?: boolean; pushed?: boolean; cleanup?: 'after-7-days' | 'right-away' | 'never' } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'oide-flow-'));
    dirs.push(root);
    const bare = join(root, 'origin.git');
    const main = join(root, 'main');
    const wt = join(root, 'wt');
    run(root, 'init', '-q', '--bare', '-b', 'main', bare);
    run(root, 'init', '-q', '-b', 'main', main);
    configure(main);
    writeFileSync(join(main, 'f.txt'), 'base\n');
    run(main, 'add', '-A');
    run(main, 'commit', '-q', '-m', 'base');
    run(main, 'remote', 'add', 'origin', bare);
    run(main, 'push', '-q', '-u', 'origin', 'main');
    run(main, 'worktree', 'add', '-q', '-b', 'oide/a1', wt, 'main');
    if (opts.pushed !== false) run(wt, 'push', '-q', '-u', 'origin', 'oide/a1');
    const agent = {
      id: 'a1',
      projectId: 'p1',
      title: 'Agent a1',
      status: opts.status ?? 'ready-for-review',
      branch: 'oide/a1',
      baseRef: 'main',
      worktreePath: wt,
      ...(opts.pr ? { pr: PR } : {}),
    } as AgentSummary;
    const created: Array<{ head?: string; base?: string }> = [];
    const gh = {
      available: async () => true,
      prLookup: async () => ({}),
      prView: async () => undefined,
      prCreate: async (_cwd: string, o: { head?: string; base?: string }) => {
        created.push(o);
        return { url: PR.url };
      },
    };
    const kv = new Map<string, unknown>();
    const removeWorktreeOf = vi.fn(async (_id: string, _o?: { archivedOnly?: boolean; deleteBranch?: boolean }): Promise<boolean | 'recycled'> => false);
    const archiveMerged = vi.fn(async (_id: string, _o: { mergeCommit?: string; deleteWorktree: boolean }) => {});
    const warnings: unknown[][] = [];
    const project = { id: 'p1', name: 'P', path: main, trusted: true };
    const svc = new GitService({
      ctx: { log: { debug: () => {}, warn: (...a: unknown[]) => void warnings.push(a), error: () => {} }, emit: () => true } as never,
      store: {
        ui: { kv: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => void kv.set(k, v), delete: (k: string) => void kv.delete(k), keys: () => [...kv.keys()] } },
        // The agent as archived (Clean up worktrees reads its row).
        agents: { archivedWorktrees: () => [], get: (id: string) => (id === 'a1' ? { projectId: 'p1', summary: { ...agent, archived: { at: 1, reason: 'merged', worktreeRemoved: false } } } : undefined) },
      } as never,
      settings: { get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: opts.cleanup ?? 'after-7-days', autoFixPrs: { conflicts: true, ci: true } } }), onChange: () => () => {} } as never,
      worktrees: { list: async () => [] } as never,
      projects: { get: () => project, require: () => project } as never,
      agents: {
        list: () => [agent],
        get: () => agent,
        setDiff: () => {},
        setPr: () => {},
        setBaseConflict: (_id, c) => {
          if (c) agent.baseConflict = c;
          else delete agent.baseConflict;
        },
        setKeptBoth: () => {},
        setPushedTo: (_id, p) => {
          if (p) agent.pushedTo = p;
          else delete agent.pushedTo;
        },
      },
      archiveMerged,
      removeWorktreeOf,
      gh: gh as never,
    });
    /** Another clone pushes `oide/a1` with `file` set to `content`: the PR branch moved on GitHub. */
    const pushFromElsewhere = (file: string, content: string) => {
      const other = join(root, `other-${file}`);
      run(root, 'clone', '-q', '-b', 'oide/a1', bare, other);
      configure(other);
      writeFileSync(join(other, file), content);
      run(other, 'add', '-A');
      run(other, 'commit', '-q', '-m', `remote ${file}`);
      run(other, 'push', '-q', 'origin', 'oide/a1');
    };
    const onRemote = (path: string): string | undefined => {
      try {
        return run(bare, 'show', `oide/a1:${path}`);
      } catch {
        return undefined;
      }
    };
    return { svc, agent, bare, main, wt, created, kv, removeWorktreeOf, archiveMerged, warnings, pushFromElsewhere, onRemote };
  }

  describe('mergeLocal of work nobody read (merging from the line)', () => {
    /** The agent committed `file`, and the gate verified its worktree as it is then. */
    async function verified(file = 'work.txt') {
      const t = setup({ pushed: false });
      mkdirSync(dirname(join(t.wt, file)), { recursive: true });
      writeFileSync(join(t.wt, file), 'work\n');
      run(t.wt, 'add', '-A');
      run(t.wt, 'commit', '-q', '-m', 'work');
      const fp = await worktreeFingerprint(t.wt);
      const landing = { verified: async () => ((await worktreeFingerprint(t.wt)) === fp ? fp : undefined), needsPerson: async () => false };
      t.svc.landing = landing;
      const before = run(t.main, 'rev-parse', 'HEAD');
      return { ...t, landing, refused: async (why: RegExp) => {
        await expect(t.svc.mergeLocal('a1', { unread: true })).rejects.toThrow(why);
        expect(run(t.main, 'rev-parse', 'HEAD')).toBe(before);
      } };
    }

    it('merges exactly the verified commit', async () => {
      const t = await verified();
      const sha = run(t.wt, 'rev-parse', 'HEAD');
      expect(await t.svc.mergeLocal('a1', { unread: true })).toMatchObject({ ok: true });
      expect(run(t.main, 'rev-parse', 'HEAD^2')).toBe(sha);
      expect(run(t.main, 'log', '-1', '--format=%s').trim()).toBe('Merge oide/a1 (Agent a1)');
    });

    it('refuses a worktree edited since, where Review still merges it', async () => {
      const t = await verified();
      writeFileSync(join(t.wt, 'work.txt'), 'edited by hand\n');
      await t.refused(/changed since it was verified/);
      expect(await t.svc.mergeLocal('a1')).toMatchObject({ ok: true });
    });

    it('refuses when the branch is not what the worktree has checked out', async () => {
      const t = await verified();
      run(t.wt, 'checkout', '-q', '--detach');
      run(t.main, 'branch', '-f', 'oide/a1', 'main');
      await t.refused(/changed since it was verified/);
    });

    it('refuses files that configure agents, git or MCP, also one that was renamed away', async () => {
      await (await verified('.claude/settings.json')).refused(/configure agents, git or MCP/);
      const t = setup({ pushed: false });
      writeFileSync(join(t.main, '.mcp.json'), '{ "servers": {} }\n');
      run(t.main, 'add', '-A');
      run(t.main, 'commit', '-q', '-m', 'mcp');
      run(t.wt, 'merge', '-q', 'main');
      run(t.wt, 'mv', '.mcp.json', 'old.json');
      run(t.wt, 'commit', '-q', '-m', 'move');
      t.svc.landing = { verified: () => worktreeFingerprint(t.wt), needsPerson: async () => false };
      await expect(t.svc.mergeLocal('a1', { unread: true })).rejects.toThrow(/configure agents, git or MCP/);
    });

    it('refuses what needs a person, and what cannot be checked', async () => {
      const t = await verified();
      t.svc.landing = { ...t.landing, needsPerson: async () => true };
      await t.refused(/needs a person/);
      t.svc.landing = undefined;
      await t.refused(/changed since it was verified/);
    });
  });

  it('fetchBranch (Autopilot holding on main): fetches only that branch into origin/<b>; the local main stays', async () => {
    const t = setup({ pushed: false });
    const local = run(t.main, 'rev-parse', 'main').trim();
    // A fix merged on GitHub, and another branch pushed there.
    const other = join(dirname(t.bare), 'other-main');
    run(dirname(t.bare), 'clone', '-q', '-b', 'main', t.bare, other);
    configure(other);
    writeFileSync(join(other, 'fix.txt'), 'fixed\n');
    run(other, 'add', '-A');
    run(other, 'commit', '-q', '-m', 'fix');
    run(other, 'push', '-q', 'origin', 'main');
    run(other, 'push', '-q', 'origin', 'main:oide/elsewhere');
    const fixed = run(other, 'rev-parse', 'HEAD').trim();
    expect(await t.svc.fetchBranch('p1', 'main')).toBe(true);
    expect(run(t.main, 'rev-parse', 'origin/main').trim()).toBe(fixed);
    expect(run(t.main, 'rev-parse', 'main').trim()).toBe(local);
    expect(() => run(t.main, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/oide/elsewhere')).toThrow();
    // Nothing new: false.
    expect(await t.svc.fetchBranch('p1', 'main')).toBe(false);
    expect(await t.svc.fetchBranch('p1', '-bad')).toBe(false);
  });

  it('Open pull request commits the files the agent left uncommitted, so the PR has the whole reviewed change', async () => {
    const t = setup({ pushed: false });
    writeFileSync(join(t.wt, 'new.txt'), 'agent work\n');
    const r = await t.svc.openPr('a1');
    expect(r).toMatchObject({ url: PR.url, number: 7 });
    expect(t.created).toEqual([expect.objectContaining({ head: 'oide/a1', base: 'main' })]);
    expect(t.onRemote('new.txt')).toBe('agent work\n');
    expect(run(t.wt, 'status', '--porcelain').trim()).toBe('');
    expect(run(t.wt, 'log', '-1', '--format=%B')).toContain('Oide-Agent: Agent a1');
    await t.svc.dispose();
  });

  it('Open pull request and Merge refuse to commit under an agent that is still writing files', async () => {
    const t = setup({ status: 'running', pushed: false });
    writeFileSync(join(t.wt, 'half.txt'), 'half-written');
    await expect(t.svc.openPr('a1')).rejects.toThrow(/still working/);
    await expect(t.svc.mergeLocal('a1')).rejects.toThrow(/still working/);
    expect(run(t.wt, 'status', '--porcelain')).toContain('half.txt');
    expect(t.onRemote('half.txt')).toBeUndefined();
    await t.svc.dispose();
  });

  it('Push to PR takes in commits pushed to the PR branch elsewhere (a merge, never a rebase), then pushes', async () => {
    const t = setup({ pr: true });
    t.pushFromElsewhere('remote.txt', 'from GitHub\n');
    writeFileSync(join(t.wt, 'fix.txt'), 'ci fix\n');
    const r = await t.svc.pushToPr('a1');
    expect(r).toMatchObject({ number: 7, committed: true });
    expect(t.onRemote('remote.txt')).toBe('from GitHub\n');
    expect(t.onRemote('fix.txt')).toBe('ci fix\n');
    // The tip is a merge commit (itself + two parents): the remote history is kept as it was.
    expect(run(t.bare, 'rev-list', '--parents', '-1', 'oide/a1').trim().split(' ')).toHaveLength(3);
    await t.svc.dispose();
  });

  it('Push to PR reports conflicting remote commits, pushes nothing and leaves the worktree clean', async () => {
    const t = setup({ pr: true });
    t.pushFromElsewhere('f.txt', 'theirs\n');
    writeFileSync(join(t.wt, 'f.txt'), 'ours\n');
    await expect(t.svc.pushToPr('a1')).rejects.toThrow(/conflict with this worktree \(f\.txt\)/);
    expect(run(t.wt, 'status', '--porcelain').trim()).toBe('');
    // HEAD is the agent's own commit (one parent), not a half-done merge.
    expect(run(t.wt, 'rev-list', '--parents', '-1', 'HEAD').trim().split(' ')).toHaveLength(2);
    expect(t.onRemote('f.txt')).toBe('theirs\n');
    await t.svc.dispose();
  });

  it('a rejected push under a working agent merges nothing and says why', async () => {
    const t = setup({ pr: true, status: 'running' });
    t.pushFromElsewhere('remote.txt', 'from GitHub\n');
    writeFileSync(join(t.wt, 'more.txt'), 'x\n');
    run(t.wt, 'add', '-A');
    run(t.wt, 'commit', '-q', '-m', 'agent commit');
    const head = run(t.wt, 'rev-parse', 'HEAD').trim();
    await expect(t.svc.pushToPr('a1')).rejects.toThrow(/still working, so oIDE did not merge them/);
    expect(run(t.wt, 'rev-parse', 'HEAD').trim()).toBe(head);
    await t.svc.dispose();
  });

  it('an agent that pushed its work to a PR opened before it gets that PR (pushedTo), with no network', async () => {
    const t = setup({ pushed: false });
    const looked: string[] = [];
    (t.svc.gh as unknown as { prView: (cwd: string, b: string) => Promise<unknown> }).prView = async (_cwd, b) => {
      looked.push(b);
      return b === 'feat/roles' ? { state: 'open', number: 150, url: 'https://github.com/o/r/pull/150' } : undefined;
    };
    writeFileSync(join(t.wt, 'fix.txt'), 'resolved\n');
    run(t.wt, 'add', '-A');
    run(t.wt, 'commit', '-q', '-m', 'resolve the PR conflicts');
    // Not pushed anywhere yet: nothing to say.
    expect(await t.svc.notePushedTo('a1')).toBeUndefined();
    expect(looked).toEqual([]);
    // The agent pushes its HEAD to the PR's branch (git moves origin/feat/roles with it).
    run(t.wt, 'push', '-q', 'origin', 'HEAD:feat/roles');
    expect(await t.svc.notePushedTo('a1')).toMatchObject({ remote: 'origin', branch: 'feat/roles', pr: { number: 150, state: 'open' } });
    expect(t.agent.pushedTo?.pr?.url).toBe('https://github.com/o/r/pull/150');
    // A commit after the push keeps it: the work is still that PR's.
    writeFileSync(join(t.wt, 'more.txt'), 'more\n');
    run(t.wt, 'add', '-A');
    run(t.wt, 'commit', '-q', '-m', 'more');
    expect(await t.svc.notePushedTo('a1')).toMatchObject({ branch: 'feat/roles', pr: { number: 150 } });
    await t.svc.dispose();
  });

  it('an agent with an open PR of its own is never marked as pushed elsewhere', async () => {
    const t = setup({ pr: true });
    writeFileSync(join(t.wt, 'x.txt'), 'x\n');
    run(t.wt, 'add', '-A');
    run(t.wt, 'commit', '-q', '-m', 'x');
    run(t.wt, 'push', '-q', 'origin', 'HEAD:other');
    expect(await t.svc.notePushedTo('a1')).toBeUndefined();
    expect(t.agent.pushedTo).toBeUndefined();
    await t.svc.dispose();
  });

  it('Open pull request with a PR already open pushes the commits of a working agent and returns that PR', async () => {
    const t = setup({ status: 'running' });
    (t.svc.gh as unknown as { prLookup: () => Promise<unknown> }).prLookup = async () => ({ pr: { state: 'open', number: 7, url: PR.url } });
    writeFileSync(join(t.wt, 'done.txt'), 'committed\n');
    run(t.wt, 'add', '-A');
    run(t.wt, 'commit', '-q', '-m', 'agent commit');
    writeFileSync(join(t.wt, 'wip.txt'), 'still writing');
    expect(await t.svc.openPr('a1')).toMatchObject({ number: 7, existing: true });
    expect(t.onRemote('done.txt')).toBe('committed\n');
    expect(t.onRemote('wip.txt')).toBeUndefined();
    expect(run(t.wt, 'status', '--porcelain')).toContain('wip.txt');
    await t.svc.dispose();
  });

  it('mergeMainIntoBranch (local landing): a real conflict aborts the merge, leaves the worktree as it was and sets Conflicts with main', async () => {
    const t = setup({ pushed: false });
    writeFileSync(join(t.wt, 'f.txt'), 'the branch says this\n');
    run(t.wt, 'add', '-A');
    run(t.wt, 'commit', '-q', '-m', 'branch edit');
    const head = run(t.wt, 'rev-parse', 'HEAD').trim();
    writeFileSync(join(t.main, 'f.txt'), 'main says that\n');
    run(t.main, 'add', '-A');
    run(t.main, 'commit', '-q', '-m', 'main edit');
    const sha = run(t.main, 'rev-parse', 'HEAD').trim();
    const r = await t.svc.mergeMainIntoBranch('a1', 'main', sha);
    expect(r).toMatchObject({ ok: false, conflicts: ['f.txt'], merged: false });
    expect(run(t.wt, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(run(t.wt, 'status', '--porcelain').trim()).toBe('');
    expect(readFileSync(join(t.wt, 'f.txt'), 'utf8')).toBe('the branch says this\n');
    // What Ask to resolve › keep-current sends: the local base branch at that commit, and the files.
    expect(t.agent.baseConflict).toMatchObject({ target: 'main', targetSha: sha, files: ['f.txt'], binary: [], submodules: [] });
    // Once main comes in cleanly (here: the person resolved it by hand), it is cleared.
    run(t.wt, 'merge', '-q', '-X', 'ours', '--no-edit', sha);
    expect(await t.svc.mergeMainIntoBranch('a1', 'main', sha)).toMatchObject({ ok: true, merged: false });
    expect(t.agent.baseConflict).toBeUndefined();
    await t.svc.dispose();
  });

  it('mergeMainIntoBranch (local landing): an add/add conflict with keep-both on is resolved and sets no Conflicts with main', async () => {
    const t = setup({ pushed: false });
    writeFileSync(join(t.wt, 'f.txt'), 'base\nrow from the agent\n');
    run(t.wt, 'add', '-A');
    run(t.wt, 'commit', '-q', '-m', 'branch row');
    writeFileSync(join(t.main, 'f.txt'), 'base\nrow from main\n');
    run(t.main, 'add', '-A');
    run(t.main, 'commit', '-q', '-m', 'main row');
    const sha = run(t.main, 'rev-parse', 'HEAD').trim();
    expect(await t.svc.mergeMainIntoBranch('a1', 'main', sha)).toEqual({ ok: true, conflicts: [], merged: true });
    expect(readFileSync(join(t.wt, 'f.txt'), 'utf8')).toBe('base\nrow from main\nrow from the agent\n');
    expect(t.agent.baseConflict).toBeUndefined();
    await t.svc.dispose();
  });

  it('Clean up "After 7 days" keeps a merged agent on the list when removing its worktree fails, and retries (an older version’s merged: key)', async () => {
    const t = setup();
    const now = Date.now();
    t.kv.set('merged:a1', now - 8 * 24 * 60 * 60_000);
    t.removeWorktreeOf.mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }));
    expect(await t.svc.sweepArchived(now)).toEqual([]);
    // Kept with its try count and backoff for the background sweep (every 5 minutes).
    expect(t.kv.get('wtcleanup:a1')).toEqual({ at: now - 8 * 24 * 60 * 60_000, reason: 'merged', tries: 1, nextAt: now + 5 * 60_000 });
    t.removeWorktreeOf.mockResolvedValueOnce(true);
    expect(await t.svc.sweepArchived(now)).toEqual(['a1']);
    expect(t.kv.has('wtcleanup:a1')).toBe(false);
    await t.svc.dispose();
  });

  it('Clean up "Right away": Merge answers once the agent is archived and deletes its worktree after, in the background', async () => {
    const t = setup({ cleanup: 'right-away' });
    writeFileSync(join(t.wt, 'work.txt'), 'agent work\n');
    let finishDelete: (v: boolean) => void = () => {};
    t.removeWorktreeOf.mockImplementationOnce(() => new Promise<boolean>((r) => (finishDelete = r)));
    // A delete of tens of thousands of node_modules files that has not finished yet: Merge does not wait for it.
    const r = await t.svc.mergeLocal('a1');
    expect(r.ok).toBe(true);
    expect(run(t.main, 'show', 'HEAD:work.txt')).toBe('agent work\n');
    expect(t.archiveMerged).toHaveBeenCalledWith('a1', { mergeCommit: r.sha, deleteWorktree: false });
    // Fully merged: the branch goes with the folder.
    await vi.waitFor(() => expect(t.removeWorktreeOf).toHaveBeenCalledWith('a1', { archivedOnly: true, deleteBranch: true }));
    // Until the folder is gone, the next start's sweep would finish the delete.
    expect(t.kv.get('wtcleanup:a1')).toEqual({ at: expect.any(Number), reason: 'merged' });
    finishDelete(true);
    await vi.waitFor(() => expect(t.kv.has('wtcleanup:a1')).toBe(false));
    await t.svc.dispose();
  });

  it('Clean up "Right away": a delete that failed after a merge is finished by the next start', async () => {
    const t = setup({ cleanup: 'right-away' });
    writeFileSync(join(t.wt, 'work.txt'), 'agent work\n');
    t.removeWorktreeOf.mockRejectedValueOnce(new Error('disk gone'));
    expect((await t.svc.mergeLocal('a1')).ok).toBe(true);
    await vi.waitFor(() => expect(t.warnings).toHaveLength(1));
    expect(t.kv.has('wtcleanup:a1')).toBe(true);
    t.removeWorktreeOf.mockResolvedValueOnce(true);
    expect(await t.svc.sweepArchived()).toEqual(['a1']);
    expect(t.kv.has('wtcleanup:a1')).toBe(false);
    await t.svc.dispose();
  });
});

describe('GitService auto-merge through the forge (ADR 0038)', () => {
  const PR_URL = 'https://github.com/o/r/pull/12';
  const sha = (n: number) => 'b'.repeat(39) + n.toString(16);
  const tree = (n: number) => 'c'.repeat(39) + n.toString(16);
  const VERIFIED = (n = 1) => ({ state: 'verified' as const, round: 0, maxRounds: 3, checks: 'passed' as const, reviewer: 'off' as const, startedAt: 1, finishedAt: 2, fingerprint: tree(n) });
  const prOf = (extra: Partial<AgentPrInfo> = {}): AgentPrInfo => ({ number: 12, url: PR_URL, state: 'open', headSha: sha(1), baseBranch: 'main', autoMerge: { on: false }, checkedAt: 1, ...extra });
  type Rules = { state: 'protected' | 'unprotected' | 'unknown'; requiredChecks: number; requiredReviews: number; error?: string };
  const PROTECTED: Rules = { state: 'protected', requiredChecks: 1, requiredReviews: 0 };

  /**
   * A GitService over fakes: a Verified agent in its own (existing) worktree whose PR #12 oIDE opened,
   * the project's switch on (squash), a protected `main`, and commit trees from `trees` (sha → tree).
   */
  function merger(
    opts: {
      cfg?: { on?: boolean; method?: 'squash' | 'merge' | 'rebase'; withoutRequiredChecks?: boolean } | null;
      trusted?: boolean;
      agent?: Partial<AgentSummary>;
      opened?: boolean;
      needsPerson?: boolean;
      rules?: Rules;
      online?: boolean;
      /** Settings › Agents › Fix pull requests › conflicts on. */
      autoFix?: boolean;
    } = {},
  ) {
    const wt = mkdtempSync(join(tmpdir(), 'oide-automerge-'));
    dirs.push(wt);
    const agent = { id: 'a1', projectId: 'p1', title: 'Agent a1', status: 'ready-for-review', branch: 'oide/a1', baseRef: 'main', worktreePath: wt, verification: VERIFIED(), pr: prOf(), ...opts.agent } as AgentSummary;
    const kv = new Map<string, unknown>();
    if (opts.opened !== false) kv.set('pr-opened:a1', { number: 12 });
    const notes: Array<{ level: string; message: string }> = [];
    const tracked: Array<[string, unknown]> = [];
    const trees = new Map<string, string>([[sha(1), tree(1)]]);
    const treeFails = { current: false };
    const online = { current: opts.online ?? true };
    let clock = 1_000_000;
    const rules = { current: opts.rules ?? PROTECTED };
    const sent: UserMessage[] = [];
    const gh = {
      available: async () => true,
      prLookup: async () => ({}),
      branchRules: vi.fn(async () => rules.current),
      prMerge: vi.fn(async (_cwd: string, _n: number, _o: { method: string; headSha: string }) => true),
      prAutoMergeOff: vi.fn(async (_cwd: string, _n: number) => true),
    };
    const autoMerge: Record<string, unknown> = opts.cfg === null ? {} : { p1: { on: true, method: 'squash', withoutRequiredChecks: false, ...opts.cfg } };
    const project = { id: 'p1', name: 'P', path: join(tmpdir(), 'oide-not-the-worktree'), trusted: opts.trusted ?? true };
    const svc = new GitService({
      ctx: {
        log: { debug: () => {}, warn: () => {}, error: () => {} },
        emit: (e: string, p: { level: string; message: string }) => (e === 'notify' && notes.push(p), true),
        telemetry: { service: { track: (n: string, p: unknown) => void tracked.push([n, p]) } },
      } as never,
      store: { ui: { kv: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => void kv.set(k, JSON.parse(JSON.stringify(v))), delete: (k: string) => void kv.delete(k) } } } as never,
      settings: { get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: 'never', autoFixPrs: { conflicts: opts.autoFix ?? false, ci: false }, landing: { openPr: 'never', autoMerge } } }), onChange: () => () => {} } as never,
      worktrees: {} as never,
      projects: { get: () => project, require: () => project } as never,
      agents: {
        list: () => [agent],
        get: () => agent,
        setDiff: () => {},
        setPr: (_id, pr) => {
          if (pr) agent.pr = pr;
          else delete agent.pr;
        },
        setPrFix: (_id, fix) => {
          if (fix) agent.prFix = fix;
          else delete agent.prFix;
        },
        send: async (_id, msg) => void sent.push(msg),
      },
      archiveMerged: async () => {},
      removeWorktreeOf: async () => false,
      gh: gh as never,
      isOnline: () => online.current,
      treeOf: async (_cwd, s) => {
        if (treeFails.current) throw new Error('git: index.lock exists');
        return trees.get(s);
      },
      now: () => clock,
    });
    const needsPerson = vi.fn(async () => opts.needsPerson ?? false);
    svc.landing = { verified: async () => undefined, needsPerson };
    /** A new head on the PR (what the watcher stores, then hands to onPr). */
    const look = (extra: Partial<AgentPrInfo> = {}) => {
      const pr = prOf({ ...extra, autoMerge: extra.autoMerge ?? agent.pr?.autoMerge ?? { on: false } });
      agent.pr = { ...pr, ...(agent.pr?.autoMerge?.byOide && pr.autoMerge?.on ? { autoMerge: { ...pr.autoMerge, byOide: true as const } } : {}) };
      return svc.autoMergePr(agent, pr);
    };
    const advance = (ms: number) => void (clock += ms);
    return { svc, agent, kv, gh, notes, tracked, trees, treeFails, online, rules, look, advance, project, needsPerson, autoMerge, wt, sent };
  }

  it('switch on, protected base, verified PR opened by oIDE: asks once with --auto and the method; the badge shows it', async () => {
    const t = merger({ cfg: { method: 'rebase' } });
    expect(await t.look()).toBe('requested');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    expect(t.gh.prMerge).toHaveBeenCalledWith(t.wt, 12, { method: 'rebase', headSha: sha(1) });
    expect(t.agent.pr?.autoMerge).toEqual({ on: true, method: 'rebase', byOide: true });
    expect(t.notes).toEqual([expect.objectContaining({ level: 'info', message: 'Asked GitHub to merge PR #12 (Agent a1) when its checks pass' })]);
    expect(t.tracked).toEqual([['pr_auto_merge', { outcome: 'requested' }]]);
    expect(t.kv.get('automerge:a1')).toEqual({ pr: 12, requestedHead: sha(1), failed: [] });
    // The next lookups see it on: nothing more.
    expect(await t.look({ autoMerge: { on: true, method: 'rebase' } })).toBe('skipped');
    expect(t.agent.pr?.autoMerge?.byOide).toBe(true);
    // Someone turned it off on GitHub for this same head: oIDE does not ask again for it.
    expect(await t.look({ autoMerge: { on: false } })).toBe('skipped');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    await t.svc.dispose();
  });

  it('end to end: a conflicting PR goes to the agent, its fix is Verified and pushed, then auto-merge is asked again', async () => {
    const t = merger({ autoFix: true });
    // The worktree has `origin/main` to predict the PR's conflicts against.
    const git = (...a: string[]) => execFileSync('git', a, { cwd: t.wt, stdio: 'ignore' });
    git('init', '-q', '-b', 'oide/a1');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@t.invalid');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(t.wt, 'f.txt'), 'x\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    let gate: 'push' | 'wait' | 'hand-over' = 'push';
    t.svc.prGate = () => gate;
    /** One PR lookup, as the watcher runs it: PR auto-fix, then auto-merge. */
    const lookup = async (extra: Partial<AgentPrInfo>) => {
      await t.svc.autoFixPr(t.agent, prOf({ ...extra, autoMerge: extra.autoMerge ?? t.agent.pr?.autoMerge ?? { on: false } }));
      return t.look(extra);
    };
    // Verified and clean: oIDE asks GitHub to merge it.
    expect(await lookup({ mergeable: 'mergeable' })).toBe('requested');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    // main moved and the PR conflicts: the conflicts go to the agent, and oIDE's auto-merge request is turned off.
    expect(await lookup({ mergeable: 'conflicting', autoMerge: { on: true, method: 'squash' } })).toBe('turned_off');
    expect(t.sent).toEqual([expect.objectContaining({ kind: 'merge-conflicts', pr: 12, target: 'origin/main' })]);
    expect(t.agent.prFix).toMatchObject({ kind: 'conflicts', submitted: false });
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledTimes(1);
    // While the PR conflicts and the fix is under way, nothing is asked.
    expect(await lookup({ mergeable: 'conflicting' })).toBe('skipped');
    // The agent resolves and submits; the gate checks the new work.
    t.agent.status = 'running';
    t.agent.verification = { ...VERIFIED(), state: 'checking' };
    t.svc.noteSummary({ ...t.agent });
    t.svc.notePrFixSubmitted('a1');
    t.agent.status = 'ready-for-review';
    gate = 'wait';
    t.svc.noteSummary({ ...t.agent });
    const push = vi.spyOn(t.svc, 'pushToPr').mockImplementation(async () => ({ url: PR_URL, number: 12, state: 'open', committed: false, pushed: 1 }));
    await new Promise((r) => setTimeout(r, 10));
    expect(push).not.toHaveBeenCalled();
    // Verified: the fix is pushed to the PR (a new head whose tree is the verified one).
    t.agent.verification = VERIFIED(2);
    t.trees.set(sha(2), tree(2));
    gate = 'push';
    t.svc.noteSummary({ ...t.agent });
    await vi.waitFor(() => expect(t.agent.prFix).toBeUndefined());
    expect(push).toHaveBeenCalledTimes(1);
    expect(t.notes.some((n) => n.message === "Pushed Agent a1's conflict fix to PR #12")).toBe(true);
    // The next lookup sees the pushed head, clean: auto-merge is asked again, for that head.
    expect(await lookup({ headSha: sha(2), mergeable: 'mergeable', autoMerge: { on: false } })).toBe('requested');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(2);
    expect(t.gh.prMerge).toHaveBeenLastCalledWith(t.wt, 12, { method: 'squash', headSha: sha(2) });
    expect(t.sent).toHaveLength(1);
    await t.svc.dispose();
  });

  it('never asks for a draft, a PR oIDE did not open, an unverified or different head, work that needs a person, or a busy agent', async () => {
    const cases = [
      merger({ agent: { pr: prOf({ state: 'draft' }) } }),
      merger({ opened: false }),
      merger({ agent: { verification: { ...VERIFIED(), state: 'failed' } } }),
      merger({ agent: { verification: { ...VERIFIED(), state: 'needs-person' } } }),
      merger({ agent: { verification: { ...VERIFIED(), state: 'checks-missing', missing: 'not-run', checks: 'skipped' } } }),
      merger({ agent: { verification: VERIFIED(9) } }), // the PR head is not the verified tree
      merger({ needsPerson: true }),
      merger({ agent: { status: 'running' } }),
      merger({ agent: { prFix: { kind: 'ci', pr: 12, headSha: sha(1), sentAt: 1, attempt: 1, submitted: false } } }),
    ];
    for (const [i, t] of cases.entries()) {
      const draft = i === 0;
      expect(await (draft ? t.svc.autoMergePr(t.agent, prOf({ state: 'draft' })) : t.look())).toBe('skipped');
      expect(t.gh.prMerge).not.toHaveBeenCalled();
      expect(t.gh.prAutoMergeOff).not.toHaveBeenCalled();
      expect(t.notes).toEqual([]);
      await t.svc.dispose();
    }
  });

  it('main stays green: while the base branch is red nothing new is asked (said and counted once per head); green again asks', async () => {
    const t = merger();
    const red = { current: true };
    const seen: Array<[string, string]> = [];
    t.svc.mainCiHold = (projectId, base) => (seen.push([projectId, base]), red.current);
    expect(await t.look()).toBe('held_main_red');
    expect(await t.look()).toBe('held_main_red');
    expect(seen[0]).toEqual(['p1', 'main']);
    expect(t.gh.prMerge).not.toHaveBeenCalled();
    expect(t.tracked).toEqual([['pr_auto_merge', { outcome: 'held_main_red' }]]);
    expect(t.notes).toEqual([expect.objectContaining({ level: 'info', message: expect.stringMatching(/^main is failing CI, so oIDE waits to ask GitHub to merge PR #12/) })]);
    red.current = false;
    expect(await t.look()).toBe('requested');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    await t.svc.dispose();
  });

  it("main stays green: a background round looks at main's CI before its PR poll, so the auto-merge sees this round's state", async () => {
    const t = merger();
    const order: string[] = [];
    (t.svc as unknown as { fetchRoundNow: () => Promise<void> }).fetchRoundNow = async () => void order.push('fetch');
    t.svc.mainCiPoll = async () => void order.push('main-ci');
    t.svc.afterFetch = async () => void order.push('issues');
    const poll = vi.spyOn(t.svc.prs, 'poll').mockImplementation(async () => (order.push('prs'), { checked: 0 }));
    await t.svc.fetchAll();
    expect(order).toEqual(['fetch', 'main-ci', 'prs', 'issues']);
    poll.mockRestore();
    await t.svc.dispose();
  });

  it('a head commit oIDE does not have locally cannot be checked: not asked', async () => {
    const t = merger();
    expect(await t.look({ headSha: sha(5) })).toBe('skipped');
    expect(t.gh.prMerge).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('off by default, and never in an untrusted project, offline, or with a gh too old to say whether auto-merge is on', async () => {
    const cases = [merger({ cfg: null }), merger({ cfg: { on: false } }), merger({ trusted: false }), merger({ online: false })];
    for (const t of cases) {
      expect(await t.look()).toBe('skipped');
      expect(t.gh.prMerge).not.toHaveBeenCalled();
      expect(t.gh.branchRules).not.toHaveBeenCalled();
      await t.svc.dispose();
    }
    const old = merger();
    const pr = prOf();
    delete pr.autoMerge;
    expect(await old.svc.autoMergePr(old.agent, pr)).toBe('skipped');
    expect(old.gh.prMerge).not.toHaveBeenCalled();
    await old.svc.dispose();
  });

  it('the guard: an unprotected base branch or unreadable rules are refused (once counted, cached an hour) unless "Merge even without required checks" is on', async () => {
    for (const state of ['unprotected', 'unknown'] as const) {
      const t = merger({ rules: { state, requiredChecks: 0, requiredReviews: 0 } });
      expect(await t.look()).toBe('refused_unprotected');
      expect(await t.look()).toBe('refused_unprotected');
      expect(t.gh.prMerge).not.toHaveBeenCalled();
      expect(t.gh.branchRules).toHaveBeenCalledTimes(1);
      expect(t.tracked).toEqual([['pr_auto_merge', { outcome: 'refused_unprotected' }]]);
      // Settings shows what oIDE found.
      expect((await t.svc.autoMergeGuard('p1')).bases).toEqual([]); // no remote in this fake: gh is idle
      // An hour later the rules are read again; protection added meanwhile lets it ask.
      t.rules.current = PROTECTED;
      t.advance(60 * 60_000 + 1);
      expect(await t.look()).toBe('requested');
      expect(t.gh.branchRules).toHaveBeenCalledTimes(2);
      await t.svc.dispose();
    }
    const solo = merger({ cfg: { withoutRequiredChecks: true }, rules: { state: 'unprotected', requiredChecks: 0, requiredReviews: 0 } });
    expect(await solo.look()).toBe('requested');
    await solo.svc.dispose();
  });

  it('a new unverified commit turns auto-merge off; it is asked again once the new head is verified', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    // The user pushed sha(2): GitHub keeps auto-merge on, but that commit was never verified.
    t.trees.set(sha(2), tree(2));
    expect(await t.look({ headSha: sha(2), autoMerge: { on: true, method: 'squash' } })).toBe('turned_off');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledWith(t.wt, 12);
    expect(t.agent.pr?.autoMerge).toEqual({ on: false });
    expect(t.tracked.at(-1)).toEqual(['pr_auto_merge', { outcome: 'turned_off_stale' }]);
    expect(t.notes.at(-1)).toMatchObject({ level: 'info', message: expect.stringContaining('turned its auto-merge off') });
    // Still unverified: nothing more.
    expect(await t.look({ headSha: sha(2), autoMerge: { on: false } })).toBe('skipped');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    // The gate passes on the new work: asked again for the new head.
    t.agent.verification = VERIFIED(2);
    expect(await t.look({ headSha: sha(2), autoMerge: { on: false } })).toBe('requested');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(2);
    expect(t.kv.get('automerge:a1')).toMatchObject({ requestedHead: sha(2) });
    await t.svc.dispose();
  });

  it("the landing guard: never asks to merge work whose card is in Won't do, and turns off a request it made once the card is closed", async () => {
    const closed = { current: true };
    const t = merger();
    t.svc.landing = { ...t.svc.landing!, cardClosed: async () => closed.current };
    expect(await t.look()).toBe('skipped');
    expect(t.gh.prMerge).not.toHaveBeenCalled();
    closed.current = false;
    expect(await t.look()).toBe('requested');
    // The person moves the card to Won't do: oIDE's request is turned off on GitHub.
    closed.current = true;
    expect(await t.look({ autoMerge: { on: true, method: 'squash' } })).toBe('turned_off');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledWith(t.wt, 12);
    expect(t.notes.at(-1)).toMatchObject({ level: 'info', message: 'The card of PR #12 was closed, so oIDE turned its auto-merge off.' });
    expect(t.tracked).toContainEqual(['board_change_reached_agent', { kind: 'landing_refused', autopilot: false }]);
    expect(await t.look({ autoMerge: { on: false } })).toBe('skipped');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    await t.svc.dispose();
  });

  it('never asks to merge work Verified with its checks skipped while the project declares checks, and turns off a request it made', async () => {
    const declared = { current: true };
    const t = merger({ agent: { verification: { ...VERIFIED(), checks: 'skipped', reviewer: 'pass' } } });
    const uncheckedDeclared = vi.fn(async () => declared.current);
    t.svc.landing = { ...t.svc.landing!, uncheckedDeclared };
    expect(await t.look()).toBe('skipped');
    expect(t.gh.prMerge).not.toHaveBeenCalled();
    expect(uncheckedDeclared).toHaveBeenCalledWith('a1');
    // A project that declares no checks: "checks skipped" is right there, and it may merge.
    declared.current = false;
    expect(await t.look()).toBe('requested');
    // The project declares checks after all (or oIDE cannot tell): oIDE's request is turned off.
    t.svc.landing = { ...t.svc.landing!, uncheckedDeclared: async () => Promise.reject(new Error('git failed')) };
    expect(await t.look({ autoMerge: { on: true, method: 'squash' } })).toBe('turned_off');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledWith(t.wt, 12);
    await t.svc.dispose();
  });

  it('a CI fix on its way through the gate turns it off too, even with the switch since turned off', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    t.autoMerge.p1 = { on: false, method: 'squash', withoutRequiredChecks: false };
    t.agent.prFix = { kind: 'ci', pr: 12, headSha: sha(1), sentAt: 1, attempt: 1, submitted: false };
    expect(await t.look({ autoMerge: { on: true } })).toBe('turned_off');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledTimes(1);
    await t.svc.dispose();
  });

  it('fails closed: when the verified head can no longer be checked (worktree gone), oIDE turns its request off', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    rmSync(t.wt, { recursive: true, force: true });
    expect(await t.look({ autoMerge: { on: true } })).toBe('turned_off');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledTimes(1);
    await t.svc.dispose();
  });

  it('a refused turn-off is said once and tried again later, never held back by the project backoff', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    // gh refused a request in this project meanwhile: the project backs off for new requests.
    (t.svc as unknown as { autoMergeBackoff: Map<string, unknown> }).autoMergeBackoff.set('p1', { failures: 5, until: Number.MAX_SAFE_INTEGER });
    t.trees.set(sha(2), tree(2));
    t.gh.prAutoMergeOff.mockRejectedValueOnce(new Error('gh pr merge --disable-auto failed: HTTP 502'));
    expect(await t.look({ headSha: sha(2), autoMerge: { on: true } })).toBe('failed');
    expect(t.notes.at(-1)).toMatchObject({ level: 'warning', message: expect.stringContaining('is no longer exactly the verified work, but oIDE could not turn it off on GitHub') });
    // Right away again: waits a little (no loop), says nothing more.
    expect(await t.look({ headSha: sha(2), autoMerge: { on: true } })).toBe('skipped');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledTimes(1);
    t.advance(2 * 60_000 + 1);
    expect(await t.look({ headSha: sha(2), autoMerge: { on: true } })).toBe('turned_off');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledTimes(2);
    expect(t.notes.filter((n) => n.level === 'warning')).toHaveLength(1);
    await t.svc.dispose();
  });

  it('a check that fails this time (git busy, the paths check throwing) neither asks nor turns off', async () => {
    const t = merger();
    t.treeFails.current = true;
    expect(await t.look()).toBe('skipped');
    expect(t.gh.prMerge).not.toHaveBeenCalled();
    t.treeFails.current = false;
    expect(await t.look()).toBe('requested');
    t.treeFails.current = true;
    expect(await t.look({ autoMerge: { on: true } })).toBe('skipped');
    t.treeFails.current = false;
    t.needsPerson.mockRejectedValueOnce(new Error('config unreadable'));
    expect(await t.look({ autoMerge: { on: true } })).toBe('skipped');
    expect(t.gh.prAutoMergeOff).not.toHaveBeenCalled();
    expect(t.notes.filter((n) => /turned its auto-merge off/.test(n.message))).toEqual([]);
    await t.svc.dispose();
  });

  it('the agent working again turns it off right away (noteSummary), not at the next PR lookup', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    expect(t.agent.pr?.autoMerge).toMatchObject({ on: true, byOide: true });
    t.agent.status = 'running';
    t.svc.noteSummary(t.agent);
    await vi.waitFor(() => expect(t.gh.prAutoMergeOff).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(t.agent.pr?.autoMerge).toEqual({ on: false }));
    await t.svc.dispose();
  });

  it('Turn off while a request is in flight: the person wins, auto-merge ends off', async () => {
    const t = merger();
    let release!: () => void;
    t.gh.prMerge.mockImplementationOnce(() => new Promise<boolean>((r) => (release = () => r(true))));
    const pending = t.look();
    await vi.waitFor(() => expect(t.gh.prMerge).toHaveBeenCalledTimes(1));
    await t.svc.autoMergeOff('a1');
    release();
    expect(await pending).toBe('skipped');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledTimes(2);
    expect(t.agent.pr?.autoMerge).toEqual({ on: false });
    expect(t.kv.get('automerge:a1')).toMatchObject({ personOff: true });
    expect(t.kv.get('automerge:a1')).not.toHaveProperty('requestedHead');
    await t.svc.dispose();
  });

  it('a paused agent whose PR head is not the verified work still has its auto-merge turned off', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    t.agent.status = 'paused';
    expect(await t.look({ autoMerge: { on: true } })).toBe('skipped'); // same verified head: left as it is
    t.trees.set(sha(2), tree(2));
    expect(await t.look({ headSha: sha(2), autoMerge: { on: true } })).toBe('turned_off');
    await t.svc.dispose();
  });

  it('trust taken away while a request is in flight: turned off again, by URL', async () => {
    const t = merger();
    let release!: () => void;
    t.gh.prMerge.mockImplementationOnce(() => new Promise<boolean>((r) => (release = () => r(true))));
    const pending = t.look();
    await vi.waitFor(() => expect(t.gh.prMerge).toHaveBeenCalledTimes(1));
    t.project.trusted = false;
    release();
    expect(await pending).toBe('skipped');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledWith(tmpdir(), PR_URL);
    expect(t.agent.pr?.autoMerge).toEqual({ on: false });
    await t.svc.dispose();
  });

  it('a Turn off gh refused keeps auto-merge watched: the next lookup turns it off, and a stale head still would', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    t.gh.prAutoMergeOff.mockRejectedValueOnce(new Error('HTTP 502'));
    await expect(t.svc.autoMergeOff('a1')).rejects.toThrow(/HTTP 502/);
    expect(t.kv.get('automerge:a1')).toMatchObject({ personOff: true, requestedHead: sha(1) });
    expect(await t.look({ autoMerge: { on: true } })).toBe('turned_off');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledTimes(2);
    expect(t.agent.pr?.autoMerge).toEqual({ on: false });
    // Never asked again for this PR.
    t.trees.set(sha(2), tree(2));
    t.agent.verification = VERIFIED(2);
    expect(await t.look({ headSha: sha(2), autoMerge: { on: false } })).toBe('skipped');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    await t.svc.dispose();
  });

  it('a project no longer watched while offline: no gh call, but a warning names each PR left on', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    t.online.current = false;
    expect(await t.svc.autoMergeOffForProject('p1')).toBe(0);
    expect(t.gh.prAutoMergeOff).not.toHaveBeenCalled();
    expect(t.notes.at(-1)).toMatchObject({ level: 'warning', message: expect.stringMatching(/^Offline: auto-merge oIDE asked for on PR #12 \(Agent a1\) is still on/) });
    await t.svc.dispose();
  });

  it('a project no longer watched only turns off auto-merge that is still on', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    t.agent.pr = { ...t.agent.pr!, autoMerge: { on: false } }; // GitHub turned it off itself
    expect(await t.svc.autoMergeOffForProject('p1')).toBe(0);
    expect(t.gh.prAutoMergeOff).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('a project that loses its trust: auto-merge oIDE asked for is turned off by URL, from outside the checkout', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    expect(await t.svc.autoMergeOffForProject('p1')).toBe(1);
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledWith(tmpdir(), PR_URL);
    expect(t.agent.pr?.autoMerge).toEqual({ on: false });
    expect(await t.svc.autoMergeOffForProject('p1')).toBe(0);
    await t.svc.dispose();
  });

  it('auto-merge a person turned on themselves is left alone', async () => {
    const t = merger({ agent: { status: 'running' } });
    expect(await t.look({ autoMerge: { on: true } })).toBe('skipped');
    expect(t.gh.prAutoMergeOff).not.toHaveBeenCalled();
    await t.svc.dispose();
  });

  it('gh refusing the request: one warning with its message, never asked again for that head, and the project backs off', async () => {
    const t = merger();
    t.gh.prMerge.mockRejectedValueOnce(new Error('gh pr merge failed: GraphQL: Auto merge is not allowed for this repository'));
    expect(await t.look()).toBe('failed');
    expect(t.notes).toEqual([expect.objectContaining({ level: 'warning', message: expect.stringContaining('Auto merge is not allowed for this repository') })]);
    expect(t.tracked).toEqual([['pr_auto_merge', { outcome: 'error' }]]);
    for (let i = 0; i < 5; i++) expect(await t.look()).toBe('skipped');
    // A new verified head while backing off: still not asked.
    t.trees.set(sha(2), tree(2));
    t.agent.verification = VERIFIED(2);
    expect(await t.look({ headSha: sha(2) })).toBe('skipped');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    expect(t.notes).toHaveLength(1);
    // After the backoff it is asked for the new head.
    t.advance(10 * 60_000 + 1);
    expect(await t.look({ headSha: sha(2) })).toBe('requested');
    await t.svc.dispose();
  });

  it('after the merge: counted when oIDE had asked, and the record is dropped', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    expect(await t.svc.autoMergePr(t.agent, prOf({ state: 'merged', mergeCommit: 'd'.repeat(40) }))).toBe('skipped');
    expect(t.tracked.at(-1)).toEqual(['pr_auto_merge', { outcome: 'merged' }]);
    expect(t.kv.has('automerge:a1')).toBe(false);
    await t.svc.dispose();
  });

  it('Review › Turn off: turns it off on GitHub, and oIDE never asks again for this PR', async () => {
    const t = merger();
    expect(await t.look()).toBe('requested');
    await t.svc.autoMergeOff('a1');
    expect(t.gh.prAutoMergeOff).toHaveBeenCalledWith(t.wt, 12);
    expect(t.agent.pr?.autoMerge).toEqual({ on: false });
    t.trees.set(sha(2), tree(2));
    t.agent.verification = VERIFIED(2);
    expect(await t.look({ headSha: sha(2), autoMerge: { on: false } })).toBe('skipped');
    expect(t.gh.prMerge).toHaveBeenCalledTimes(1);
    await t.svc.dispose();
  });

  it('a PR opened through the Open pull request button counts as opened by oIDE; its record is per PR number', async () => {
    const other = merger({ opened: false, agent: { pr: prOf({ openedBy: 'oide' }) } });
    expect(await other.svc.autoMergePr(other.agent, prOf())).toBe('requested');
    await other.svc.dispose();
    const wrong = merger({ opened: false });
    wrong.kv.set('pr-opened:a1', { number: 11 });
    expect(await wrong.look()).toBe('skipped');
    await wrong.svc.dispose();
  });
});

describe('GitService switchBranch', () => {
  function repoService(agents: AgentSummary[]) {
    const repo = mkdtempSync(join(tmpdir(), 'oide-git-switch-'));
    dirs.push(repo);
    const sh = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } });
    sh('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    sh('add', '-A');
    sh('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
    sh('branch', 'feature');
    const changed: string[] = [];
    const svc = new GitService({
      ctx: { log: { debug: () => {}, warn: () => {}, error: () => {} }, emit: (_e: string, p: { projectId: string }) => (changed.push(p.projectId), true) } as never,
      store: {} as never,
      settings: {} as never,
      worktrees: {} as never,
      projects: { require: () => ({ id: 'p1', name: 'demo', path: repo }) } as never,
      agents: { list: () => agents, get: () => undefined, setDiff: () => {} } as never,
      archiveMerged: async () => {},
      removeWorktreeOf: async () => false,
      debounceMs: 0,
    });
    return { svc, repo, sh, changed };
  }

  it('switches the main checkout, lists its branches and says it changed', async () => {
    const { svc, sh, changed } = repoService([]);
    expect((await svc.branches('p1')).local.map((b) => b.name).sort()).toEqual(['feature', 'main']);
    const sync = await svc.switchBranch('p1', 'feature', 'local');
    expect(sync.branch).toBe('feature');
    expect(sh('branch', '--show-current').trim()).toBe('feature');
    expect(changed).toContain('p1');
    await svc.dispose();
  });

  it('refuses while an agent works in the project folder', async () => {
    const holder = { id: 'a1', projectId: 'p1', title: 'Folder agent', status: 'running' } as unknown as AgentSummary;
    const { svc, repo, sh } = repoService([holder]);
    (holder as { worktreePath?: string }).worktreePath = repo;
    await expect(svc.switchBranch('p1', 'feature', 'local')).rejects.toThrow(/"Folder agent" works in the project folder/);
    expect(sh('branch', '--show-current').trim()).toBe('main');
    // A stopped one does not hold the folder.
    (holder as { status: string }).status = 'stopped';
    expect((await svc.switchBranch('p1', 'feature', 'local')).branch).toBe('feature');
    await svc.dispose();
  });
});

describe('GitService: a PR merged on the forge, Clean up "Right away", never loses its worktree delete', { timeout: 60_000 }, () => {
  const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  it('a delete that fails once (EBUSY) is finished by the next cleanup tick: folder gone, agent marked worktreeRemoved, no restart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oide-prmerged-'));
    dirs.push(root);
    const main = join(root, 'main');
    const wt = join(root, 'wt');
    run(root, 'init', '-q', '-b', 'main', main);
    for (const [k, v] of [['user.name', 't'], ['user.email', 't@t.invalid'], ['commit.gpgsign', 'false']] as const) run(main, 'config', k, v);
    writeFileSync(join(main, 'f.txt'), 'base\n');
    run(main, 'add', '-A');
    run(main, 'commit', '-q', '-m', 'base');
    run(main, 'worktree', 'add', '-q', '-b', 'oide/a1', wt, 'main');
    writeFileSync(join(wt, 'work.txt'), 'agent work\n');
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', 'agent work');

    // A program holds a file the first time (Windows); the second delete goes through.
    let deletes = 0;
    const deleteTree = vi.fn(async (path: string, o: { retries: number; delayMs: number }) => {
      if (deletes++ === 0) throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${path}'`), { code: 'EBUSY' });
      await removeTree(path, o);
    });
    const worktrees = new WorktreeManager({ appDataDir: join(root, 'appdata'), deleteTree });
    const agent = { id: 'a1', projectId: 'p1', title: 'Agent a1', status: 'ready-for-review', branch: 'oide/a1', baseRef: 'main', worktreePath: wt } as AgentSummary;
    let live = true;
    const row = { projectId: 'p1', summary: agent };
    const kv = new Map<string, unknown>();
    const tracked: Array<{ name: string; props: unknown }> = [];
    const warnings: unknown[][] = [];
    const project = { id: 'p1', name: 'P', path: main, trusted: true };
    const archiveMerged = vi.fn(async (_id: string, o: { mergeCommit?: string; deleteWorktree: boolean }) => {
      live = false;
      row.summary = { ...agent, archived: { at: Date.now(), reason: 'merged', ...(o.mergeCommit ? { mergeCommit: o.mergeCommit } : {}), worktreeRemoved: false } };
    });
    // As AgentsService.removeWorktreeOf: the folder goes, then the row says so.
    const removeWorktreeOf = vi.fn(async (_id: string, o: { archivedOnly?: boolean; deleteBranch?: boolean } = {}): Promise<boolean | 'recycled'> => {
      if (!row.summary.archived || row.summary.archived.worktreeRemoved) return false;
      await worktrees.remove(main, wt, { force: true, deleteBranch: o.deleteBranch ?? true });
      row.summary = { ...row.summary, archived: { ...row.summary.archived, worktreeRemoved: true }, resumeBlocked: 'gone' };
      return true;
    });
    const svc = new GitService({
      ctx: {
        log: { debug: () => {}, info: () => {}, warn: (...a: unknown[]) => void warnings.push(a), error: () => {} },
        emit: () => true,
        telemetry: { service: { track: (name: string, props: unknown) => void tracked.push({ name, props }) } },
      } as never,
      store: {
        ui: { kv: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => void kv.set(k, v), delete: (k: string) => void kv.delete(k), keys: () => [...kv.keys()] } },
        agents: { get: (id: string) => (id === 'a1' ? row : undefined), archivedWorktrees: () => [] },
      } as never,
      settings: { get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: 'right-away', autoFixPrs: { conflicts: true, ci: true } } }), onChange: () => () => {} } as never,
      worktrees,
      projects: { get: () => project, require: () => project } as never,
      agents: { list: () => (live ? [agent] : []), get: () => (live ? agent : undefined), setDiff: () => {} },
      archiveMerged,
      removeWorktreeOf,
    });
    const pr = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'merged', mergeCommit: 'abc1234', checkedAt: 1 } as NonNullable<AgentSummary['pr']>;
    // PrWatcher's onMerged.
    await (svc as unknown as { archiveForMergedPr(a: AgentSummary, p: typeof pr): Promise<void> }).archiveForMergedPr(agent, pr);
    expect(archiveMerged).toHaveBeenCalledWith('a1', { mergeCommit: 'abc1234', deleteWorktree: false });

    // The background delete right after the archive fails; the key stays, with its backoff.
    await vi.waitFor(() => expect(warnings).toHaveLength(1));
    expect(deleteTree).toHaveBeenCalledTimes(1);
    expect(existsSync(wt)).toBe(true);
    expect(row.summary.archived?.worktreeRemoved).toBe(false);
    const entry = kv.get('wtcleanup:a1') as { reason: string; tries: number; nextAt: number };
    expect(entry).toMatchObject({ reason: 'pr-merged', tries: 1 });

    // oIDE stays open: the CleanupScheduler tick (every 5 minutes) runs the sweep once the backoff has passed.
    let clock = entry.nextAt - 60_000;
    const scheduler = new CleanupScheduler({ queue: new CleanupQueue(join(root, 'userdata')), sweep: () => svc.sweepArchived(clock, { dueOnly: true }) });
    await scheduler.tick();
    expect(existsSync(wt)).toBe(true);
    clock = entry.nextAt + 1;
    await scheduler.tick();
    expect(deleteTree).toHaveBeenCalledTimes(2);
    expect(existsSync(wt)).toBe(false);
    expect(row.summary.archived?.worktreeRemoved).toBe(true);
    expect(kv.has('wtcleanup:a1')).toBe(false);
    // Not in main locally: the branch keeps its commits.
    expect(run(main, 'branch', '--list', 'oide/a1').trim()).not.toBe('');
    expect(tracked).toEqual([
      { name: 'worktree_cleanup', props: { reason: 'pr_merged', when: 'right_away', outcome: 'failed' } },
      { name: 'worktree_cleanup', props: { reason: 'pr_merged', when: 'right_away', outcome: 'removed' } },
      { name: 'worktree_delete_retried_ok', props: { attempts: expect.any(String), source: 'sweep' } },
    ]);
    await svc.dispose();
  });
});
