import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { researchDesignBrief, researchDocBrief, researchPlanGoal, researchSkeleton, researchTitle, type AgentSpecInput, type AgentSummary, type ArtifactMeta, type ModelStrategy, type PermissionMode } from '@oide/protocol';
import { ResearchService, type ResearchDeps, type StartResearchInput } from './research.js';

/** Research with an agent (ADR 0056): ResearchService.start checks, creates the record, starts its agent. */

const PROJECT = realpathSync(mkdtempSync(join(tmpdir(), 'oide-research-')));
mkdirSync(join(PROJECT, 'src'), { recursive: true });

const meta = (over: Partial<ArtifactMeta> = {}): ArtifactMeta =>
  ({ id: 'art-1', slug: 'x', title: 'X', kind: 'doc', projectId: 'p1', location: 'app-data', version: 1, entry: 'doc.md', fileCount: 1, createdAt: 0, updatedAt: 0, ...over }) as ArtifactMeta;

const ROUTED: ModelStrategy = {
  kind: 'routed',
  lead: { model: 'opus', effort: 'high' },
  simple: { model: 'haiku' },
  standard: { model: 'sonnet' },
  complex: { model: 'opus' },
} as ModelStrategy;

function service(opts: { mode?: PermissionMode; strategy?: ModelStrategy; spawnFails?: boolean; accountId?: string } = {}) {
  const artifacts = new Map<string, ArtifactMeta>([
    ['board-1', meta({ id: 'board-1', title: 'Roadmap', kind: 'board' })],
    ['doc-1', meta({ id: 'doc-1', title: 'Spec' })],
    ['other-1', meta({ id: 'other-1', title: 'Elsewhere', projectId: 'p2' })],
    ['repo-untrusted', meta({ id: 'repo-untrusted', title: 'Shared', projectId: 'p3', location: 'repo' })],
  ]);
  const placement = new Map<string, string>([['board-1', 'folder-roadmaps']]);
  const created: ArtifactMeta[] = [];
  const deleted: string[] = [];
  const spawned: AgentSpecInput[] = [];
  const track = vi.fn();
  const deps: ResearchDeps = {
    project: (id) => (id === 'p1' ? { id: 'p1', name: 'site', path: PROJECT, trusted: true } : id === 'p3' ? { id: 'p3', name: 'other', path: '/x', trusted: false } : undefined),
    metaOf: (id) => {
      const m = artifacts.get(id);
      if (!m) throw new Error(`Unknown artifact ${id}`);
      return m;
    },
    folders: {
      exists: (id) => id === 'folder-roadmaps' || id === 'folder-research',
      folderOf: (id) => placement.get(id),
      place: (id, folderId) => void placement.set(id, folderId),
    },
    create: async (input) => {
      const m = meta({ id: `rec-${created.length + 1}`, title: input.title, projectId: input.projectId, location: input.location, research: input.research });
      created.push(m);
      artifacts.set(m.id, m);
      return m;
    },
    delete: async (id) => {
      deleted.push(id);
      artifacts.delete(id);
      placement.delete(id);
    },
    defaults: async () => ({ mode: opts.mode ?? 'acceptEdits', strategy: opts.strategy ?? ROUTED, ...(opts.accountId ? { accountId: opts.accountId } : {}) }),
    spawn: async (spec) => {
      spawned.push(spec);
      if (opts.spawnFails) throw Object.assign(new Error('The CLI is missing'), { code: 'forbidden' });
      return [{ id: 'agt-r', projectId: spec.projectId, title: spec.title, artifactId: spec.artifactId, purpose: spec.purpose, status: 'starting' } as AgentSummary];
    },
    track,
  };
  const contents = new Map<string, string>();
  const wrapped: ResearchDeps = {
    ...deps,
    create: async (input) => {
      const m = await deps.create(input);
      contents.set(m.id, input.content);
      return m;
    },
  };
  return { svc: new ResearchService(wrapped), created, deleted, spawned, track, placement, contents };
}

const base: StartResearchInput = { projectId: 'p1', question: 'Should we add SSO?\nFor teams on the Pro plan.', source: 'artifacts' };
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);

