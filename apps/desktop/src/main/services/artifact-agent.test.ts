import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultBoard, type AgentSpecInput, type AgentSummary, type ArtifactMeta, type KanbanBoard } from '@oide/protocol';
import { ArtifactAgentService, artifactAgentTitle, artifactCommitMessage, type ArtifactAgentDeps } from './artifact-agent.js';

const PROJECT = join('/work', 'site');
const meta = (over: Partial<ArtifactMeta> = {}): ArtifactMeta =>
  ({ id: 'art-1', slug: 'landing', title: 'Landing', kind: 'design', projectId: 'p1', location: 'repo', version: 3, entry: 'index.html', createdAt: 0, updatedAt: 0, ...over }) as ArtifactMeta;
const agent = (over: Partial<AgentSummary> = {}): AgentSummary =>
  ({ id: 'a1', projectId: 'p1', title: 'Edit Landing', status: 'ready-for-review', artifactId: 'art-1', ...over }) as AgentSummary;

function service(opts: { meta?: ArtifactMeta; agents?: AgentSummary[]; dir?: string; changes?: number; ignored?: number; statusFails?: boolean } = {}) {
  const order: string[] = [];
  const git = {
    status: vi.fn(async () => {
      if (opts.statusFails) throw new Error('fatal: not a git repository');
      return { branch: 'main', detached: false, entries: Array.from({ length: opts.changes ?? 2 }, () => ({ kind: 'untracked' })) };
    }),
    commit: vi.fn(async (_cwd: string, o: { message: string }) => {
      order.push('commit');
      return { sha: 'abc1234', message: o.message, author: 'Me', ts: 1 };
    }),
    ignoredFiles: vi.fn(async () => opts.ignored ?? 0),
  };
  const track = vi.fn();
  const changed = vi.fn();
  const deps: ArtifactAgentDeps = {
    metaOf: () => opts.meta ?? meta(),
    agents: () => opts.agents ?? [agent()],
    spawn: async () => [],
    hasProject: (id) => id === 'p1',
    defaults: async () => ({ mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } }),
    track,
    repo: {
      projectPath: () => PROJECT,
      dirOf: () => opts.dir ?? join(PROJECT, '.oide', 'artifacts', 'landing'),
      git,
      lock: async (_id, fn) => {
        order.push('lock');
        const out = await fn();
        order.push('unlock');
        return out;
      },
      changed,
    },
  };
  return { svc: new ArtifactAgentService(deps), git, track, changed, order };
}

const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);

describe('ArtifactAgentService repo state and commit', () => {
  it('reports a repo artifact folder (relative, forward slashes) with its uncommitted files', async () => {
    const { svc, git } = service({ changes: 3 });
    expect(await svc.repoState('art-1')).toEqual({ committable: true, changes: 3, folder: '.oide/artifacts/landing', branch: 'main' });
    expect(git.status).toHaveBeenCalledWith(PROJECT, ['.oide/artifacts/landing']);
    expect(git.ignoredFiles).toHaveBeenCalledWith(PROJECT, '.oide/artifacts/landing');
  });

  it('is never committable for an app-data artifact, a folder outside the project, a gitignored folder or no repository', async () => {
    expect(await service({ meta: meta({ location: 'app-data' }) }).svc.repoState('art-1')).toMatchObject({ committable: false, changes: 0 });
    const outside = service({ dir: join('/elsewhere', 'landing') });
    expect(await outside.svc.repoState('art-1')).toMatchObject({ committable: false, reason: expect.stringMatching(/not inside its project folder/) });
    expect(outside.git.status).not.toHaveBeenCalled();
    expect(await service({ dir: PROJECT }).svc.repoState('art-1')).toMatchObject({ committable: false });
    expect(await service({ ignored: 2 }).svc.repoState('art-1')).toMatchObject({ committable: false, reason: expect.stringMatching(/ignores 2 files/) });
    expect(await service({ statusFails: true }).svc.repoState('art-1')).toMatchObject({ committable: false, reason: expect.stringMatching(/not a git repository/) });
    expect(await service({ meta: meta({ projectId: 'gone' }) }).svc.repoState('art-1')).toMatchObject({ committable: false });
  });

  it('commits only the folder, under the artifact lock, with the agent trailer', async () => {
    const { svc, git, track, changed, order } = service({ changes: 2 });
    const out = await svc.commit({ id: 'art-1', agentId: 'a1' });
    expect(git.commit).toHaveBeenCalledWith(PROJECT, { message: 'Update the Landing artifact', files: ['.oide/artifacts/landing'], agent: 'Edit Landing' });
    expect(order).toEqual(['lock', 'commit', 'unlock']);
    expect(out.commit.sha).toBe('abc1234');
    expect(changed).toHaveBeenCalledWith('p1');
    expect(track).toHaveBeenCalledWith('artifact_committed', { kind: 'design', files: '2-5', with_agent: true });
  });

  it('takes a message of the user, else the default one line', async () => {
    const { svc, git } = service();
    await svc.commit({ id: 'art-1', message: '  Ship the landing page  ' });
    expect(git.commit.mock.calls[0]![1]).toMatchObject({ message: 'Ship the landing page' });
    expect(git.commit.mock.calls[0]![1]).not.toHaveProperty('agent');
    expect(artifactCommitMessage({ title: 'Big\n  site' })).toBe('Update the Big site artifact');
  });

  it('refuses while an agent of the artifact works, with nothing to commit, outside a repo, and for another artifact’s agent', async () => {
    for (const status of ['running', 'queued', 'starting', 'needs-permission'] as const) {
      const { svc, git } = service({ agents: [agent({ status })] });
      expect(await code(svc.commit({ id: 'art-1' }))).toBe('busy');
      expect(git.commit).not.toHaveBeenCalled();
    }
    expect(await code(service({ changes: 0 }).svc.commit({ id: 'art-1' }))).toBe('conflict');
    expect(await code(service({ meta: meta({ location: 'app-data' }) }).svc.commit({ id: 'art-1' }))).toBe('conflict');
    expect(await code(service({ ignored: 1 }).svc.commit({ id: 'art-1' }))).toBe('conflict');
    expect(await code(service({ agents: [agent({ artifactId: 'other' })] }).svc.commit({ id: 'art-1', agentId: 'a1' }))).toBe('invalid_input');
    // An archived agent of the artifact does not hold the commit back.
    expect(await code(service({ agents: [agent({ status: 'running', archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: false } })] }).svc.commit({ id: 'art-1' }))).toBe('ok');
  });

  it('reports a failing git commit as git_failed and still tells Source control', async () => {
    const { svc, git, changed, track } = service();
    git.commit.mockRejectedValueOnce(new Error('pre-commit hook failed'));
    expect(await code(svc.commit({ id: 'art-1' }))).toBe('git_failed');
    expect(changed).toHaveBeenCalledWith('p1');
    expect(track).not.toHaveBeenCalled();
  });
});

