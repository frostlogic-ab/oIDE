import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from './bridge';
import { agentPromptOnScreen, beforeFirstPaint, connectOrchestratorToasts, connectUsage, toastOpenFor, FIRST_SETUP_WAIT_MS, USAGE_REFRESH_DEBOUNCE_MS } from './boot';
import { agents } from './mock/fixtures';
import { useAgents } from '../stores/agents';
import { connectOrchestrator, useOrchestrator } from '../stores/orchestrator';
import { useRouter } from '../stores/router';
import { useWall } from '../screens/Wall/wallState';
import { connectNotifications, useUi } from '../stores/ui';

const handlers = new Map<string, Set<(p: unknown) => void>>();
const bridge: OideBridge = {
  invoke: (() => Promise.reject(new Error('[not_implemented]'))) as unknown as OideBridge['invoke'],
  on: ((event: string, fn: (p: unknown) => void) => {
    const set = handlers.get(event) ?? new Set();
    set.add(fn);
    handlers.set(event, set);
    return () => set.delete(fn);
  }) as OideBridge['on'],
  platform: 'win32',
};
const emit = (event: string, payload: unknown = {}) => handlers.get(event)?.forEach((fn) => fn(payload));

beforeEach(() => {
  handlers.clear();
  installFallbackBridge(bridge);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 24, 12, 0, 0));
});
afterEach(() => vi.useRealTimers());

describe('setup on the very first start', () => {
  let answer: (opens: boolean) => void;
  const asked: Array<[string, unknown]> = [];
  const route = () => useRouter.getState().route;
  beforeEach(() => {
    asked.length = 0;
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    installFallbackBridge({
      ...bridge,
      invoke: ((command: string, input: unknown) => {
        asked.push([command, input]);
        return command === 'setup.claimOpen' ? new Promise((r) => (answer = r)) : Promise.resolve(null);
      }) as unknown as OideBridge['invoke'],
    });
  });

  it('is there before the first paint, on the first step, with nothing to go back to', async () => {
    const ready = beforeFirstPaint();
    answer(true);
    await ready;
    expect(route()).toEqual({ screen: 'setup', params: { step: 'how' } });
    expect(useRouter.getState().back).toEqual([]);
    expect(asked).toEqual([['setup.claimOpen', { taken: false }]]);
  });

  it('stays on Agents when this window does not get it', async () => {
    const ready = beforeFirstPaint();
    answer(false);
    await ready;
    expect(route().screen).toBe('wall');
  });

  it('is left as soon as another screen opens, also before setup was drawn', async () => {
    const ready = beforeFirstPaint();
    answer(true);
    await ready;
    useRouter.getState().navigate('files', {});
    useRouter.getState().navigate('wall');
    expect(asked.slice(1)).toEqual([['setup.update', { left: true }]]);
  });

  it('a main that answers late holds nothing up, and does not take the person from where they went', async () => {
    const ready = beforeFirstPaint();
    await vi.advanceTimersByTimeAsync(FIRST_SETUP_WAIT_MS);
    await ready;
    useRouter.getState().navigate('settings', {});
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(route().screen).toBe('settings');
    expect(asked.slice(1)).toEqual([['setup.update', { left: true }]]);
  });
});

describe("the orchestrator's permission prompt (ADR 0059)", () => {
  const orch: AgentSummary = { ...structuredClone(agents[0]!), id: 'o1', title: 'Orchestrator', kind: 'orchestrator', status: 'needs-permission' };
  const work: AgentSummary = { ...structuredClone(agents[0]!), id: 'a1', kind: undefined };
  const prompt = (agentId: string, requestId: string) => emit('notify', { level: 'warning', message: `${agentId} needs permission: Run npm test`, agentId, kind: 'needs-permission', requestId });
  const toasts = () => useUi.getState().toasts;
  let offs: Array<() => void> = [];

  beforeEach(() => {
    for (const t of toasts()) useUi.getState().dismissToast(t.id);
    useAgents.setState({ byId: { o1: orch, a1: work }, order: ['a1', 'o1'], loaded: true });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    useWall.setState({ view: 'active' });
    useOrchestrator.setState({ panel: 'closed' });
    // As startStores() wires them.
    offs = [connectNotifications(agentPromptOnScreen, () => false, toastOpenFor), connectOrchestratorToasts(), connectOrchestrator()];
  });
  afterEach(() => offs.forEach((off) => off()));

  it('a new request of an agent is announced on the line and in Archived, and not over its own tile', () => {
    for (const [view, announced] of [['line', ['a1']], ['archived', ['a1']], ['active', []]] as const) {
      useWall.setState({ view });
      prompt('a1', `r-${view}`);
      expect(toasts().map((t) => t.agentId), view).toEqual(announced);
      for (const t of toasts()) useUi.getState().dismissToast(t.id);
    }
  });

  it('panel closed, on the Wall: the toast shows with Open, which opens the panel and drops the toast', () => {
    prompt('o1', 'r1');
    // A Wall agent's prompt is on its tile already.
    prompt('a1', 'r2');
    expect(toasts().map((t) => [t.agentId, t.action?.label])).toEqual([['o1', 'Open']]);
    toasts()[0]!.action!.run();
    expect(useOrchestrator.getState().panel).toBe('open');
    expect(toasts()).toEqual([]);
  });

  it('panel open or pinned: no toast, on any screen', () => {
    for (const panel of ['open', 'pinned'] as const) {
      useOrchestrator.setState({ panel });
      for (const screen of ['wall', 'settings'] as const) {
        useRouter.setState({ route: { screen, params: {} }, back: [], forward: [] });
        prompt('o1', `r-${panel}-${screen}`);
        expect(toasts(), `${panel} ${screen}`).toEqual([]);
      }
    }
  });

  it("a click on its desktop notification (main's open-panel) opens the panel; a pinned one stays pinned", () => {
    emit('orchestrator.event', { kind: 'open-panel' });
    expect(useOrchestrator.getState().panel).toBe('open');
    useOrchestrator.setState({ panel: 'pinned' });
    emit('orchestrator.event', { kind: 'open-panel' });
    expect(useOrchestrator.getState().panel).toBe('pinned');
  });
});

describe('connectUsage (status bar usage, M3)', () => {
  it('refreshes once per burst of agent and project events, never on a fixed 15 s poll', () => {
    const refresh = vi.fn(async () => undefined);
    const off = connectUsage(refresh);
    vi.advanceTimersByTime(60_000);
    expect(refresh).not.toHaveBeenCalled();

    emit('agents.summary');
    emit('agents.summary');
    emit('projects.changed', []);
    vi.advanceTimersByTime(USAGE_REFRESH_DEBOUNCE_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    emit('agents.removed', { agentId: 'a1' });
    vi.advanceTimersByTime(USAGE_REFRESH_DEBOUNCE_MS);
    expect(refresh).toHaveBeenCalledTimes(2);

    off();
    emit('agents.summary');
    vi.advanceTimersByTime(USAGE_REFRESH_DEBOUNCE_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('refreshes just after local midnight, when "tokens today" rolls over without an event', () => {
    const refresh = vi.fn(async () => undefined);
    const off = connectUsage(refresh);
    vi.advanceTimersByTime(12 * 60 * 60 * 1000 + 4_000);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    off();
  });
});
