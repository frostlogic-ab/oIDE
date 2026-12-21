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
    const plan: OrchestratorPlan = { ...applyPlanUpdate(undefined, input([['Spec', 'doing', 'doc'], ['Design', 'todo', 'design'], ['Checks', 'todo', 'verification-gate'], ['Build', 'todo', 'single-agent']]), { id: 'p', now: 1 }), known: ['d-old'] };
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
