import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSummary, ArtifactMeta } from '@oide/protocol';
import { ArtifactAgentService, artifactCommitMessage, type ArtifactAgentDeps } from './artifact-agent.js';

const PROJECT = join('/work', 'site');
const meta = (over: Partial<ArtifactMeta> = {}): ArtifactMeta =>
  ({ id: 'art-1', slug: 'landing', title: 'Landing', kind: 'design', projectId: 'p1', location: 'repo', version: 3, entry: 'index.html', createdAt: 0, updatedAt: 0, ...over }) as ArtifactMeta;
const agent = (over: Partial<AgentSummary> = {}): AgentSummary =>
  ({ id: 'a1', projectId: 'p1', title: 'Edit Landing', status: 'ready-for-review', artifactId: 'art-1', ...over }) as AgentSummary;

function service(opts: { meta?: ArtifactMeta; agents?: AgentSummary[]; dir?: string; changes?: number; ignored?: boolean; statusFails?: boolean } = {}) {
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
    ignored: vi.fn(async () => opts.ignored ?? false),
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
    expect(git.ignored).toHaveBeenCalledWith(PROJECT, '.oide/artifacts/landing/artifact.json');
  });

  it('is never committable for an app-data artifact, a folder outside the project, a gitignored folder or no repository', async () => {
    expect(await service({ meta: meta({ location: 'app-data' }) }).svc.repoState('art-1')).toMatchObject({ committable: false, changes: 0 });
    const outside = service({ dir: join('/elsewhere', 'landing') });
    expect(await outside.svc.repoState('art-1')).toMatchObject({ committable: false, reason: expect.stringMatching(/not inside its project folder/) });
    expect(outside.git.status).not.toHaveBeenCalled();
    expect(await service({ dir: PROJECT }).svc.repoState('art-1')).toMatchObject({ committable: false });
    expect(await service({ ignored: true }).svc.repoState('art-1')).toMatchObject({ committable: false, reason: expect.stringMatching(/ignores/) });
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
    expect(await code(service({ ignored: true }).svc.commit({ id: 'art-1' }))).toBe('conflict');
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
