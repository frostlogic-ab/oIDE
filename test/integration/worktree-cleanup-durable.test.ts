import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, deleted, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Worktree cleanup never gets lost (docs/wiki/pages/git-worktrees.md, "How a worktree is deleted"), through the real
 * main services against tools/fake-claude: an error that leaves a worktree folder on disk goes into the cleanup queue
 * whatever it is, and a delete the archive decided (a reviewer's, a retrieval's) is stamped before it starts and
 * finished by the background sweep on a cleanup tick, with no restart.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

/** An idle agent (fake-claude `basic`) in its own worktree, with warm worktrees off so its folder is deleted. */
async function idleAgent(cleanupSetting: 'right-away' | 'after-7-days' | 'never') {
  const h = await startHarness({ confirm: 'accept' });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario basic' }, agents: { cleanup: cleanupSetting } } });
  h.allowOpen(repo);
  const p = (await h.call('projects.open', { path: repo }))!;
  await h.call('settings.update', { patch: { agents: { worktrees: { pool: { [p.id]: 0 } } } } });
  const [a] = await h.call('agents.spawn', { projectId: p.id, title: 'Reviewer-like', goal: 'hi', mode: 'acceptEdits', strategy });
  const idle = (await waitFor(async () => {
    const s = (await h.call('agents.list', undefined)).find((x) => x.id === a!.id);
    return s?.status === 'has-question' && s;
  }, 'agent idle')) as AgentSummary;
  return { h, repo, id: a!.id, wt: idle.worktreePath! };
}

