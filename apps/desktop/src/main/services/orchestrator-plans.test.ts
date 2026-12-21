import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestratorPlansFile, type OrchestratorPlans, type PlanUpdateInput, type ProjectStatusReport } from '@oide/protocol';
import { OrchestratorPlansService } from './orchestrator-plans.js';

const ORCH = { agentId: 'agt-orch' };
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** A project's live state as `project_status` reports it: only what the checks read. */
function report(over: { artifacts?: Array<{ id: string; kind: string; title?: string }>; boards?: ProjectStatusReport['boards']; checks?: ProjectStatusReport['checks'] } = {}): ProjectStatusReport {
  const items = (over.artifacts ?? []).map((a) => ({ id: a.id, kind: a.kind, title: a.title ?? a.id }));
  return {
    project: { id: 'p1', name: 'todo', trusted: true },
    git: { repo: true, remote: true, gh: true },
    checks: over.checks ?? null,
    artifacts: { total: items.length, byKind: {}, byFolder: [], items },
    boards: over.boards ?? [],
    autopilot: { paused: false, boardsOn: 0 },
    agents: { live: [], needsYou: [] },
  };
}

function setup(opts: { dir?: string; status?: () => ProjectStatusReport | undefined; now?: () => number } = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'oide-plans-'));
  if (!opts.dir) dirs.push(dir);
  const file = join(dir, 'orchestrator', 'plans.json');
  const pushed: OrchestratorPlans[] = [];
  const tracked: unknown[] = [];
  let n = 0;
  let clock = 1_000;
  const service = new OrchestratorPlansService({
    file,
    isOrchestrator: (id) => id === ORCH.agentId,
    status: async () => opts.status?.(),
    emit: (p) => pushed.push(p),
    track: (p) => tracked.push(p),
    now: opts.now ?? (() => (clock += 10)),
    newId: () => `plan-${++n}`,
  });
  return { service, dir, file, pushed, tracked };
}

const todoApp = (over: Partial<PlanUpdateInput> = {}): PlanUpdateInput => ({
  title: 'Todo app',
  projectId: 'p1',
  steps: [
    { name: 'Write the spec', feature: 'doc', state: 'doing' },
    { name: 'Design the screens', feature: 'design', state: 'todo' },
    { name: 'Plan the board', feature: 'plan-the-build', state: 'todo' },
    { name: 'Turn on Autopilot', feature: 'autopilot', state: 'todo' },
  ],
  current: 0,
  ...over,
});

