import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary } from '@oide/protocol';
import { WorktreeManager } from '@oide/git';
import { CleanupQueue, CleanupScheduler } from '../reliability/cleanup-queue.js';
import { GitService } from './git.js';

/**
 * Settings › Agents › Clean up worktrees for every archived agent (merged, done, archived by hand, a merged PR), on
 * real repositories: the folder goes, unmerged commits stay on their branch, uncommitted work is never deleted.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const DAY = 24 * 60 * 60_000;
/**
 * The limit of a wait for a cleanup running in the background: it runs several real git commands and deletes a folder,
 * which takes more than Vitest's default second on a loaded computer. Well inside the 60 s of the `describe` blocks.
 */
const GIT_WORK = { timeout: 15_000 };
const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const branchExists = (cwd: string, b: string) => run(cwd, 'branch', '--list', b).trim() !== '';

type Cleanup = 'after-7-days' | 'right-away' | 'never';

/** The project's main checkout and an archived agent's worktree on `oide/a1`, with one commit main does not have. */
function setup(opts: { cleanup: Cleanup; reason?: 'completed' | 'archived-by-user'; merged?: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'oide-cleanup-'));
  dirs.push(root);
  const main = join(root, 'main');
  const wt = join(root, 'wt');
  run(root, 'init', '-q', '-b', 'main', main);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t.invalid'], ['commit.gpgsign', 'false']] as const) run(main, 'config', k, v);
  writeFileSync(join(main, 'f.txt'), 'base\n');
  writeFileSync(join(main, '.gitignore'), 'node_modules/\n');
  run(main, 'add', '-A');
  run(main, 'commit', '-q', '-m', 'base');
  run(main, 'worktree', 'add', '-q', '-b', 'oide/a1', wt, 'main');
  writeFileSync(join(wt, 'work.txt'), 'agent work\n');
  run(wt, 'add', '-A');
  run(wt, 'commit', '-q', '-m', 'agent work');
  const work = run(wt, 'rev-parse', 'HEAD').trim();
  if (opts.merged) run(main, 'merge', '-q', '--no-ff', '-m', 'merge', 'oide/a1');
  // Ignored files (a big node_modules) never count as work to keep.
  mkdirSync(join(wt, 'node_modules'));
  writeFileSync(join(wt, 'node_modules', 'dep.js'), '');

  const summary = {
    id: 'a1',
    projectId: 'p1',
    title: 'Agent a1',
    status: 'done',
    branch: 'oide/a1',
    baseRef: 'main',
    worktreePath: wt,
    archived: { at: 1, reason: opts.reason ?? 'completed', worktreeRemoved: false },
  } as AgentSummary;
  const row = { projectId: 'p1', summary };
  const kv = new Map<string, unknown>();
  const settings = { cleanup: opts.cleanup };
  const project = { id: 'p1', name: 'P', path: main, trusted: true };
  const worktrees = new WorktreeManager({ appDataDir: join(root, 'appdata') });
  const tracked: Array<{ name: string; props: unknown }> = [];
  const warnings: unknown[][] = [];
  const live = { on: false };
  // As AgentsService.removeWorktreeOf: archived agents only; the folder goes, the branch only with `deleteBranch`.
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
    settings: { get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: settings.cleanup, autoFixPrs: { conflicts: true, ci: true } } }), onChange: () => () => {} } as never,
    worktrees,
    projects: { get: () => project, require: () => project } as never,
    // The supervisor's live agents: `live.on` while an archive of a1 is still running.
    agents: { list: () => [], get: (id: string) => (live.on && id === 'a1' ? row.summary : undefined), setDiff: () => {} },
    archiveMerged: async () => {},
    removeWorktreeOf,
  });
  return { svc, main, wt, work, row, kv, settings, removeWorktreeOf, tracked, warnings, live };
}