describe('ArtifactAgentService.plan (Plan with an agent)', () => {
  const boardMeta = meta({ id: 'board-1', title: 'Backlog', kind: 'board', location: 'app-data', entry: 'board.json' });
  function planner(opts: { agents?: AgentSummary[]; board?: KanbanBoard; mode?: 'default' | 'bypassPermissions' } = {}) {
    const project = mkdtempSync(join(tmpdir(), 'oide-plan-svc-'));
    const order: string[] = [];
    const spawn = vi.fn(async (spec: AgentSpecInput) => {
      order.push('spawn');
      return [agent({ id: 'planner', title: spec.title, artifactId: 'board-1', boardPlan: true })];
    });
    const stop = vi.fn(async (id: string) => void order.push(`stop:${id}`));
    const archive = vi.fn(async (id: string) => {
      order.push(`archive:${id}`);
      return agent({ id, archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: false } });
    });
    const track = vi.fn();
    const svc = new ArtifactAgentService({
      metaOf: (id) => (id === 'doc-1' ? meta({ id: 'doc-1', title: 'SSO notes', kind: 'doc' }) : boardMeta),
      agents: () => opts.agents ?? [],
      spawn,
      stop,
      archive,
      hasProject: (id) => id === 'p1',
      defaults: async () => ({ mode: opts.mode ?? 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } }),
      track,
      plan: { readBoard: async () => ({ board: opts.board ?? defaultBoard() }), projectPath: () => project },
    });
    return { svc, spawn, stop, archive, order, track, project };
  }

  it('starts the board agent in planning mode with the brief, the context inside the project, never in Bypass', async () => {
    const { svc, spawn, track, project } = planner({ mode: 'bypassPermissions' });
    await svc.plan({ id: 'board-1', goal: 'Add SSO', context: [{ kind: 'file', path: 'src/auth.ts' }, { kind: 'artifact', id: 'doc-1', title: 'x' }] });
    const spec = spawn.mock.calls[0]![0];
    expect(spec).toMatchObject({ projectId: 'p1', title: 'Plan: Add SSO', workIn: 'artifact-folder', artifactId: 'board-1', boardPlan: true, mode: 'auto' });
    expect(spec.goal).toMatch(/Plan this goal into cards on the oIDE kanban board "Backlog" \(board id board-1\)/);
    expect(spec.goal).toMatch(/## The goal\n\nAdd SSO/);
    expect(spec.goal).toMatch(/into "Proposed"/);
    expect(spec.goal).toMatch(/never into "Approved"/);
    expect(spec.goal).toContain('## Acceptance criteria');
    expect(spec.goal).toMatch(/Priority \(P0, P1, P2, P3\) and Effort \(S, M, L\)/);
    expect(spec.context).toEqual([
      { kind: 'file', path: join(realpathSync(project), 'src', 'auth.ts'), title: 'src/auth.ts' },
      { kind: 'artifact', id: 'doc-1', title: 'SSO notes' },
    ]);
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '2-5', source: 'header', images: '0', replaced: 'none' });
    // No images: no attachments and no line about screenshots.
    expect(spec).not.toHaveProperty('attachments');
    expect(spec.goal).not.toMatch(/screenshot/);
  });

  it('sends screenshots attached to the goal with the first message, and tells the planner to use them', async () => {
    const { svc, spawn, track } = planner();
    const image = { kind: 'image' as const, mediaType: 'image/png' as const, dataBase64: 'iVBORw0KGgoAAAAN', name: 'layout.png' };
    await svc.plan({ id: 'board-1', goal: 'Fix the layout', attachments: [image, { ...image, name: 'error.png' }] });
    const spec = spawn.mock.calls[0]![0];
    expect(spec.attachments).toEqual([image, { ...image, name: 'error.png' }]);
    expect(spec.goal).toContain('The person attached 2 screenshots with the goal');
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '0', source: 'header', images: '2-5', replaced: 'none' });
  });

  it('refuses files outside the project, a busy board, a board with no plan column and other kinds', async () => {
    const outside = planner();
    await expect(code(outside.svc.plan({ id: 'board-1', goal: 'x', context: [{ kind: 'file', path: '../secrets.txt' }] }))).resolves.toBe('invalid_input');
    await expect(code(outside.svc.plan({ id: 'board-1', goal: 'x', context: [{ kind: 'file', path: join(outside.project, 'a.ts') }] }))).resolves.toBe('invalid_input');
    expect(outside.spawn).not.toHaveBeenCalled();
    // A conversation still mid-turn: refused (the dialog offers Stop and plan), nothing ended.
    const working = planner({ agents: [agent({ artifactId: 'board-1', title: 'Add a card', status: 'running' })] });
    await expect(code(working.svc.plan({ id: 'board-1', goal: 'x' }))).resolves.toBe('busy');
    expect(working.archive).not.toHaveBeenCalled();
    expect(working.spawn).not.toHaveBeenCalled();
    const b = defaultBoard();
    const allRoles = { ...b, columns: b.columns.filter((c) => c.name === 'Approved' || c.name === 'Shipped') };
    allRoles.roles = { queue: allRoles.columns[0]!.id, done: [allRoles.columns[1]!.id] };
    // A refused plan never ends the board's conversation.
    const idleNoColumn = planner({ board: allRoles, agents: [agent({ artifactId: 'board-1', status: 'ready-for-review' })] });
    await expect(code(idleNoColumn.svc.plan({ id: 'board-1', goal: 'x' }))).resolves.toBe('conflict');
    expect(idleNoColumn.archive).not.toHaveBeenCalled();
  });

  it('ends an idle live conversation (it stays in History) and plans, without a busy error', async () => {
    const { svc, stop, order, track } = planner({ agents: [agent({ id: 'chat', artifactId: 'board-1', title: 'Add a Shipped column', status: 'ready-for-review' })] });
    const out = await svc.plan({ id: 'board-1', goal: 'Add SSO' });
    expect(out.id).toBe('planner');
    expect(stop).not.toHaveBeenCalled();
    expect(order).toEqual(['archive:chat', 'spawn']);
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '0', source: 'header', images: '0', replaced: 'idle' });
  });

  it('Stop and plan: stops a conversation that is still working, archives it, then plans', async () => {
    const { svc, order, track } = planner({ agents: [agent({ id: 'chat', artifactId: 'board-1', status: 'running' })] });
    await svc.plan({ id: 'board-1', goal: 'Add SSO', stop: true });
    expect(order).toEqual(['stop:chat', 'archive:chat', 'spawn']);
    expect(track).toHaveBeenCalledWith('board_plan_started', { context: '0', source: 'header', images: '0', replaced: 'stopped' });
  });
});

describe('artifactAgentTitle (History rows)', () => {
  it('is the first line of the first message, at most 60 characters', () => {
    expect(artifactAgentTitle({ title: 'Backlog' }, 'Add a Shipped column\nafter Done, please')).toBe('Add a Shipped column');
    expect(artifactAgentTitle({ title: 'Backlog' }, '\r\n\n  Sort   the   cards  \n')).toBe('Sort the cards');
    const long = artifactAgentTitle({ title: 'Backlog' }, 'Rewrite every card in the Proposed column so that each one has acceptance criteria');
    expect([...long].length).toBeLessThanOrEqual(60);
    expect(long.endsWith('…')).toBe(true);
    expect(long.startsWith('Rewrite every card in the Proposed column')).toBe(true);
  });

  it('falls back to "Edit <artifact>" when the message has no words', () => {
    expect(artifactAgentTitle({ title: 'Landing' }, '   ')).toBe('Edit Landing');
    expect(artifactAgentTitle({ title: 'Landing' })).toBe('Edit Landing');
  });
});
