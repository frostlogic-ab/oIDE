import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { defaultBoard, LINE_EDGES, serializeBoard, type AgentSummary, type AutopilotRuns, type FlowEventKind, type IpcResult, type LineNode, type ProjectStatusAnswer } from '@oide/protocol';
import { ArtifactStore, defaultSettings, openStore, type FlowEvent } from '@oide/store';
import type { MainContext } from '../context.js';
import { registerArtifactHandlers } from '../handlers/artifacts.js';
import { IpcError, IpcRouter, ORCHESTRATOR_SENDER } from '../ipc/router.js';
import { AllowedRoots } from '../security/roots.js';
import { PreviewDrafts } from './artifact-preview.js';
import { autopilotRuns } from './autopilot-runs.js';
import type { Services } from './index.js';
import { bundledGuideSources, OrchestratorGuideService } from './orchestrator-guide.js';

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const ORCH = { agentId: 'agt-orch' };
const OTHER = { agentId: 'agt-builder' };

/**
 * `project_status` through the window's router: the real artifact handlers on the real store and artifact store (docs,
 * designs, boards as the person makes them), and the readiness panel's other commands answered by a stand-in for the
 * services they read (git, checks, accounts, CLIs, Autopilot, agents), set per test.
 */
function setup(opts: { projects?: number; trusted?: boolean; checks?: 'none' | 'accepted'; agents?: Array<Partial<AgentSummary>> } = {}) {
  const db = openStore(':memory:');
  const projects = Array.from({ length: opts.projects ?? 1 }, (_, i) => db.projects.open(tempDir(`oide-status-repo-${i}-`), { name: `todo-${i}` }));
  if (opts.trusted && projects[0]) db.projects.setTrusted(projects[0].id, true);
  const artifacts = new ArtifactStore({ db: db.database, appDataDir: tempDir('oide-status-app-'), projectPath: (id) => db.projects.pathOf(id), approvals: db.boardApprovals });
  const s = {
    store: db,
    artifacts,
    previewDrafts: new PreviewDrafts(),
    platform: {},
    thumbnails: { forget: async () => {} },
    agents: { list: () => [], supervisor: { get: () => undefined }, noteCardStarted: () => {} },
    cardChanges: { noteUserEdit: () => {} },
    projects: {
      get: (id: string) => db.projects.get(id),
      require: (id: string) => {
        const p = db.projects.get(id);
        if (!p) throw new IpcError(`Unknown project ${id}`, 'not_found');
        return p;
      },
    },
  } as unknown as Services;
  const ctx = { roots: new AllowedRoots(), log: { debug() {}, warn() {}, error() {} }, emit: () => {} } as unknown as MainContext;
  const router = new IpcRouter();
  registerArtifactHandlers(router, s, ctx);

  const planned = new Map<string, { version: number; boardId: string; at: number }>();
  const settings = defaultSettings();
  const check = { id: 'test', name: 'Test', command: 'pnpm test' };
  const now = 1_700_000_000_000;
  // The services behind the readiness panel's commands: a repo with no remote, gh signed in, nothing else running.
  const fakes: Record<string, (input: Record<string, unknown>) => unknown> = {
    'projects.list': () => db.projects.list(),
    'settings.get': () => settings,
    'artifacts.designPlanned': (i) => planned.get(i.id as string) ?? null,
    'git.prAvailable': (i) => (i.projectId ? { available: false, reason: 'This project has no git remote to open a pull request against.' } : { available: true }),
    'git.mainCi': (i) => ({ projectId: i.projectId, reason: 'no-remote', state: 'unknown', workflows: [], holding: false }),
    'git.readyWorktrees': (i) => ({ projectId: i.projectId, ready: 0, preparing: false }),
    'checks.forProject': () => ({ checks: opts.checks === 'accepted' ? [check] : [], trusted: true, accepted: opts.checks === 'accepted', hash: 'h', exists: opts.checks === 'accepted', errors: [], setup: { kind: 'lockfile', command: 'pnpm install', lockfile: 'pnpm-lock.yaml' } }),
    'settings.humanPaths': () => ({ builtIn: ['.github/workflows/**'], global: [], project: [], projectTrusted: true }),
    'accounts.usage': () => [{ accountId: 'default', label: 'Default', signedIn: 'yes', windows: [], tokensToday: 0 }],
    'providers.detect': (i) => ({ found: i.provider === 'claude', signedIn: 'unknown' }),
    'autopilot.status': () => ({ paused: false, boards: [] }),
    'agents.list': () => (opts.agents ?? []).map((a) => ({ projectId: projects[0]!.id, archived: false, ...a })),
    // The Autopilot screen's own past runs, on the real store's flow events.
    'autopilot.runs': (i) => autopilotRuns(db, i, now),
  };
  const commands: string[] = [];
  const dispatch = async (request: { command: string; input?: unknown }): Promise<IpcResult<unknown>> => {
    commands.push(request.command);
    const fake = fakes[request.command];
    if (fake) return { ok: true, value: fake((request.input ?? {}) as Record<string, unknown>) };
    return router.dispatch(request, ORCHESTRATOR_SENDER);
  };
  const svc = new OrchestratorGuideService({ isOrchestrator: (id) => id === ORCH.agentId, dispatch, now: () => now });
  const create = async (title: string, kind: 'doc' | 'design' | 'whiteboard' | 'board', content?: string) => {
    const r = await router.dispatch({ command: 'artifacts.create', input: { title, kind, projectId: projects[0]!.id, ...(content ? { content } : {}) } }, ORCHESTRATOR_SENDER);
    if (!r.ok) throw new Error(r.error.message);
    return r.value as { id: string };
  };
  return { db, projects, svc, create, planned, commands, fakes };
}