describe('Clean up worktrees: every archived agent (real repositories)', { timeout: 60_000 }, () => {
  it('Right away: an agent that ends Done loses its worktree folder in the background; its unmerged branch keeps its commits', async () => {
    const t = setup({ cleanup: 'right-away', reason: 'completed' });
    t.svc.noteArchived(t.row.summary, 'completed');
    // Until the delete settles, the next start would finish it.
    expect(t.kv.get('wtcleanup:a1')).toEqual({ at: expect.any(Number), reason: 'completed' });
    await vi.waitFor(() => expect(existsSync(t.wt)).toBe(false), GIT_WORK);
    await vi.waitFor(() => expect(t.kv.has('wtcleanup:a1')).toBe(false), GIT_WORK);
    expect(t.removeWorktreeOf).toHaveBeenCalledWith('a1', { archivedOnly: true, deleteBranch: false });
    expect(branchExists(t.main, 'oide/a1')).toBe(true);
    expect(run(t.main, 'rev-parse', 'oide/a1').trim()).toBe(t.work);
    expect(t.row.summary.archived?.worktreeRemoved).toBe(true);
    expect(t.tracked).toEqual([{ name: 'worktree_cleanup', props: { reason: 'completed', when: 'right_away', outcome: 'removed' } }]);
    await t.svc.dispose();
  });

  it('Right away: Archive by hand deletes the folder and keeps an unmerged branch', async () => {
    const t = setup({ cleanup: 'right-away', reason: 'archived-by-user' });
    t.svc.noteArchived(t.row.summary, 'archived-by-user');
    await vi.waitFor(() => {
      expect(t.kv.has('wtcleanup:a1')).toBe(false);
      expect(existsSync(t.wt)).toBe(false);
    }, GIT_WORK);
    expect(run(t.main, 'rev-parse', 'oide/a1').trim()).toBe(t.work);
    expect(t.tracked).toEqual([{ name: 'worktree_cleanup', props: { reason: 'archived_by_user', when: 'right_away', outcome: 'removed' } }]);
    await t.svc.dispose();
  });

  it('Right away: a branch whose commits are all in main goes with the folder', async () => {
    const t = setup({ cleanup: 'right-away', reason: 'archived-by-user', merged: true });
    t.svc.noteArchived(t.row.summary, 'archived-by-user');
    await vi.waitFor(() => {
      expect(t.kv.has('wtcleanup:a1')).toBe(false);
      expect(existsSync(t.wt)).toBe(false);
    }, GIT_WORK);
    expect(t.removeWorktreeOf).toHaveBeenCalledWith('a1', { archivedOnly: true, deleteBranch: true });
    expect(branchExists(t.main, 'oide/a1')).toBe(false);
    await t.svc.dispose();
  });

  it.each([
    ['an uncommitted change', (wt: string) => writeFileSync(join(wt, 'work.txt'), 'changed\n')],
    ['an untracked file', (wt: string) => writeFileSync(join(wt, 'notes.md'), 'draft\n')],
  ])('a worktree with %s is never deleted, right away or by the sweep, for any reason', async (_what, dirty) => {
    for (const cleanup of ['right-away', 'after-7-days'] as const) {
      for (const reason of ['completed', 'archived-by-user'] as const) {
        const t = setup({ cleanup, reason });
        dirty(t.wt);
        t.svc.noteArchived(t.row.summary, reason);
        if (cleanup === 'after-7-days') expect(await t.svc.sweepArchived(Date.now() + 8 * DAY)).toEqual([]);
        await vi.waitFor(() => expect(t.kv.has('wtcleanup:a1')).toBe(false), GIT_WORK);
        expect(existsSync(t.wt)).toBe(true);
        expect(t.removeWorktreeOf).not.toHaveBeenCalled();
        expect(t.tracked).toEqual([{ name: 'worktree_cleanup', props: { reason: reason === 'completed' ? 'completed' : 'archived_by_user', when: cleanup === 'right-away' ? 'right_away' : 'after_7_days', outcome: 'kept_uncommitted' } }]);
        await t.svc.dispose();
      }
    }
    // Merged agents too: an old version's `merged:` key, swept with uncommitted work in the folder.
    const t = setup({ cleanup: 'after-7-days', merged: true });
    dirty(t.wt);
    t.kv.set('merged:a1', Date.now() - 8 * DAY);
    expect(await t.svc.sweepArchived()).toEqual([]);
    expect(existsSync(t.wt)).toBe(true);
    await t.svc.dispose();
  });

  it('After 7 days: the startup sweep deletes a done agent’s worktree only once 7 days have passed since the archive', async () => {
    const t = setup({ cleanup: 'after-7-days', reason: 'completed' });
    t.svc.noteArchived(t.row.summary, 'completed');
    const { at } = t.kv.get('wtcleanup:a1') as { at: number };
    // Nothing right away.
    await t.svc.dispose();
    expect(existsSync(t.wt)).toBe(true);
    const u = setup({ cleanup: 'after-7-days', reason: 'archived-by-user' });
    u.kv.set('wtcleanup:a1', { at, reason: 'archived-by-user' });
    expect(await u.svc.sweepArchived(at + 6 * DAY)).toEqual([]);
    expect(existsSync(u.wt)).toBe(true);
    expect(u.kv.has('wtcleanup:a1')).toBe(true);
    expect(await u.svc.sweepArchived(at + 7 * DAY + 1)).toEqual(['a1']);
    expect(existsSync(u.wt)).toBe(false);
    expect(run(u.main, 'rev-parse', 'oide/a1').trim()).toBe(u.work);
    expect(u.kv.has('wtcleanup:a1')).toBe(false);
    expect(u.tracked).toEqual([{ name: 'worktree_cleanup', props: { reason: 'archived_by_user', when: 'after_7_days', outcome: 'removed' } }]);
    await u.svc.dispose();
  });

  it('Never: no archived agent’s worktree is deleted, and nothing is stamped', async () => {
    const t = setup({ cleanup: 'never', reason: 'completed' });
    t.svc.noteArchived(t.row.summary, 'completed');
    t.kv.set('merged:a1', Date.now() - 30 * DAY);
    t.kv.set('wtcleanup:a1', { at: Date.now() - 30 * DAY, reason: 'completed' });
    expect(await t.svc.sweepArchived(Date.now() + 30 * DAY)).toEqual([]);
    expect(t.removeWorktreeOf).not.toHaveBeenCalled();
    expect(existsSync(t.wt)).toBe(true);
    await t.svc.dispose();
  });

  it('a `merged:<id>` key an older version wrote is still honoured after the upgrade', async () => {
    const t = setup({ cleanup: 'after-7-days', merged: true });
    const at = Date.now() - 8 * DAY;
    t.kv.set('merged:a1', at);
    expect(await t.svc.sweepArchived()).toEqual(['a1']);
    expect(existsSync(t.wt)).toBe(false);
    expect(branchExists(t.main, 'oide/a1')).toBe(false);
    expect(t.kv.has('merged:a1')).toBe(false);
    expect(t.kv.has('wtcleanup:a1')).toBe(false);
    expect(t.tracked).toEqual([{ name: 'worktree_cleanup', props: { reason: 'merged', when: 'after_7_days', outcome: 'removed' } }]);
    // Not yet 7 days: moved to the new key, kept for a later start.
    const u = setup({ cleanup: 'after-7-days', merged: true });
    u.kv.set('merged:a1', Date.now() - DAY);
    expect(await u.svc.sweepArchived()).toEqual([]);
    expect(u.kv.get('wtcleanup:a1')).toEqual({ at: expect.any(Number), reason: 'merged' });
    expect(u.kv.has('merged:a1')).toBe(false);
    expect(existsSync(u.wt)).toBe(true);
    await t.svc.dispose();
    await u.svc.dispose();
  });

  it('a locked worktree, or an agent back on the Wall, is left alone', async () => {
    const t = setup({ cleanup: 'right-away', reason: 'completed' });
    run(t.main, 'worktree', 'lock', t.wt);
    t.svc.noteArchived(t.row.summary, 'completed');
    await vi.waitFor(() => expect(t.kv.has('wtcleanup:a1')).toBe(false), GIT_WORK);
    expect(t.removeWorktreeOf).not.toHaveBeenCalled();
    expect(existsSync(t.wt)).toBe(true);
    await t.svc.dispose();
    const u = setup({ cleanup: 'right-away', reason: 'completed' });
    u.kv.set('wtcleanup:a1', { at: 1, reason: 'completed' });
    delete (u.row.summary as { archived?: unknown }).archived;
    expect(await u.svc.sweepArchived()).toEqual([]);
    expect(u.removeWorktreeOf).not.toHaveBeenCalled();
    expect(u.kv.has('wtcleanup:a1')).toBe(false);
    await u.svc.dispose();
  });

  it('a failed delete keeps the key for the next start and is counted', async () => {
    const t = setup({ cleanup: 'after-7-days', reason: 'completed' });
    t.kv.set('wtcleanup:a1', { at: Date.now() - 8 * DAY, reason: 'completed' });
    t.removeWorktreeOf.mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }));
    expect(await t.svc.sweepArchived()).toEqual([]);
    expect(t.kv.has('wtcleanup:a1')).toBe(true);
    expect(t.tracked).toEqual([{ name: 'worktree_cleanup', props: { reason: 'completed', when: 'after_7_days', outcome: 'failed' } }]);
    expect(await t.svc.sweepArchived()).toEqual(['a1']);
    expect(existsSync(t.wt)).toBe(false);
    await t.svc.dispose();
  });
});