describe('OrchestratorPlansService', () => {
  it('keeps a plan across a restart: a new service reads plans.json back, active plan and steps included', async () => {
    const a = setup();
    const out = (await a.service.update(ORCH, todoApp())) as { plan: { id: string } };
    expect(out.plan.id).toBe('plan-1');
    await a.service.update(ORCH, todoApp({ id: 'plan-1', steps: todoApp().steps.map((s, i) => (i === 0 ? { ...s, state: 'done' as const } : i === 1 ? { ...s, state: 'doing' as const } : s)), current: 1 }));
    expect(OrchestratorPlansFile.parse(JSON.parse(readFileSync(a.file, 'utf8'))).plans).toHaveLength(1);

    // oIDE restarts: a fresh service on the same file.
    const b = setup({ dir: a.dir });
    const listed = b.service.list();
    expect(listed.activeId).toBe('plan-1');
    expect(listed.plans[0]).toMatchObject({ title: 'Todo app', projectId: 'p1', current: 1 });
    expect(listed.plans[0]!.steps.map((s) => s.state)).toEqual(['done', 'doing', 'todo', 'todo']);
  });

  it('a re-plan replaces the steps and keeps the done ones', async () => {
    const { service, pushed } = setup();
    await service.update(ORCH, todoApp());
    await service.update(ORCH, todoApp({ id: 'plan-1', steps: todoApp().steps.map((s, i) => (i === 0 ? { ...s, state: 'done' as const, note: 'Spec written', produced: { target: 'artifact' as const, id: 'doc-1' } } : s)), current: 1 }));

    // The person wants a whiteboard first and no Autopilot; the new list leaves the spec out and names "Design the screens" as todo.
    await service.update(ORCH, {
      id: 'plan-1',
      title: 'Todo app',
      steps: [
        { name: 'Sketch on a whiteboard', feature: 'whiteboard', state: 'todo' },
        { name: 'Design the screens', feature: 'design', state: 'todo' },
        { name: 'Plan the board', feature: 'plan-the-build', state: 'todo' },
      ],
      current: 0,
    });
    const plan = service.list().plans[0]!;
    expect(plan.steps.map((s) => [s.name, s.state])).toEqual([
      ['Write the spec', 'done'],
      ['Sketch on a whiteboard', 'todo'],
      ['Design the screens', 'todo'],
      ['Plan the board', 'todo'],
    ]);
    // The kept done step keeps what it produced; current follows the given list.
    expect(plan.steps[0]).toMatchObject({ note: 'Spec written', produced: { target: 'artifact', id: 'doc-1' } });
    expect(plan.current).toBe(1);
    // Only the new step is highlighted; the window got the change.
    expect(plan.changed).toEqual([1]);
    expect(pushed.at(-1)!.plans[0]!.revision).toBe(2);

    // A done step the new list names again as todo stays done.
    await service.update(ORCH, { id: 'plan-1', title: 'Todo app', steps: [{ name: 'write the spec', state: 'todo' }, { name: 'Plan the board', state: 'doing' }], current: 1 });
    expect(service.list().plans[0]!.steps.map((s) => [s.name, s.state])).toEqual([
      ['write the spec', 'done'],
      ['Plan the board', 'doing'],
    ]);
  });

  it('a step done by hand shows as done after project_status, and what was already there never counts', async () => {
    // When the plan is proposed the project already has an old design and no doc.
    let state = report({ artifacts: [{ id: 'design-old', kind: 'design' }] });
    const { service, pushed } = setup({ status: () => state });
    // Nothing is under way yet: a step the orchestrator is doing is its own work, never done by hand.
    await service.update(ORCH, todoApp({ steps: todoApp().steps.map((s) => ({ ...s, state: 'todo' as const })) }));
    expect(service.list().plans[0]!.known).toEqual(['design-old']);

    // Overnight the person writes the spec themselves; the old design is still there.
    state = report({ artifacts: [{ id: 'doc-new', kind: 'doc' }, { id: 'design-old', kind: 'design' }] });
    const listed = (await service.listForOrchestrator(ORCH)) as { plans: Array<{ next?: string; steps: Array<{ name: string; state: string; byHand?: boolean; produced?: unknown }> }> };
    expect(listed.plans[0]!.steps.map((s) => s.state)).toEqual(['done', 'todo', 'todo', 'todo']);
    expect(listed.plans[0]!.steps[0]).toMatchObject({ byHand: true, produced: { target: 'artifact', id: 'doc-new' } });
    expect(listed.plans[0]!.next).toBe('Design the screens');
    const plan = service.list().plans[0]!;
    expect(plan.current).toBe(1);
    expect(plan.changed).toEqual([0]);
    expect(pushed.at(-1)!.plans[0]!.steps[0]!.state).toBe('done');

    // Autopilot turned on by hand, checked again on Switch plan.
    state = report({
      artifacts: [{ id: 'doc-new', kind: 'doc' }],
      boards: [{ id: 'b1', title: 'Build', cards: { queue: 1, inProgress: 0, inReview: 0, done: 0, other: 0, total: 1 }, plannedFrom: [{ designId: 'd', title: 'd', version: 1 }], autopilot: { on: true }, readiness: { ready: 0, total: 0, stations: [] } }],
    });
    await service.switchPlan('plan-1');
    expect(service.list().plans[0]!.steps.map((s) => s.state)).toEqual(['done', 'todo', 'done', 'done']);
  });

  it('keeps only the newest 20 plans', async () => {
    const { service, file } = setup();
    for (let i = 0; i < 23; i++) await service.update(ORCH, todoApp({ title: `Task ${i}` }));
    const plans = service.list().plans;
    expect(plans).toHaveLength(20);
    expect(plans[0]!.title).toBe('Task 22');
    expect(plans.at(-1)!.title).toBe('Task 3');
    expect(JSON.parse(readFileSync(file, 'utf8')).plans).toHaveLength(20);
  });

  it('Switch plan and End plan: an ended plan is never active, and switching picks it up again', async () => {
    const { service, tracked } = setup();
    await service.update(ORCH, todoApp());
    await service.update(ORCH, todoApp({ title: 'Landing page' }));
    expect(service.list().activeId).toBe('plan-2');
    expect((await service.switchPlan('plan-1')).activeId).toBe('plan-1');
    const ended = await service.endPlan('plan-1');
    expect(ended.activeId).toBeNull();
    expect(ended.plans.find((p) => p.id === 'plan-1')!.ended).toBe(true);
    expect((await service.switchPlan('plan-1')).plans.find((p) => p.id === 'plan-1')!.ended).toBe(false);
    await expect(service.switchPlan('nope')).rejects.toMatchObject({ code: 'not_found' });
    // Counts only, never a title.
    expect(JSON.stringify(tracked)).not.toMatch(/Todo|Landing/);
    expect(tracked).toContainEqual({ action: 'ended', steps: '2-5', by_hand: '0' });
  });

  it('refuses any agent but the orchestrator, and an unknown plan id', async () => {
    const { service } = setup();
    expect(() => service.update({ agentId: 'agt-other' }, todoApp())).toThrow(/only for oIDE's orchestrator/);
    await expect(service.update(ORCH, todoApp({ id: 'plan-9' }))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('starts with no plans when plans.json is missing or unreadable, and keeps the plans that still read', async () => {
    const a = setup();
    expect(a.service.list()).toEqual({ activeId: null, plans: [] });
    await a.service.update(ORCH, todoApp());
    const raw = JSON.parse(readFileSync(a.file, 'utf8'));
    raw.plans.push({ id: 'broken' });
    writeFileSync(a.file, JSON.stringify(raw));
    expect(setup({ dir: a.dir }).service.list().plans.map((p) => p.id)).toEqual(['plan-1']);
    // The active plan stays active when an older entry is the one that does not read.
    expect(setup({ dir: a.dir }).service.list().activeId).toBe('plan-1');
    writeFileSync(a.file, '{ not json');
    expect(setup({ dir: a.dir }).service.list().plans).toEqual([]);
  });
});