describe('worktree cleanup never gets lost (main services, fake-claude)', () => {
  it('deleteWorktreeFolder: a non-lock error that leaves the folder on disk adds it to pending-cleanup.json (lastError other)', async () => {
    const { h, id, wt } = await idleAgent('never');
    const tracked: Array<[string, unknown]> = [];
    h.ctx.telemetry = { service: { track: (name: string, props: unknown) => (tracked.push([name, props]), true) } } as never;
    const worktrees = (h.services.agents as unknown as { o: { worktrees: { remove: (...a: unknown[]) => Promise<void> } } }).o.worktrees;
    // `git worktree remove` timed out before anything was deleted: no lock, no denial.
    vi.spyOn(worktrees, 'remove').mockRejectedValueOnce(new Error('git worktree remove timed out after 60000 ms'));

    await h.call('agents.remove', { agentId: id, deleteWorktree: true });
    expect(existsSync(wt)).toBe(true);
    const saved = JSON.parse(readFileSync(join(h.userData, 'pending-cleanup.json'), 'utf8')) as Array<{ path: string; lastError?: string }>;
    expect(saved).toEqual([expect.objectContaining({ path: wt, lastError: 'other' })]);
    expect(await h.call('app.pendingCleanups', undefined)).toEqual([expect.objectContaining({ path: wt, lastError: 'other', attempts: 0 })]);
    expect(h.eventsOf('notify').some((n) => n.message.startsWith(`Could not delete the worktree folder ${wt} yet.`))).toBe(true);
    expect(tracked).toContainEqual(['worktree_delete_failed', { holder: 'unknown' }]);

    // Settings › Diagnostics › Retry now finishes it (on Windows once the agent's ended process has let go of the folder).
    await waitFor(async () => (await h.call('app.retryCleanup', { path: wt })).removed.length === 1, 'retry removed the folder', 30_000);
    expect(existsSync(wt)).toBe(false);
    expect(await h.call('app.pendingCleanups', undefined)).toEqual([]);
  }, 120_000);

  it('a reviewer-style archive whose worktree delete fails keeps its cleanup key, and the next cleanup tick finishes it (cleanup Never)', async () => {
    const { h, id, wt } = await idleAgent('never');
    // The delete throws out of the archive (not a folder oIDE could queue): Supervisor.archive archives anyway.
    vi.spyOn(h.services.agents, 'deleteWorktreeFolder').mockRejectedValueOnce(new Error('disk gone'));
    const out = await h.services.agents.archiveAgent(id, { reason: 'completed', deleteWorktree: true });
    expect(out.archived?.worktreeRemoved).toBe(false);
    expect(existsSync(wt)).toBe(true);
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toMatchObject({ decided: true });

    // oIDE stays open: the 5-minute tick (CleanupScheduler) runs the archived-agent sweep.
    await h.services.cleanup.tick();
    expect(existsSync(wt)).toBe(false);
    expect((await h.call('agents.getArchived', { agentId: id })).archived?.worktreeRemoved).toBe(true);
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toBeUndefined();
  }, 120_000);

  it('a cleanup tick during a slow archive whose delete then fails leaves the key alone; the next tick finishes the delete', async () => {
    const { h, id, wt } = await idleAgent('after-7-days');
    // Windows retrying a held file for several seconds, then giving up.
    let fail: (err: Error) => void = () => {};
    const del = vi.spyOn(h.services.agents, 'deleteWorktreeFolder').mockImplementationOnce(() => new Promise<void>((_r, reject) => (fail = reject)));
    const archiving = h.services.agents.archiveAgent(id, { reason: 'completed', deleteWorktree: true });
    await waitFor(() => del.mock.calls.length === 1, 'delete started');
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toMatchObject({ decided: true });

    // The 5-minute tick lands while the archive is still deleting: the agent is not archived yet, and its key stays.
    await h.services.cleanup.tick();
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toMatchObject({ decided: true });
    expect(existsSync(wt)).toBe(true);

    fail(new Error('EBUSY: resource busy or locked'));
    expect((await archiving).archived?.worktreeRemoved).toBe(false);
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toMatchObject({ decided: true });
    await h.services.cleanup.tick();
    expect(existsSync(wt)).toBe(false);
    expect((await h.call('agents.getArchived', { agentId: id })).archived?.worktreeRemoved).toBe(true);
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toBeUndefined();
  }, 120_000);

  it('Unarchive drops the key of an agent whose decided delete failed: back on the Wall, no sweep deletes its worktree', async () => {
    const { h, id, wt } = await idleAgent('right-away');
    vi.spyOn(h.services.agents, 'deleteWorktreeFolder').mockRejectedValueOnce(new Error('disk gone'));
    expect((await h.services.agents.archiveAgent(id, { reason: 'completed', deleteWorktree: true })).archived?.worktreeRemoved).toBe(false);
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toMatchObject({ decided: true });
    await h.call('agents.unarchive', { agentId: id });
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toBeUndefined();
    await h.services.cleanup.tick();
    expect(existsSync(wt)).toBe(true);
  }, 120_000);

  it('restart: a decided key left by an archive a quit cut short never deletes the folder of a later archive that keeps it', async () => {
    const { h, id, wt } = await idleAgent('never');
    // archiveAgent stamped its decided delete, then oIDE quit before Supervisor.archive saved the archive.
    h.services.git.markDecided(id);
    open.splice(open.indexOf(h), 1);
    await h.close();

    const h2 = await startHarness({ confirm: 'accept', userData: h.userData });
    open.push(h2);
    expect((await h2.call('agents.list', undefined)).map((a) => a.id)).toContain(id);
    // Restored on the Wall, not archived: the start-up sweep drops the stale key.
    expect(h2.services.store.ui.kv.get(`wtcleanup:${id}`)).toBeUndefined();

    // The person keeps working (uncommitted), then Discards with "Keep the folder".
    writeFileSync(join(wt, 'notes.md'), 'work in progress\n');
    await h2.call('agents.remove', { agentId: id, deleteWorktree: false });
    expect((await h2.call('agents.getArchived', { agentId: id })).archived?.reason).toBe('discarded');
    await h2.services.cleanup.tick();
    expect(existsSync(join(wt, 'notes.md'))).toBe(true);
    expect(h2.services.store.ui.kv.get(`wtcleanup:${id}`)).toBeUndefined();
  }, 120_000);

  it('an archive that keeps the folder drops a decided key an earlier archive left (Discard with "Keep the folder")', async () => {
    const { h, id, wt } = await idleAgent('never');
    h.services.git.markDecided(id);
    await h.call('agents.remove', { agentId: id, deleteWorktree: false });
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toBeUndefined();
    await h.services.cleanup.tick();
    expect(existsSync(wt)).toBe(true);
  }, 120_000);

  it('a reviewer-style archive whose delete goes through leaves no key behind', async () => {
    const { h, id, wt } = await idleAgent('after-7-days');
    const out = await h.services.agents.archiveAgent(id, { reason: 'completed', deleteWorktree: true });
    expect(out.archived?.worktreeRemoved).toBe(true);
    await waitFor(() => !existsSync(wt), 'worktree gone');
    expect(h.services.store.ui.kv.get(`wtcleanup:${id}`)).toBeUndefined();
  }, 120_000);

  // The `deleted` test helper (harness.ts), which the integration tests use after a remove or an archive: a folder
  // still there when the call returns passes once it goes, and one that would stay for good fails.
  type Remove = { remove: (projectPath: string, path: string) => Promise<void> };
  const worktreesOf = (h: Harness) => (h.services.agents as unknown as { o: { worktrees: Remove } }).o.worktrees;

  it('deleted(): a folder still there when remove returns passes once it goes a moment later', async () => {
    const { h, id, wt } = await idleAgent('never');
    // Windows letting go of the folder only after the delete returned.
    vi.spyOn(worktreesOf(h), 'remove').mockImplementationOnce(async (_project, path) => void setTimeout(() => rmSync(path, { recursive: true, force: true }), 1_000));
    await h.call('agents.remove', { agentId: id, deleteWorktree: true });
    expect(existsSync(wt)).toBe(true);
    await deleted(h, wt);
  }, 120_000);

  it('deleted(): a delete that failed and was queued passes once the retry clears it', async () => {
    const { h, id, wt } = await idleAgent('never');
    vi.spyOn(worktreesOf(h), 'remove').mockRejectedValueOnce(new Error('git worktree remove timed out after 60000 ms'));
    await h.call('agents.remove', { agentId: id, deleteWorktree: true });
    expect(h.services.cleanup.queue.find(wt)).toBeDefined();
    await deleted(h, wt);
    expect(h.services.cleanup.queue.find(wt)).toBeUndefined();
  }, 120_000);

  it('deleted(): a folder never deleted, and neither queued nor kept as an intent, fails', async () => {
    const { h, id, wt } = await idleAgent('never');
    vi.spyOn(worktreesOf(h), 'remove').mockResolvedValueOnce(undefined);
    await h.call('agents.remove', { agentId: id, deleteWorktree: true });
    await expect(deleted(h, wt, 3_000)).rejects.toThrow(/to be deleted/);
    expect(existsSync(wt)).toBe(true);
  }, 120_000);
});