describe('Worktree cleanup never gets lost: the sweep on every cleanup tick, no restart', { timeout: 60_000 }, () => {
  /** The 5-minute CleanupScheduler tick as core wires it: the archived-agent sweep at the injected `now`. */
  const ticker = (svc: GitService, now: () => number) => new CleanupScheduler({ queue: new CleanupQueue(mkdtempSync(join(tmpdir(), 'oide-cleanup-q-'))), sweep: () => svc.sweepArchived(now(), { dueOnly: true }) });

  it('After 7 days with oIDE left running: a scheduler tick after the 7 days removes the worktree', async () => {
    const t = setup({ cleanup: 'after-7-days', reason: 'completed' });
    t.svc.noteArchived(t.row.summary, 'completed');
    const { at } = t.kv.get('wtcleanup:a1') as { at: number };
    let clock = at + DAY;
    const s = ticker(t.svc, () => clock);
    await s.tick();
    expect(existsSync(t.wt)).toBe(true);
    clock = at + 7 * DAY - 60_000;
    await s.tick();
    expect(existsSync(t.wt)).toBe(true);
    expect(t.removeWorktreeOf).not.toHaveBeenCalled();
    clock = at + 7 * DAY + 5 * 60_000;
    await s.tick();
    expect(existsSync(t.wt)).toBe(false);
    expect(t.row.summary.archived?.worktreeRemoved).toBe(true);
    expect(t.kv.has('wtcleanup:a1')).toBe(false);
    expect(run(t.main, 'rev-parse', 'oide/a1').trim()).toBe(t.work);
    expect(t.tracked).toEqual([{ name: 'worktree_cleanup', props: { reason: 'completed', when: 'after_7_days', outcome: 'removed' } }]);
    await t.svc.dispose();
  });

  it('a reviewer’s worktree whose delete fails is retried by the background sweep (whatever the setting), after its backoff, until the folder is gone', async () => {
    // "Never" does not apply: the reviewer's cleanup decided the delete.
    const t = setup({ cleanup: 'never', reason: 'completed' });
    // Uncommitted leftovers never keep a reviewer's worktree: it is throwaway.
    writeFileSync(join(t.wt, 'review-notes.md'), 'scratch\n');
    t.removeWorktreeOf.mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }));
    const started = Date.now();
    expect(await t.svc.deleteDecided('a1')).toBe(false);
    expect(existsSync(t.wt)).toBe(true);
    const entry = t.kv.get('wtcleanup:a1') as { decided?: boolean; tries?: number; nextAt?: number };
    expect(entry).toMatchObject({ decided: true, tries: 1 });
    expect(entry.nextAt).toBeGreaterThanOrEqual(started + 5 * 60_000);
    let clock = started + 60_000;
    const s = ticker(t.svc, () => clock);
    // Not due yet: the backoff holds the tick back.
    await s.tick();
    expect(t.removeWorktreeOf).toHaveBeenCalledTimes(1);
    clock = entry.nextAt! + 1;
    await s.tick();
    expect(t.removeWorktreeOf).toHaveBeenCalledTimes(2);
    expect(t.removeWorktreeOf).toHaveBeenLastCalledWith('a1', { archivedOnly: true });
    expect(existsSync(t.wt)).toBe(false);
    expect(t.row.summary.archived?.worktreeRemoved).toBe(true);
    expect(t.kv.has('wtcleanup:a1')).toBe(false);
    // The archive's own delete: no Clean up worktrees event; the retry that finished it is counted.
    expect(t.tracked).toEqual([{ name: 'worktree_delete_retried_ok', props: { attempts: expect.any(String), source: 'sweep' } }]);
    await t.svc.dispose();
  });

  it('a delete that fails again backs off further, and the start-up sweep tries it at once', async () => {
    const t = setup({ cleanup: 'right-away', reason: 'completed' });
    const busy = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    t.removeWorktreeOf.mockRejectedValueOnce(busy()).mockRejectedValueOnce(busy());
    t.kv.set('wtcleanup:a1', { at: 1, reason: 'completed' });
    const now = Date.now();
    expect(await t.svc.sweepArchived(now, { dueOnly: true })).toEqual([]);
    expect(await t.svc.sweepArchived(now + 6 * 60_000, { dueOnly: true })).toEqual([]);
    const e = t.kv.get('wtcleanup:a1') as { tries: number; nextAt: number };
    expect(e.tries).toBe(2);
    expect(e.nextAt).toBe(now + 6 * 60_000 + 10 * 60_000);
    // Counted once, not per retry.
    expect(t.tracked.filter((x) => (x.props as { outcome?: string }).outcome === 'failed')).toHaveLength(1);
    expect(await t.svc.sweepArchived(now + 7 * 60_000, { dueOnly: true })).toEqual([]);
    expect(t.removeWorktreeOf).toHaveBeenCalledTimes(2);
    // A start ignores the backoff.
    expect(await t.svc.sweepArchived(now + 7 * 60_000)).toEqual(['a1']);
    expect(existsSync(t.wt)).toBe(false);
    await t.svc.dispose();
  });

  it('a sweep while the agent is still live (its archive deleting the folder) keeps the key for that archive', async () => {
    const t = setup({ cleanup: 'right-away', reason: 'completed' });
    // Stamped by archiveAgent; the supervisor has not stamped `archived` yet.
    t.kv.set('wtcleanup:a1', { at: 1, reason: 'completed', decided: true });
    const archived = t.row.summary.archived!;
    delete (t.row.summary as { archived?: unknown }).archived;
    t.live.on = true;
    expect(await t.svc.sweepArchived(Date.now(), { dueOnly: true })).toEqual([]);
    expect(t.kv.get('wtcleanup:a1')).toEqual({ at: 1, reason: 'completed', decided: true });
    expect(t.removeWorktreeOf).not.toHaveBeenCalled();
    // The archive ends without removing the folder: the next sweep does it.
    t.row.summary = { ...t.row.summary, archived };
    t.live.on = false;
    expect(await t.svc.sweepArchived(Date.now(), { dueOnly: true })).toEqual(['a1']);
    expect(existsSync(t.wt)).toBe(false);
    expect(t.kv.has('wtcleanup:a1')).toBe(false);
    await t.svc.dispose();
  });

  it('at start, the key of an agent restored on the Wall (an archive a quit cut short) is dropped before anything runs', async () => {
    const t = setup({ cleanup: 'never', reason: 'completed' });
    t.kv.set('wtcleanup:a1', { at: 1, reason: 'completed', decided: true });
    delete (t.row.summary as { archived?: unknown }).archived;
    t.live.on = true;
    // A tick keeps it (an archive may be running); the start-up sweep does not: none can be at that point.
    await t.svc.sweepArchived(Date.now(), { dueOnly: true });
    expect(t.kv.has('wtcleanup:a1')).toBe(true);
    const sweeping = t.svc.sweepArchived(Date.now(), { start: true });
    expect(t.kv.has('wtcleanup:a1')).toBe(false);
    expect(await sweeping).toEqual([]);
    // The person keeps working, then archives by hand with the folder kept: the next tick leaves it alone.
    writeFileSync(join(t.wt, 'work.txt'), 'uncommitted\n');
    t.row.summary = { ...t.row.summary, archived: { at: 2, reason: 'archived-by-user', worktreeRemoved: false } };
    t.live.on = false;
    await t.svc.sweepArchived(Date.now() + 30 * DAY, { dueOnly: true });
    expect(t.removeWorktreeOf).not.toHaveBeenCalled();
    expect(existsSync(t.wt)).toBe(true);
    await t.svc.dispose();
  });

  it('dropDecided drops only a decided key: a Clean up worktrees key stamped by Merge stays', async () => {
    const t = setup({ cleanup: 'after-7-days', reason: 'completed' });
    t.kv.set('wtcleanup:a1', { at: 1, reason: 'merged' });
    t.svc.dropDecided('a1');
    expect(t.kv.get('wtcleanup:a1')).toEqual({ at: 1, reason: 'merged' });
    t.svc.markDecided('a1');
    t.svc.dropDecided('a1');
    expect(t.kv.has('wtcleanup:a1')).toBe(false);
    await t.svc.dispose();
  });

  it('one sweep at a time, and never two deletes of one agent at once', async () => {
    const t = setup({ cleanup: 'right-away', reason: 'completed' });
    t.kv.set('wtcleanup:a1', { at: 1, reason: 'completed' });
    let finish: (v: boolean) => void = () => {};
    t.removeWorktreeOf.mockImplementationOnce(() => new Promise<boolean>((r) => (finish = r)));
    const first = t.svc.sweepArchived();
    expect(t.svc.sweepArchived()).toBe(first);
    await vi.waitFor(() => expect(t.removeWorktreeOf).toHaveBeenCalledTimes(1), GIT_WORK);
    // Right away's own delete while the sweep's runs: it leaves the key to the running one.
    t.svc.noteArchived(t.row.summary, 'completed');
    await new Promise((r) => setTimeout(r, 50));
    expect(t.removeWorktreeOf).toHaveBeenCalledTimes(1);
    finish(true);
    expect(await first).toEqual(['a1']);
    await t.svc.dispose();
  });
});
