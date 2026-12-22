import { describe, expect, it } from 'vitest';
import { applyPlanUpdate, markDoneByHand, newestPlans, planProgressLine, PlanUpdateInput, type OrchestratorPlan } from './orchestrator-plans.js';
import { orchestratorContract } from './orchestrator.js';
import type { ProjectStatusReport } from './orchestrator-guide.js';
import { uiOpenRequestOf } from './ui-open.js';

const input = (steps: Array<[string, 'todo' | 'doing' | 'done' | 'skipped', string?]>, current = 0, id?: string): PlanUpdateInput =>
  PlanUpdateInput.parse({ ...(id ? { id } : {}), title: 'Todo app', projectId: 'p1', steps: steps.map(([name, state, feature]) => ({ name, state, ...(feature ? { feature } : {}) })), current });

function status(items: Array<{ id: string; kind: string }>, extra: Partial<ProjectStatusReport> = {}): ProjectStatusReport {
  return {
    project: { id: 'p1', name: 'todo', trusted: true },
    git: { repo: true, remote: true, gh: true },
    checks: null,
    artifacts: { total: items.length, byKind: {}, byFolder: [], items: items.map((a) => ({ ...a, title: a.id })) },
    boards: [],
    autopilot: { paused: false, boardsOn: 0 },
    agents: { live: [], needsYou: [] },
    ...extra,
  };
}

