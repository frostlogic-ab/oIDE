import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WORKTREE_GONE } from '@oide/agent-core';
import { WorktreeManager, samePath } from '@oide/git';
import type { AgentSummary, Project } from '@oide/protocol';
import { defaultSettings, openStore } from '@oide/store';
import { AgentsService, worktreeFolderLeftover, worktreeFolderTaken } from './agents.js';

/**
 * Unarchive of an agent whose worktree was cleaned up (Settings › Agents › Clean up worktrees, Right away): a
 * worktree on its kept branch again, through the real AgentsService, store and WorktreeManager on a real repository.
 */

// Tests must not depend on the developer's global git config (signing, hooks, default branch…).
const home = mkdtempSync(join(tmpdir(), 'oide-unarchive-home-'));
writeFileSync(join(home, 'gitconfig'), '');
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(home, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test User',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com',
});

const dirs: string[] = [home];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setup(opts: { trusted?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-unarchive-')));
  dirs.push(root);
  const repo = join(root, 'repo');
  mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# demo\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'init');

  const db = openStore(':memory:');
  const opened = db.projects.open(repo, { name: 'demo' });
  const project = { ...opened, trusted: opts.trusted ?? true } as Project;
  const worktrees = new WorktreeManager({ appDataDir: join(root, 'app-data'), sleep: async () => {} });
  const roots: string[] = [];
  const settings = defaultSettings();
  const svc = new AgentsService({
    ctx: {
      log: { debug() {}, info() {}, warn() {}, error() {} },
      emit: () => true,
      userDataDir: join(root, 'app-data'),
      agentEvents: { push() {} },
      roots: { add: (p: string) => void roots.push(p), remove: () => {}, list: () => roots },
    } as never,
    store: db,
    settings: { get: () => settings, onChange: () => () => {}, forProject: async () => settings } as never,
    modelKeys: {} as never,
    worktrees,
    mcp: {} as never,
    projects: { get: (id: string) => (id === project.id ? project : undefined), require: () => project } as never,
    cli: {} as never,
    platform: {} as never,
  });

  /** An archived agent whose worktree had a commit, then lost its folder with Right away (branch kept). */
  async function archivedAgent(id: string, slug: string) {
    const wt = await worktrees.create({ projectPath: repo, projectId: project.id, agentSlug: slug, base: 'main' });
    writeFileSync(join(wt.path, `${slug}.txt`), 'agent work\n');
    sh(wt.path, 'add', '-A');
    sh(wt.path, 'commit', '-q', '-m', `work of ${slug}`);
    const tip = sh(wt.path, 'rev-parse', 'HEAD');
    const spec = { projectId: project.id, title: slug, goal: 'Do it', strategy: { kind: 'single' as const, lead: { model: 'sonnet' } } };
    db.agents.insert({ id, projectId: project.id, spec, status: 'has-question', worktreePath: wt.path, branch: wt.branch });
    const summary = {
      id,
      projectId: project.id,
      title: slug,
      status: 'has-question',
      workIn: 'worktree-from-main',
      model: 'sonnet',
      mode: 'default',
      sessionId: `sess-${id}`,
      branch: wt.branch,
      baseRef: 'main',
      worktreePath: wt.path,
      createdAt: 1,
      updatedAt: 2,
      archived: { at: 3, reason: 'archived-by-user', worktreeRemoved: false },
    } as AgentSummary;
    db.agents.saveSummary(summary);
    // Clean up worktrees, Right away: the folder goes, the branch with its commits stays.
    await worktrees.remove(repo, wt.path, { force: true, deleteBranch: false });
    db.agents.saveSummary({ ...summary, archived: { ...summary.archived!, worktreeRemoved: true }, resumeBlocked: WORKTREE_GONE });
    return { ...wt, tip };
  }

  return { repo, db, project, worktrees, svc, roots, archivedAgent };
}

describe('Unarchive recreates a cleaned-up worktree from its kept branch (real repository)', { timeout: 60_000 }, () => {
  it('Right away, then Unarchive: back on the Wall in a worktree on its branch, its commits there, Resume open', async () => {
    const t = setup();
    const wt = await t.archivedAgent('a1', 'retry-loop');
    expect(existsSync(wt.path)).toBe(false);

    const back = await t.svc.unarchive('a1');
    expect(back.archived).toBeUndefined();
    expect(back.resumeBlocked).toBeUndefined();
    expect(back.worktreeRecreated).toEqual({ at: expect.any(Number), branch: 'oide/retry-loop' });
    expect(back.worktreePath).toBeDefined();
    // Its old path was free: the same folder, so the CLI finds its session there again.
    expect(samePath(back.worktreePath!, wt.path)).toBe(true);
    expect(existsSync(join(back.worktreePath!, 'retry-loop.txt'))).toBe(true);
    expect(sh(back.worktreePath!, 'branch', '--show-current')).toBe('oide/retry-loop');
    expect(sh(back.worktreePath!, 'rev-parse', 'HEAD')).toBe(wt.tip);
    expect(t.svc.supervisor.get('a1')?.worktreePath).toBe(back.worktreePath);
    expect(t.roots.some((r) => samePath(r, back.worktreePath!))).toBe(true);
    // Saved: a restart keeps the new folder and the setup it still owes.
    const row = t.db.agents.get('a1')!;
    expect(row.archivedAt).toBeUndefined();
    expect(row.summary?.worktreeRecreated?.branch).toBe('oide/retry-loop');
    expect(samePath(row.worktreePath!, wt.path)).toBe(true);
  });

  it('the branch was deleted (merged and deleted, or discarded): Resume stays blocked, nothing is made', async () => {
    const t = setup();
    const wt = await t.archivedAgent('a1', 'merged-away');
    sh(t.repo, 'branch', '-D', wt.branch);

    const back = await t.svc.unarchive('a1');
    expect(back.resumeBlocked).toBe(WORKTREE_GONE);
    expect(back.worktreeRecreated).toBeUndefined();
    expect(existsSync(wt.path)).toBe(false);
    expect((await t.worktrees.list(t.repo)).length).toBe(1);
  });

  it('never reuses a path the pool handed to another agent: Resume stays blocked, nothing is made', async () => {
    const t = setup();
    const wt = await t.archivedAgent('a1', 'shared-slug');
    // The warm pool handed this agent's folder to agent b (recycled): a1's path was cleared, b's row has it now.
    const a1 = t.db.agents.get('a1')!.summary!;
    t.db.agents.saveSummary({ ...a1, worktreePath: undefined });
    const spec = { projectId: t.project.id, title: 'b', goal: 'b', strategy: { kind: 'single' as const, lead: { model: 'sonnet' } } };
    t.db.agents.insert({ id: 'b', projectId: t.project.id, spec, status: 'stopped', worktreePath: wt.path, branch: 'oide/b' });

    const back = await t.svc.unarchive('a1');
    expect(back.resumeBlocked).toBe(WORKTREE_GONE);
    expect(back.worktreeRecreated).toBeUndefined();
    // b's folder was never made by this unarchive, nor any other.
    expect(existsSync(wt.path)).toBe(false);
    expect((await t.worktrees.list(t.repo)).length).toBe(1);
  });

  it("its old folder is someone else's now: no worktree in a new folder (the CLI would not find the session there), Resume blocked", async () => {
    const t = setup();
    const wt = await t.archivedAgent('a1', 'taken');
    // Another agent's row records that folder (it may be made at any time), or something is there already.
    const spec = { projectId: t.project.id, title: 'c', goal: 'c', strategy: { kind: 'single' as const, lead: { model: 'sonnet' } } };
    t.db.agents.insert({ id: 'c', projectId: t.project.id, spec, status: 'stopped', worktreePath: wt.path, branch: 'oide/c' });

    const back = await t.svc.unarchive('a1');
    expect(back.resumeBlocked).toBe(worktreeFolderTaken('oide/taken'));
    expect(back.worktreeRecreated).toBeUndefined();
    expect(existsSync(wt.path)).toBe(false);
    expect((await t.worktrees.list(t.repo)).length).toBe(1);
    // The branch is still there with its commits.
    expect(sh(t.repo, 'rev-parse', 'oide/taken')).toBe(wt.tip);
  });

  it('files the cleanup could not delete are left in its old folder: Resume blocked with that reason, the files untouched', async () => {
    const t = setup();
    const wt = await t.archivedAgent('a1', 'leftover');
    mkdirSync(join(wt.path, 'node_modules'), { recursive: true });
    writeFileSync(join(wt.path, 'node_modules', 'held.dll'), '');

    const back = await t.svc.unarchive('a1');
    expect(back.resumeBlocked).toBe(worktreeFolderLeftover('oide/leftover'));
    expect(existsSync(join(wt.path, 'node_modules', 'held.dll'))).toBe(true);
    expect((await t.worktrees.list(t.repo)).length).toBe(1);
  });

  it('Delete permanently waits for an Unarchive that is making the worktree; a row deleted meanwhile takes the new folder with it', async () => {
    const t = setup();
    const wt = await t.archivedAgent('a1', 'raced');
    const pending = t.svc.unarchive('a1');
    await expect(t.svc.deletePermanently('a1')).rejects.toThrow(/being unarchived/);
    expect((await pending).resumeBlocked).toBeUndefined();

    // A row that goes another way while `git worktree add` runs: nothing comes back, the folder goes, the branch stays.
    const u = setup();
    const wt2 = await u.archivedAgent('a2', 'raced-two');
    const restore = u.worktrees.restore.bind(u.worktrees);
    u.worktrees.restore = async (o) => {
      const made = await restore(o);
      u.db.agents.remove('a2');
      return made;
    };
    await expect(u.svc.unarchive('a2')).rejects.toThrow(/No archived agent/);
    expect(u.svc.supervisor.get('a2')).toBeUndefined();
    expect(existsSync(wt2.path)).toBe(false);
    expect((await u.worktrees.list(u.repo)).length).toBe(1);
    expect(sh(u.repo, 'rev-parse', 'oide/raced-two')).toBe(wt2.tip);
    expect(existsSync(wt.path)).toBe(true);
  });

  it('an untrusted project keeps today\'s behaviour (no setup could run there)', async () => {
    const t = setup({ trusted: false });
    await t.archivedAgent('a1', 'untrusted');
    const back = await t.svc.unarchive('a1');
    expect(back.resumeBlocked).toBe(WORKTREE_GONE);
    expect(back.worktreeRecreated).toBeUndefined();
  });

  describe.each(['codex', 'antigravity'] as const)('a %s agent without a session', (provider) => {
    const NEVER = 'This agent never started a session, so there is nothing to resume.';
    /** Archived before its CLI reported a session; `started` as saved (unset on a row from before that field). */
    async function sessionless(t: ReturnType<typeof setup>, patch: Partial<AgentSummary>) {
      const wt = await t.archivedAgent('a1', 'no-session');
      const { sessionId: _, ...rest } = t.db.agents.get('a1')!.summary!;
      t.db.agents.saveSummary({ ...rest, provider, status: 'stopped', ...patch });
      return wt;
    }
    /** Archived while it waited in the queue: it never had a worktree. */
    const queued = { worktreePath: undefined, branch: undefined, resumeBlocked: undefined, archived: { at: 3, reason: 'archived-by-user' as const, worktreeRemoved: false } };

    it('that never started comes back with Resume free', async () => {
      const t = setup();
      await sessionless(t, { ...queued, started: false });
      const back = await t.svc.unarchive('a1');
      expect(back.resumeBlocked).toBeUndefined();
      expect(back).toMatchObject({ status: 'stopped', started: false });
    });

    it('that never started gets its deleted worktree again', async () => {
      const t = setup();
      const wt = await sessionless(t, { started: false });
      const back = await t.svc.unarchive('a1');
      expect(back.resumeBlocked).toBeUndefined();
      expect(back.worktreeRecreated?.branch).toBe(wt.branch);
      expect(existsSync(wt.path)).toBe(true);
    });

    it('that never started stays blocked when its worktree and branch are gone', async () => {
      const t = setup();
      const wt = await sessionless(t, { started: false });
      sh(t.repo, 'branch', '-D', wt.branch);
      expect((await t.svc.unarchive('a1')).resumeBlocked).toBe(WORKTREE_GONE);
      expect(existsSync(wt.path)).toBe(false);
    });

    it('from before `started` was saved stays blocked', async () => {
      const t = setup();
      await sessionless(t, queued);
      expect((await t.svc.unarchive('a1')).resumeBlocked).toBe(NEVER);
    });
  });
});