describe('ResearchService.start', () => {
  it('refuses before anything is created: an unknown project, folder or from, a file outside the project, an artifact of another project or of an untrusted repo, a link that is not http(s)', async () => {
    const { svc, created, spawned } = service();
    const cases: Array<[Partial<StartResearchInput>, string]> = [
      [{ projectId: 'gone' }, 'not_found'],
      [{ folderId: 'no-such-folder' }, 'not_found'],
      [{ from: 'nope' }, 'not_found'],
      [{ from: 'other-1' }, 'invalid_input'],
      [{ context: [{ kind: 'file', path: '../secrets.txt' }] }, 'invalid_input'],
      [{ context: [{ kind: 'file', path: 'src/../../outside.txt' }] }, 'invalid_input'],
      [{ context: [{ kind: 'file', path: join(PROJECT, 'src', 'a.ts') }] }, 'invalid_input'],
      [{ context: [{ kind: 'artifact', id: 'other-1', title: 'Elsewhere' }] }, 'invalid_input'],
      [{ context: [{ kind: 'artifact', id: 'repo-untrusted', title: 'Shared' }] }, 'invalid_input'],
      [{ context: [{ kind: 'artifact', id: 'missing', title: 'Missing' }] }, 'not_found'],
      [{ context: [{ kind: 'url', url: 'file:///etc/passwd' }] }, 'invalid_input'],
    ];
    for (const [patch, want] of cases) expect(await code(svc.start({ ...base, ...patch })), JSON.stringify(patch)).toBe(want);
    expect(created).toEqual([]);
    expect(spawned).toEqual([]);
  });

  it('creates the record (title, skeleton, marker) in the folder asked for, and starts its research agent with the brief', async () => {
    const { svc, created, spawned, placement, contents, track } = service({ accountId: 'acc-1' });
    const out = await svc.start({
      ...base,
      folderId: 'folder-research',
      from: 'board-1',
      context: [
        { kind: 'artifact', id: 'doc-1', title: 'renderer title' },
        { kind: 'file', path: 'src/a.ts' },
        { kind: 'url', url: 'https://example.com/sso' },
      ],
      depth: 'quick',
    });
    expect(created).toHaveLength(1);
    expect(out.meta).toMatchObject({ id: 'rec-1', title: researchTitle(base.question), projectId: 'p1', location: 'app-data', research: { question: base.question, from: 'board-1' } });
    expect(contents.get('rec-1')).toBe(researchSkeleton(base.question));
    expect(placement.get('rec-1')).toBe('folder-research');
    expect(out.agent).toMatchObject({ id: 'agt-r', purpose: 'research' });

    const spec = spawned[0]!;
    expect(spec).toMatchObject({
      projectId: 'p1',
      title: researchTitle(base.question),
      workIn: 'artifact-folder',
      artifactId: 'rec-1',
      purpose: 'research',
      mode: 'acceptEdits',
      strategy: ROUTED,
      accountId: 'acc-1',
      techniques: [],
      extensions: [],
    });
    expect(spec.context).toEqual([
      { kind: 'artifact', id: 'doc-1', title: 'Spec' },
      { kind: 'file', path: join(PROJECT, 'src', 'a.ts'), title: 'src/a.ts' },
      { kind: 'url', url: 'https://example.com/sso' },
    ]);
    expect(spec.goal).toContain('Should we add SSO?');
    expect(spec.goal).toContain('artifact id rec-1');
    expect(spec.goal).toContain('- https://example.com/sso');
    expect(spec.goal).toContain('started on the board "Roadmap" (artifact id board-1)');
    expect(spec.goal).toContain('This is a quick research');
    expect(spec.goal).toContain(PROJECT);
    expect(track).toHaveBeenCalledWith('research_started', { source: 'artifacts', depth: 'quick', context: '2-5', urls: '1', images: '0', mode: 'acceptEdits', model: 'default', from: 'board' });
  });

  it('takes the title given, and files the record beside the artifact it was started on when no folder is given', async () => {
    const { svc, placement } = service();
    const out = await svc.start({ ...base, title: 'SSO options', from: 'board-1' });
    expect(out.meta.title).toBe('SSO options');
    expect(placement.get(out.meta.id)).toBe('folder-roadmaps');
    const loose = await svc.start({ ...base, from: 'doc-1' });
    expect(placement.has(loose.meta.id)).toBe(false);
  });

  it('deletes the record when its agent cannot start, and returns the error', async () => {
    const { svc, created, deleted, placement, track } = service({ spawnFails: true });
    await expect(svc.start({ ...base, folderId: 'folder-research' })).rejects.toThrow(/CLI is missing/);
    expect(created.map((m) => m.id)).toEqual(['rec-1']);
    expect(deleted).toEqual(['rec-1']);
    expect(placement.has('rec-1')).toBe(false);
    expect(track).not.toHaveBeenCalled();
  });

  it('turns the project default Bypass into Auto (never Bypass)', async () => {
    const { svc, spawned, track } = service({ mode: 'bypassPermissions' });
    await svc.start(base);
    expect(spawned[0]!.mode).toBe('auto');
    expect(track.mock.calls[0]![1]).toMatchObject({ mode: 'auto' });
    await svc.start({ ...base, mode: 'plan' });
    expect(spawned[1]!.mode).toBe('plan');
  });

  it("a picked model replaces only the strategy's lead; a custom lead runs one model on no account", async () => {
    const { svc, spawned, track } = service({ accountId: 'acc-1' });
    await svc.start({ ...base, model: { model: 'sonnet', effort: 'medium' } });
    expect(spawned[0]!.strategy).toEqual({ ...ROUTED, lead: { model: 'sonnet', effort: 'medium' } });
    expect(spawned[0]!.accountId).toBe('acc-1');
    expect(track.mock.calls[0]![1]).toMatchObject({ model: 'sonnet' });
    await svc.start({ ...base, model: { model: 'custom:local' } });
    expect(spawned[1]!.strategy).toEqual({ kind: 'single', lead: { model: 'custom:local' } });
    expect(spawned[1]!).not.toHaveProperty('accountId');
    expect(track.mock.calls[1]![1]).toMatchObject({ model: 'custom' });
  });
});