const station = (answer: ProjectStatusAnswer, boardIndex: number, id: string) => answer.status!.boards[boardIndex]!.readiness.stations.find((s) => s.id === id);

describe('project_status', () => {
  it('with no project open, says so and that it offers to add one', async () => {
    const { svc } = setup({ projects: 0 });
    expect(await svc.projectStatus(ORCH, {})).toEqual({ projects: [], note: expect.stringMatching(/No project is open.*[Oo]ffer/s) });
  });

  it('a fresh folder: a repo with no remote, no artifacts, no boards, no agents', async () => {
    const { svc, projects } = setup();
    const answer = await svc.projectStatus(ORCH, {});
    expect(answer.projects).toEqual([{ id: projects[0]!.id, name: 'todo-0' }]);
    expect(answer.status).toMatchObject({
      project: { id: projects[0]!.id, name: 'todo-0', trusted: false },
      git: { repo: true, remote: false, gh: true, note: expect.stringMatching(/No git remote/) },
      checks: null,
      artifacts: { total: 0, byKind: {}, byFolder: [], items: [] },
      boards: [],
      autopilot: { paused: false, boardsOn: 0 },
      agents: { live: [], needsYou: [] },
    });
    // No Autopilot run in the last 7 days: no line part.
    expect(answer.status!.line).toBeUndefined();
  });

  it('a project with only a doc', async () => {
    const { svc, create, projects } = setup();
    const doc = await create('Todo spec', 'doc', '# Todo\n');
    const answer = await svc.projectStatus(ORCH, { projectId: projects[0]!.id });
    expect(answer.status!.artifacts).toEqual({ total: 1, byKind: { doc: 1 }, byFolder: [{ folder: '(no folder)', count: 1 }], items: [{ id: doc.id, title: 'Todo spec', kind: 'doc' }] });
    expect(answer.status!.boards).toEqual([]);
  });

  it('a doc and a design but no board; the design asked about by artifactId is not planned', async () => {
    const { svc, create } = setup();
    await create('Todo spec', 'doc', '# Todo\n');
    const design = await create('Todo app', 'design', '<h1>Todo</h1>');
    const answer = await svc.projectStatus(ORCH, { artifactId: design.id });
    expect(answer.status!.artifacts.byKind).toEqual({ doc: 1, design: 1 });
    expect(answer.status!.boards).toEqual([]);
    expect(answer.artifact).toMatchObject({ id: design.id, title: 'Todo app', kind: 'design' });
    expect(answer.artifact!.plannedInto).toBeUndefined();
  });

  it('a board ready except Checks, planned from the design, with an agent that needs the person', async () => {
    const { svc, create, planned } = setup({ trusted: true, checks: 'none', agents: [{ id: 'agt-1', title: 'Build the list', status: 'needs-permission' }, { id: 'agt-2', title: 'Board chat', status: 'running', artifactId: 'x' }, { id: 'agt-o', title: 'Orchestrator', status: 'running', kind: 'orchestrator' }] });
    const design = await create('Todo app', 'design', '<h1>Todo</h1>');
    const b = defaultBoard();
    const at = 1;
    b.cards.push(
      { id: 'c1', title: 'List todos', column: b.roles!.queue!, props: {}, body: '## Acceptance criteria\n- [ ] Shows the todos', comments: [], agents: [], createdAt: at, updatedAt: at },
      { id: 'c2', title: 'Add a todo', column: b.roles!.inProgress!, props: {}, body: '', comments: [], agents: [], createdAt: at, updatedAt: at },
      { id: 'c3', title: 'Idea', column: b.columns[0]!.id, props: {}, body: '', comments: [], agents: [], createdAt: at, updatedAt: at },
    );
    const board = await create('Todo backlog', 'board', serializeBoard(b));
    planned.set(design.id, { version: 1, boardId: board.id, at: 2 });

    const answer = await svc.projectStatus(ORCH, {});
    const status = answer.status!;
    expect(status.project.trusted).toBe(true);
    expect(status.checks).toEqual({ declared: 0, accepted: false });
    expect(status.boards).toHaveLength(1);
    expect(status.boards[0]).toMatchObject({
      id: board.id,
      title: 'Todo backlog',
      cards: { queue: 1, inProgress: 1, inReview: 0, done: 0, other: 1, total: 3 },
      plannedFrom: [{ designId: design.id, title: 'Todo app', version: 1 }],
      autopilot: { on: false },
    });
    const stations = status.boards[0]!.readiness.stations;
    expect(stations.map((s) => s.id)).toEqual(['project', 'board', 'cards', 'checks', 'gate', 'human-paths', 'landing', 'merge', 'main-ci', 'accounts', 'limits']);
    expect(stations.filter((s) => s.state !== 'ready' && s.state !== 'off').map((s) => s.id)).toEqual(['checks']);
    expect(station(answer, 0, 'checks')).toMatchObject({ state: 'missing', text: expect.stringMatching(/No checks declared/) });
    expect(status.boards[0]!.readiness).toMatchObject({ ready: 10, total: 11 });
    expect(status.agents.live.map((a) => [a.id, a.kind])).toEqual([
      ['agt-1', 'builder'],
      ['agt-2', 'artifact agent'],
    ]);
    expect(status.agents.needsYou.map((a) => a.id)).toEqual(['agt-1']);
  });

  it('the same board with checks accepted is ready on every station', async () => {
    const { svc, create } = setup({ trusted: true, checks: 'accepted' });
    await create('Todo backlog', 'board', serializeBoard(defaultBoard()));
    const answer = await svc.projectStatus(ORCH, {});
    expect(answer.status!.boards[0]!.readiness).toMatchObject({ ready: 11, total: 11 });
    expect(answer.status!.checks).toEqual({ declared: 1, accepted: true });
  });

  it("missingStations: what a board's panel shows as missing; none once the checks are accepted", async () => {
    const bare = setup({ trusted: true });
    const board = await bare.create('Todo backlog', 'board', serializeBoard(defaultBoard()));
    expect((await bare.svc.missingStations(board.id)).map((s) => s.id)).toEqual(['checks']);
    const ready = setup({ trusted: true, checks: 'accepted' });
    expect(await ready.svc.missingStations((await ready.create('Todo backlog', 'board', serializeBoard(defaultBoard()))).id)).toEqual([]);
  });

  it("says the accounts are not ready when Claude Code's CLI is not found", async () => {
    const { svc, create, fakes } = setup({ trusted: true, checks: 'accepted' });
    await create('Todo backlog', 'board', serializeBoard(defaultBoard()));
    fakes['providers.detect'] = () => ({ found: false, signedIn: 'unknown' });
    const answer = await svc.projectStatus(ORCH, {});
    expect(station(answer, 0, 'accounts')).toMatchObject({ state: 'missing', text: expect.stringMatching(/Claude Code CLI is not found/) });
    expect(answer.status!.boards[0]!.readiness).toMatchObject({ ready: 10, total: 11 });
  });

  it('says whether Autopilot is on and paused, and null (never off) when autopilot.status could not be read', async () => {
    const { svc, create, fakes } = setup({ trusted: true, checks: 'accepted' });
    const on = await create('Todo backlog', 'board', serializeBoard(defaultBoard()));
    const off = await create('Ideas', 'board', serializeBoard(defaultBoard()));
    const autopilotOf = async () => {
      const status = (await svc.projectStatus(ORCH, {})).status!;
      return { line: status.autopilot, boards: Object.fromEntries(status.boards.map((b) => [b.id, b.autopilot])) };
    };
    fakes['autopilot.status'] = () => ({ paused: true, boards: [{ boardId: on.id, enabled: true, holding: 'Autopilot is paused' }] });
    expect(await autopilotOf()).toEqual({ line: { paused: true, boardsOn: 1 }, boards: { [on.id]: { on: true, blocked: 'Autopilot is paused' }, [off.id]: { on: false } } });
    fakes['autopilot.status'] = () => {
      throw new Error('autopilot.status failed');
    };
    expect(await autopilotOf()).toEqual({ line: { paused: null, boardsOn: null }, boards: { [on.id]: { on: null }, [off.id]: { on: null } } });
  });

  it('an untrusted project reads no checks: Project is missing and the stations after it wait', async () => {
    const { svc, create, commands } = setup({ trusted: false });
    await create('Todo backlog', 'board', serializeBoard(defaultBoard()));
    const answer = await svc.projectStatus(ORCH, {});
    expect(station(answer, 0, 'project')).toMatchObject({ state: 'missing' });
    expect(station(answer, 0, 'checks')).toMatchObject({ state: 'waiting' });
    expect(commands).not.toContain('checks.forProject');
  });

  it('a project with two Autopilot runs in the last 7 days: the line part says what autopilot.runs says', async () => {
    const M = 60_000;
    const { svc, db, projects, fakes } = setup({ agents: [{ id: 'agt-b', title: 'Add a todo', status: 'running', workIn: 'worktree-from-main', autopilot: { boardId: 'b1', cardId: 'c2' } }] });
    const projectId = projects[0]!.id;
    const builder = (id: string, cardId: string, title: string) =>
      db.agents.insert({ id, projectId, title, spec: { projectId, title, goal: title, strategy: { kind: 'single' as const, lead: { model: 'opus' } }, autopilot: { boardId: 'b1', cardId, cardTitle: title } }, status: 'running' });
    const now = 1_700_000_000_000;
    const add = (agentId: string, kind: FlowEventKind, minutesAgo: number, extra: Partial<FlowEvent> = {}) => db.flow.add({ agentId, projectId, kind, at: now - minutesAgo * M, ...extra });
    // Merged after one round the reviewer sent back: approved 5 hours ago, most of its time building.
    builder('agt-a', 'c1', 'List todos');
    add('agt-a', 'card_approved', 300, { boardId: 'b1', cardId: 'c1' });
    add('agt-a', 'started', 290);
    add('agt-a', 'submitted', 200);
    add('agt-a', 'review_done', 180, { value: 20 * M });
    add('agt-a', 'sent_back', 180, { value: 1 });
    add('agt-a', 'submitted', 120);
    add('agt-a', 'review_done', 110, { value: 10 * M });
    add('agt-a', 'gate_verified', 110, { value: 1 });
    add('agt-a', 'merged', 100);
    // Still open: the checks sent it back once and it builds again.
    builder('agt-b', 'c2', 'Add a todo');
    add('agt-b', 'card_approved', 100, { boardId: 'b1', cardId: 'c2' });
    add('agt-b', 'started', 95);
    add('agt-b', 'submitted', 40);
    add('agt-b', 'sent_back', 35, { value: 0 });

    const line = (await svc.projectStatus(ORCH, {})).status!.line!;
    const runs = fakes['autopilot.runs']!({ range: '7d', projectId }) as AutopilotRuns;
    expect(runs.runs).toHaveLength(2);
    expect(line).toMatchObject({ range: '7d', runs: 2, merged: 1, open: 1, sentBack: { checks: 1, review: 1, conflicts: 0, unknown: 0 }, live: { build: 1 } });
    // The same numbers as autopilot.runs: counts, lead time, send-backs by step, loops and the stage with the most time.
    const o = runs.outcomes;
    expect(line.runs).toBe(o.merged + o.discarded + o.archived + o.open);
    expect(line.merged).toBe(o.merged);
    expect(line.medianLeadMs).toBe(runs.runs.find((r) => r.outcome === 'merged')!.leadMs);
    for (const step of ['checks', 'review', 'conflicts', 'unknown'] as const) expect(line.sentBack[step], step).toBe(runs.runs.reduce((n, r) => n + r.sentBack[step], 0));
    const loops = Object.fromEntries(runs.edges.filter((e) => LINE_EDGES.find((d) => d.id === e.id)!.kind !== 'flow').map((e) => [e.id, e.n]));
    expect(line.loops).toEqual(loops);
    expect(line.loops).toMatchObject({ 'checks-build': 1, 'review-build': 1 });
    const totals = new Map<LineNode, number>();
    for (const r of runs.runs) for (const [n, ms] of Object.entries(r.msByNode) as Array<[LineNode, number]>) totals.set(n, (totals.get(n) ?? 0) + ms);
    const most = [...totals.entries()].sort((a, b) => b[1] - a[1])[0]!;
    expect(line.mostTime).toMatchObject({ stage: most[0], medianMs: runs.nodes[most[0]]!.medianMs });
    expect(line.mostTime!.stage).toBe('build');

    // Another project's runs are not this project's line.
    const { svc: other } = setup();
    expect((await other.projectStatus(ORCH, {})).status!.line).toBeUndefined();
  });

  it('with several projects and none named, lists them and asks which', async () => {
    const { svc } = setup({ projects: 2 });
    const answer = await svc.projectStatus(ORCH, {});
    expect(answer.projects).toHaveLength(2);
    expect(answer.status).toBeUndefined();
    expect(answer.note).toMatch(/Several projects/);
  });

  it('refuses any agent but the orchestrator, and an unknown project', async () => {
    const { svc } = setup();
    await expect(svc.projectStatus(OTHER, {})).rejects.toThrow(/only for oIDE's orchestrator/);
    await expect(svc.projectStatus(ORCH, { projectId: 'prj-gone' })).rejects.toThrow(/No open project/);
  });
});

describe('oide_guide', () => {
  const { svc } = setup();
  const sources = bundledGuideSources();

  it('with no argument, gives the feature index with every feature file, the examples and the guide pages', () => {
    const index = svc.guide(ORCH, {}) as { features: Array<{ id: string; title: string; summary: string }>; examples: { id: string }; guide: string[] };
    expect(index.features.map((f) => `${f.id}.md`)).toEqual(Object.keys(sources.features).sort());
    for (const f of index.features) {
      expect(f.title, f.id).toBeTruthy();
      expect(f.summary, f.id).toBeTruthy();
    }
    expect(index.examples.id).toBe('examples');
    expect(index.guide).toContain('worktrees-and-review.md');
  });

  it('gives each feature file in full, and the examples', () => {
    for (const name of Object.keys(sources.features)) {
      const id = name.replace(/\.md$/, '');
      const f = svc.guide(ORCH, { feature: id }) as { id: string; text: string; commands: string[] };
      expect(f.id).toBe(id);
      expect(f.text).toContain('## When not to use it');
      expect(Array.isArray(f.commands)).toBe(true);
    }
    expect((svc.guide(ORCH, { feature: 'examples' }) as { text: string }).text).toContain('examples, not scripts');
    expect(svc.guide(ORCH, { feature: 'teleport' })).toMatchObject({ ok: false, error: expect.stringMatching(/No feature "teleport"/) });
  });

  it('finds a user guide section by search: "how does the verification gate work?"', () => {
    const r = svc.guide(ORCH, { search: 'How does the verification gate work?' }) as { hits: Array<{ source: string; ref: string; heading: string }> };
    expect(r.hits.some((h) => h.source === 'guide' && h.ref === 'worktrees-and-review.md' && h.heading.endsWith('The verification gate'))).toBe(true);
    expect((svc.guide(ORCH, { search: 'xylophone quasar' }) as { hits: unknown[]; note: string }).note).toMatch(/Nothing matched/);
  });

  it('gives the Autopilot line by its feature id, and finds it searching "bottleneck"', () => {
    const f = svc.guide(ORCH, { feature: 'autopilot-line' }) as { id: string; screens: string[]; commands: string[]; text: string };
    expect(f).toMatchObject({ id: 'autopilot-line', screens: ['autopilot'] });
    expect(f.commands).toEqual(expect.arrayContaining(['autopilot.runs', 'settings.update', 'autopilot.setEnabled', 'autopilot.pause']));
    expect(f.text).toMatch(/bottleneck/);
    const r = svc.guide(ORCH, { search: 'bottleneck' }) as { hits: Array<{ source: string; ref: string }> };
    expect(r.hits[0]).toMatchObject({ source: 'feature', ref: 'autopilot-line' });
  });

  it('refuses any agent but the orchestrator', () => {
    expect(() => svc.guide(OTHER, {})).toThrow(/only for oIDE's orchestrator/);
  });
});
