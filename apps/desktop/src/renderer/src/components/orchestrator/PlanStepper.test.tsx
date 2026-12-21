// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLAN_LIMITS, type OideBridge, type OrchestratorPlan, type OrchestratorPlans } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useOrchestrator } from '../../stores/orchestrator';
import { useRouter } from '../../stores/router';
import { PlanStepper } from './PlanStepper';

const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command === 'orchestrator.switchPlan') {
    // As main: the plan switched to is picked up again.
    const id = (input as { id: string }).id;
    return { activeId: id, plans: useOrchestrator.getState().plans!.plans.map((p) => (p.id === id ? { ...p, ended: false } : p)) };
  }
  if (command === 'orchestrator.endPlan') return { activeId: null, plans: useOrchestrator.getState().plans!.plans };
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

function todoApp(over: Partial<OrchestratorPlan> = {}): OrchestratorPlan {
  return {
    id: 'plan-1',
    title: 'Todo app',
    projectId: 'p1',
    artifacts: [],
    steps: [
      { name: 'Write the spec', feature: 'doc', state: 'done', produced: { target: 'artifact', id: 'doc-1' } },
      { name: 'Sketch the flow', feature: 'whiteboard', state: 'skipped', note: 'Not needed' },
      { name: 'Design the screens', feature: 'design', state: 'doing' },
      { name: 'Plan the board', feature: 'plan-the-build', state: 'todo' },
    ],
    current: 2,
    createdAt: 1,
    updatedAt: 2,
    ended: false,
    revision: 0,
    changed: [],
    ...over,
  };
}

function seed(plans: OrchestratorPlans | null) {
  act(() => useOrchestrator.setState({ plans }));
}

const steps = () => within(screen.getByRole('list', { name: 'Plan steps' })).getAllByRole('listitem');

beforeEach(() => {
  invoke.mockClear();
  useOrchestrator.setState({ plans: null });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PlanStepper', () => {
  it('shows nothing without an active plan', () => {
    const { container } = render(<PlanStepper />);
    expect(container.firstChild).toBeNull();
    seed({ activeId: null, plans: [todoApp()] });
    expect(container.firstChild).toBeNull();
  });

  it("shows each step with its state and highlights the current one", () => {
    seed({ activeId: 'plan-1', plans: [todoApp()] });
    render(<PlanStepper />);
    expect(screen.getByRole('region', { name: 'Plan: Todo app' })).toBeTruthy();
    expect(screen.getByText('2 of 4 done')).toBeTruthy();
    const items = steps();
    expect(items.map((li) => li.dataset.state)).toEqual(['done', 'skipped', 'doing', 'todo']);
    expect(items.map((li) => li.getAttribute('aria-current'))).toEqual([null, null, 'step', null]);
    expect(items[2]!.textContent).toContain('under way, current step');
    expect(items[1]!.textContent).toContain('skipped');
  });

  it('briefly highlights the steps a re-plan changed, and nothing it finds when it opens (after a restart)', () => {
    vi.useFakeTimers();
    // Opened on a plan that changed before: nothing highlighted.
    seed({ activeId: 'plan-1', plans: [todoApp({ revision: 3, changed: [0] })] });
    render(<PlanStepper />);
    expect(steps().filter((li) => li.dataset.changed)).toHaveLength(0);

    // A re-plan arrives while the panel is open.
    const replanned = todoApp({ revision: 4, changed: [3, 4], steps: [...todoApp().steps, { name: 'Turn on Autopilot', feature: 'autopilot', state: 'todo' }] });
    seed({ activeId: 'plan-1', plans: [replanned] });
    expect(steps().map((li) => !!li.dataset.changed)).toEqual([false, false, false, true, true]);
    act(() => void vi.advanceTimersByTime(PLAN_LIMITS.highlightMs));
    expect(steps().filter((li) => li.dataset.changed)).toHaveLength(0);
  });

  it('a click opens what a step produced; a step that produced nothing is not a button', () => {
    seed({ activeId: 'plan-1', plans: [todoApp({ steps: [...todoApp().steps.slice(0, 3), { name: 'Plan the board', state: 'done', produced: { target: 'card', id: 'c1', boardId: 'board-1' } }] })] });
    render(<PlanStepper />);
    fireEvent.click(within(steps()[0]!).getByRole('button'));
    expect(useRouter.getState().route).toMatchObject({ screen: 'artifacts', params: { artifactId: 'doc-1', open: true } });
    fireEvent.click(within(steps()[3]!).getByRole('button'));
    expect(useRouter.getState().route).toMatchObject({ screen: 'artifacts', params: { artifactId: 'board-1', cardId: 'c1' } });
    expect(within(steps()[2]!).queryByRole('button')).toBeNull();
  });

  it('the ⋯ menu switches to another kept plan and ends the active one', async () => {
    seed({ activeId: 'plan-1', plans: [todoApp(), todoApp({ id: 'plan-2', title: 'Landing page', ended: true })] });
    render(<PlanStepper />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan actions' }));
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: /Switch to Landing page \(ended\)/ })));
    expect(invoke).toHaveBeenCalledWith('orchestrator.switchPlan', { id: 'plan-2' });
    expect(useOrchestrator.getState().plans!.activeId).toBe('plan-2');

    fireEvent.click(screen.getByRole('button', { name: 'Plan actions' }));
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: /End plan/ })));
    expect(invoke).toHaveBeenCalledWith('orchestrator.endPlan', { id: 'plan-2' });
    expect(screen.queryByRole('list', { name: 'Plan steps' })).toBeNull();
  });

  it('Switch plan is offered but disabled when no other plan is kept', () => {
    seed({ activeId: 'plan-1', plans: [todoApp()] });
    render(<PlanStepper />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan actions' }));
    expect((screen.getByRole('menuitem', { name: /Switch plan/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