describe('ResearchService.handoff (research_handoff, research.md › Hand-over by the agent)', () => {
  /** agt-r is the research agent of rec-1 (in folder-research); boards b-old and b-new belong to p1, b-p2 to p2. */
  function handoffService(opts: { from?: string; boards?: ArtifactMeta[]; startFails?: boolean; busy?: string; untrusted?: boolean; location?: 'repo' | 'app-data' } = {}) {
    const record = meta({ id: 'rec-1', title: 'Research: SSO for teams', research: { question: 'SSO?', ...(opts.from ? { from: opts.from } : {}) }, ...(opts.location ? { location: opts.location } : {}) });
    const boards = opts.boards ?? [meta({ id: 'b-old', title: 'Old board', kind: 'board', updatedAt: 10 }), meta({ id: 'b-new', title: 'New board', kind: 'board', updatedAt: 20 })];
    const artifacts = new Map<string, ArtifactMeta>([[record.id, record], ...boards.map((b) => [b.id, b] as const), ['b-p2', meta({ id: 'b-p2', title: 'Other', kind: 'board', projectId: 'p2' })], ['doc-1', meta({ id: 'doc-1', title: 'Spec' })]]);
    const placement = new Map<string, string>([['rec-1', 'folder-research']]);
    const created: ArtifactMeta[] = [];
    const deleted: string[] = [];
    const plans: unknown[] = [];
    const starts: unknown[] = [];
    const track = vi.fn();
    const svc = new ResearchService({
      project: (id) => (id === 'p1' ? { id: 'p1', name: 'site', path: PROJECT, trusted: !opts.untrusted } : undefined),
      metaOf: (id) => {
        const m = artifacts.get(id);
        if (!m) throw new Error(`Unknown artifact ${id}`);
        return m;
      },
      folders: { exists: () => true, folderOf: (id) => placement.get(id), place: (id, folderId) => void placement.set(id, folderId) },
      create: async () => {
        throw new Error('not used');
      },
      delete: async (id) => {
        deleted.push(id);
        artifacts.delete(id);
        placement.delete(id);
      },
      defaults: async () => ({ mode: 'acceptEdits', strategy: ROUTED }),
      spawn: async () => [],
      handoff: {
        recordOf: (agentId) => (agentId === 'agt-r' ? 'rec-1' : undefined),
        boards: async (projectId) => [...artifacts.values()].filter((m) => m.kind === 'board' && m.projectId === projectId),
        assertRoom: (id) => {
          if (id === opts.busy) throw Object.assign(new Error('Old board has 3 live conversations: end one first.'), { code: 'busy' });
        },
        plan: async (input) => (plans.push(input), { id: 'agt-plan', title: 'Plan', status: 'starting' } as AgentSummary),
        startAgent: async (input) => {
          starts.push(input);
          if (opts.startFails) throw new Error('Old board has 3 live conversations.');
          return { id: 'agt-made', title: 'Made', status: 'starting' } as AgentSummary;
        },
        create: async (input) => {
          const m = meta({ id: `new-${created.length + 1}`, title: input.title, kind: input.kind, projectId: input.projectId, location: input.location });
          created.push(m);
          artifacts.set(m.id, m);
          return m;
        },
      },
      track,
    });
    return { svc, artifacts, placement, created, deleted, plans, starts, track };
  }

  it('chooses the board: boardId, else the board the research was started on, else the most recently changed board', async () => {
    expect(await handoffService({ from: 'b-old' }).svc.handoffCheck('agt-r', { to: 'cards', brief: 'x', boardId: 'b-new' })).toEqual({ title: 'New board', boardId: 'b-new' });
    expect(await handoffService({ from: 'b-old' }).svc.handoffCheck('agt-r', { to: 'cards', brief: 'x' })).toEqual({ title: 'Old board', boardId: 'b-old' });
    // Started on a doc (not a board): the most recently changed board.
    expect(await handoffService({ from: 'doc-1' }).svc.handoffCheck('agt-r', { to: 'cards', brief: 'x' })).toEqual({ title: 'New board', boardId: 'b-new' });
    expect(await handoffService().svc.handoffCheck('agt-r', { to: 'cards', brief: 'x' })).toEqual({ title: 'New board', boardId: 'b-new' });
    // A board of another project, or no board at all, is refused.
    await expect(handoffService().svc.handoffCheck('agt-r', { to: 'cards', brief: 'x', boardId: 'b-p2' })).rejects.toThrow(/not a kanban board of this project/);
    await expect(handoffService().svc.handoffCheck('agt-r', { to: 'cards', brief: 'x', boardId: 'doc-1' })).rejects.toThrow(/not a kanban board of this project/);
  });

  it('refuses a project without a board with that sentence, and counts it as refused', async () => {
    const { svc, plans, track } = handoffService({ boards: [] });
    await expect(svc.handoffCheck('agt-r', { to: 'cards', brief: 'x' })).rejects.toThrow('This project has no kanban board: ask the person to create one.');
    await expect(svc.handoff('agt-r', { to: 'cards', brief: 'x' })).rejects.toThrow('This project has no kanban board: ask the person to create one.');
    expect(plans).toEqual([]);
    expect(track).toHaveBeenCalledWith('research_handoff', { to: 'cards', via: 'agent', outcome: 'refused' });
  });

  it('refuses a board at its conversation cap, any agent but a research agent, and a repo record of an untrusted project', async () => {
    await expect(handoffService({ busy: 'b-new' }).svc.handoffCheck('agt-r', { to: 'cards', brief: 'x' })).rejects.toThrow(/3 live conversations/);
    await expect(handoffService().svc.handoffCheck('agt-other', { to: 'design', brief: 'x' })).rejects.toThrow(/Only the research agent/);
    await expect(handoffService({ untrusted: true, location: 'repo' }).svc.handoffCheck('agt-r', { to: 'doc', brief: 'x' })).rejects.toThrow(/not trusted/);
  });

  it('cards: the planning agent on the board the person allowed, with the record as context and source research', async () => {
    const { svc, plans, track } = handoffService();
    const approved = await svc.handoffCheck('agt-r', { to: 'cards', brief: 'Plan the SSO work.' });
    const out = await svc.handoff('agt-r', { to: 'cards', brief: 'Plan the SSO work.' }, approved);
    expect(out).toEqual({ to: 'cards', artifactId: 'b-new', agentId: 'agt-plan', title: 'New board', next: "The planning agent works in New board's Agent panel; the person approves its cards." });
    expect(plans).toHaveLength(1);
    const plan = plans[0] as { id: string; projectId: string; goal: string; context: unknown[]; source: string };
    expect(plan).toMatchObject({ id: 'b-new', projectId: 'p1', source: 'research', context: [{ kind: 'artifact', id: 'rec-1', title: 'Research: SSO for teams' }] });
    expect(plan.goal).toContain(researchPlanGoal({ title: 'Research: SSO for teams' }));
    expect(plan.goal).toContain('Plan the SSO work.');
    expect(track).toHaveBeenLastCalledWith('research_handoff', { to: 'cards', via: 'agent', outcome: 'started' });
  });

  it('design / doc: a new artifact beside the record and its agent, with the record as context', async () => {
    const { svc, created, starts, placement } = handoffService();
    const approved = await svc.handoffCheck('agt-r', { to: 'design', brief: 'The sign-in screens.' });
    expect(approved).toEqual({ title: 'SSO for teams' });
    const out = await svc.handoff('agt-r', { to: 'design', brief: 'The sign-in screens.' }, approved);
    expect(created[0]).toMatchObject({ title: 'SSO for teams', kind: 'design', projectId: 'p1', location: 'app-data' });
    expect(placement.get(created[0]!.id)).toBe('folder-research');
    expect(starts[0]).toMatchObject({ id: created[0]!.id, projectId: 'p1', byAgent: true, context: [{ kind: 'artifact', id: 'rec-1', title: 'Research: SSO for teams' }] });
    expect((starts[0] as { text: string }).text).toContain(researchDesignBrief({ id: 'rec-1', title: 'Research: SSO for teams' }));
    expect(out).toMatchObject({ to: 'design', artifactId: created[0]!.id, agentId: 'agt-made', title: 'SSO for teams' });

    const doc = handoffService();
    const a = await doc.svc.handoffCheck('agt-r', { to: 'doc', brief: 'An ADR.', docType: 'adr' });
    expect(a).toEqual({ title: 'ADR: SSO for teams' });
    await doc.svc.handoff('agt-r', { to: 'doc', brief: 'An ADR.', docType: 'adr', title: 'Ignored: the approved title wins' }, a);
    expect(doc.created[0]).toMatchObject({ title: 'ADR: SSO for teams', kind: 'doc' });
    expect((doc.starts[0] as { text: string }).text).toContain(researchDocBrief({ id: 'rec-1', title: 'Research: SSO for teams', docType: 'adr' }));
  });

  it('a design or doc whose agent cannot start leaves no artifact behind', async () => {
    for (const to of ['design', 'doc'] as const) {
      const { svc, created, deleted, artifacts, placement, track } = handoffService({ startFails: true });
      await expect(svc.handoff('agt-r', { to, brief: 'x', title: 'Made' })).rejects.toThrow(/live conversations/);
      expect(created).toHaveLength(1);
      expect(deleted).toEqual([created[0]!.id]);
      expect(artifacts.has(created[0]!.id)).toBe(false);
      expect(placement.has(created[0]!.id)).toBe(false);
      expect(track).toHaveBeenLastCalledWith('research_handoff', { to, via: 'agent', outcome: 'refused' });
    }
  });

  it('counts a Deny as declined and a withdrawn prompt as nothing', () => {
    const { svc, track } = handoffService();
    svc.handoffRelease('agt-r', { to: 'doc', brief: 'x' }, 'abandoned');
    expect(track).not.toHaveBeenCalled();
    svc.handoffRelease('agt-r', { to: 'doc', brief: 'x' }, 'denied');
    expect(track).toHaveBeenCalledWith('research_handoff', { to: 'doc', via: 'agent', outcome: 'declined' });
  });
});
