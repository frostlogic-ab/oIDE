import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { researchSkeleton, researchTitle, type AgentSpecInput, type AgentSummary, type ArtifactMeta, type ModelStrategy, type PermissionMode } from '@oide/protocol';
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