describe('orchestrator plans', () => {
  it('checks plan_update input: known states, current inside steps, at most 20 steps', () => {
    expect(PlanUpdateInput.safeParse({ title: 't', steps: [{ name: 'a', state: 'started' }], current: 0 }).success).toBe(false);
    expect(PlanUpdateInput.safeParse({ title: 't', steps: [{ name: 'a', state: 'todo' }], current: 1 }).success).toBe(false);
    expect(PlanUpdateInput.safeParse({ title: 't', steps: Array.from({ length: 21 }, (_, i) => ({ name: `s${i}`, state: 'todo' })), current: 0 }).success).toBe(false);
    expect(PlanUpdateInput.safeParse({ title: 't', steps: [{ name: 'a', state: 'todo', feature: 'Design!' }], current: 0 }).success).toBe(false);
    expect(PlanUpdateInput.safeParse({ title: 't', steps: [{ name: 'a', state: 'done', produced: { target: 'artifact', id: 'd1' } }], current: 0 }).success).toBe(true);
  });

  it('a re-plan keeps done steps, in place when named again and in front when left out, and lists what changed', () => {
    const first = applyPlanUpdate(undefined, input([['Spec', 'done'], ['Design', 'doing'], ['Board', 'todo']], 1), { id: 'p', now: 1 });
    expect(first.changed).toEqual([]);
    const next = applyPlanUpdate(first, input([['Whiteboard', 'todo'], ['design', 'todo'], ['Board', 'todo']], 0, 'p'), { id: 'x', now: 2 });
    expect(next.id).toBe('p');
    expect(next.steps.map((s) => [s.name, s.state])).toEqual([
      ['Spec', 'done'],
      ['Whiteboard', 'todo'],
      ['design', 'todo'],
      ['Board', 'todo'],
    ]);
    expect(next.current).toBe(1);
    expect(next.changed).toEqual([1, 2]);
    expect(next.revision).toBe(1);
  });

  it('marks open steps done by hand from project_status, only for what is new, and moves the current step on', () => {
    const plan: OrchestratorPlan = { ...applyPlanUpdate(undefined, input([['Spec', 'todo', 'doc'], ['Design', 'todo', 'design'], ['Checks', 'todo', 'verification-gate'], ['Build', 'todo', 'single-agent']]), { id: 'p', now: 1 }), known: ['d-old'] };
    expect(markDoneByHand(plan, status([{ id: 'd-old', kind: 'design' }]), 2).marked).toBe(0);
    const r = markDoneByHand(plan, status([{ id: 'doc-1', kind: 'doc' }, { id: 'd-old', kind: 'design' }], { checks: { declared: 2, accepted: true } }), 2);
    expect(r.marked).toBe(2);
    expect(r.plan.steps.map((s) => s.state)).toEqual(['done', 'todo', 'done', 'todo']);
    expect(r.plan.steps[0]).toMatchObject({ byHand: true, produced: { target: 'artifact', id: 'doc-1' } });
    expect(r.plan.steps[2]!.produced).toEqual({ target: 'settings', anchor: 'checks', projectId: 'p1' });
    expect(r.plan.current).toBe(1);
    expect(r.plan.changed).toEqual([0, 2]);
    // Another project's state, or an ended plan, changes nothing.
    expect(markDoneByHand(plan, { ...status([{ id: 'doc-1', kind: 'doc' }]), project: { id: 'p2', name: 'x', trusted: true } }, 2).marked).toBe(0);
    expect(markDoneByHand({ ...plan, ended: true }, status([{ id: 'doc-1', kind: 'doc' }]), 2).marked).toBe(0);
  });

  it('marks an Autopilot step done only when a board has it on, not when it could not be read (null)', () => {
    const plan = applyPlanUpdate(undefined, input([['Switch Autopilot on', 'todo', 'autopilot']]), { id: 'p', now: 1 });
    const board = (on: boolean | null): ProjectStatusReport['boards'][number] => ({ id: 'b1', title: 'Backlog', cards: { queue: 0, inProgress: 0, inReview: 0, done: 0, other: 0, total: 0 }, plannedFrom: [], autopilot: { on }, readiness: { ready: 0, total: 0, stations: [] } });
    expect(markDoneByHand(plan, status([], { boards: [board(null)], autopilot: { paused: null, boardsOn: null } }), 2).marked).toBe(0);
    expect(markDoneByHand(plan, status([], { boards: [board(false)] }), 2).marked).toBe(0);
    expect(markDoneByHand(plan, status([], { boards: [board(true)], autopilot: { paused: false, boardsOn: 1 } }), 2).marked).toBe(1);
  });

  it("never credits what the plan made itself, gives one new artifact to one step, and leaves a step under way alone", () => {
    const step = (name: string, state: 'todo' | 'doing' | 'done', feature: string, produced?: string) => ({ name, state, feature, ...(produced ? { produced: { target: 'artifact' as const, id: produced } } : {}) });
    const plan = (steps: ReturnType<typeof step>[], artifacts?: string[]) =>
      applyPlanUpdate(undefined, PlanUpdateInput.parse({ title: 'Todo app', projectId: 'p1', steps, current: 0, ...(artifacts ? { artifacts } : {}) }), { id: 'p', now: 1 });

    // Case 1: the research step's own doc is not the spec written by hand.
    const research = plan([step('Research competitors', 'done', 'research', 'doc-1'), step('Write the spec', 'todo', 'doc')]);
    expect(markDoneByHand(research, status([{ id: 'doc-1', kind: 'doc' }]), 2).marked).toBe(0);
    // A spec the person did write is still seen.
    const spec = markDoneByHand(research, status([{ id: 'doc-1', kind: 'doc' }, { id: 'doc-2', kind: 'doc' }]), 2);
    expect(spec.plan.steps[1]).toMatchObject({ state: 'done', byHand: true, produced: { target: 'artifact', id: 'doc-2' } });

    // Case 2: the landing page design does not make the dashboard design done.
    const designs = plan([step('Design the landing page', 'done', 'design', 'd1'), step('Design the dashboard', 'todo', 'design'), step('Design settings', 'todo', 'design')]);
    expect(markDoneByHand(designs, status([{ id: 'd1', kind: 'design' }]), 2).marked).toBe(0);
    // One new design is given to one step only; a second goes to the next.
    const one = markDoneByHand(designs, status([{ id: 'd1', kind: 'design' }, { id: 'd2', kind: 'design' }]), 2);
    expect(one.plan.steps.map((s) => s.state)).toEqual(['done', 'done', 'todo']);
    expect(one.plan.known).toContain('d2');
    const two = markDoneByHand(designs, status([{ id: 'd3', kind: 'design' }, { id: 'd2', kind: 'design' }]), 2);
    expect(two.plan.steps.slice(1).map((s) => (s.produced as { id: string }).id)).toEqual(['d3', 'd2']);

    // A step under way is the orchestrator's: its design may still be being written.
    const doing = plan([step('Design the screens', 'doing', 'design')]);
    expect(markDoneByHand(doing, status([{ id: 'd9', kind: 'design' }]), 2).marked).toBe(0);

    // Artifacts the orchestrator records through plan_update are known, also after a re-plan drops them.
    const recorded = plan([step('Write the spec', 'todo', 'doc')], ['doc-7']);
    expect(markDoneByHand(recorded, status([{ id: 'doc-7', kind: 'doc' }]), 2).marked).toBe(0);
    const replanned = applyPlanUpdate(recorded, PlanUpdateInput.parse({ id: 'p', title: 'Todo app', steps: [step('Write the spec', 'todo', 'doc')], current: 0, artifacts: [] }), { id: 'x', now: 3 });
    expect(replanned.known).toContain('doc-7');
    expect(markDoneByHand(replanned, status([{ id: 'doc-7', kind: 'doc' }]), 4).marked).toBe(0);
  });

  it('keeps the newest plans, names the active step, and opens what a step produced as ui_open does', () => {
    const plans = [1, 3, 2].map((t) => ({ ...applyPlanUpdate(undefined, input([['a', 'todo']]), { id: `p${t}`, now: t }) }));
    expect(newestPlans(plans, 2).map((p) => p.id)).toEqual(['p3', 'p2']);
    const plan = applyPlanUpdate(undefined, input([['Spec', 'done'], ['Plan the board', 'todo']], 1), { id: 'p', now: 1 });
    expect(planProgressLine(plan)).toBe('Todo app, step 2 of 2: Plan the board');
    expect(planProgressLine({ ...plan, steps: plan.steps.map((s) => ({ ...s, state: 'done' as const })) })).toBe('Todo app, every step done');
    expect(uiOpenRequestOf({ target: 'card', id: 'c1', boardId: 'b1' })).toEqual({ to: 'artifact', artifactId: 'b1', cardId: 'c1' });
    expect(uiOpenRequestOf({ target: 'agent', id: 'a1' })).toEqual({ to: 'agent', agentId: 'a1' });
  });

  it('the contract tells the orchestrator to keep its plan and to offer to continue', () => {
    const c = orchestratorContract({ presentation: 'drive', confirmSeconds: 5 });
    expect(c).toContain('plan_update');
    expect(c).toContain('plans_list');
  });
});
