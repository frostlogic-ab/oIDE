// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentSummary, AutopilotRuns, LINE_NODES, Settings, type LineNode, type OideBridge } from '@oide/protocol';
import { PHONE_QUERY } from '@oide/ui';
import { installFallbackBridge } from '../../lib/bridge';
import { agents as fxAgents, settings as fxSettings } from '../../lib/mock/fixtures';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import AutopilotScreen from './index';

const M = 60_000;
/** Dec 20, 11:50 local time. */
const T0 = new Date(2026, 11, 20, 11, 50).getTime();
const at = (min: number) => T0 + min * M;
const step = (node: LineNode, min: number, ms?: number, kind: 'flow' | 'send_back' | 'hand_over' | 'close' = 'flow') => ({ node, kind, at: at(min), ...(ms !== undefined ? { ms: ms * M } : {}) });

/** Newest first: a card the checks sent back twice (merged), a scheduled run the checks and the review sent back (archived), a hand-started one closed from Needs you. */
const RUNS = AutopilotRuns.parse({
  from: 0,
  to: 1,
  nodes: {
    approved: { runs: 1 },
    dispatch: { runs: 1, medianMs: 2 * M },
    build: { runs: 3, medianMs: 10 * M },
    checks: { runs: 3, medianMs: 5 * M },
    review: { runs: 1, medianMs: 15 * M, p90Ms: 15 * M },
    needs_you: { runs: 1, medianMs: 30 * M },
    verified: { runs: 1 },
    landing: { runs: 1, medianMs: 6 * M },
    shipped: { runs: 1 },
    closed: { runs: 1 },
  },
  edges: [
    { id: 'checks-build', n: 3 },
    { id: 'review-build', n: 1 },
    { id: 'checks-review', n: 1 },
    { id: 'checks-needs_you', n: 1 },
  ],
  outcomes: { merged: 1, discarded: 1, archived: 1, open: 0 },
  runs: [
    {
      agentId: 'r1',
      projectId: 'oide',
      boardId: 'b1',
      cardId: 'c1',
      title: 'Agent for login',
      cardTitle: 'Fix login',
      provider: 'claude',
      startedBy: 'autopilot',
      approvedAt: at(0),
      startedAt: at(2),
      endedAt: at(60),
      outcome: 'merged',
      gate: 'verified',
      rounds: 2,
      sentBack: { checks: 2, review: 0, conflicts: 0, unknown: 0 },
      leadMs: 60 * M,
      msByNode: { dispatch: 2 * M, build: 34 * M, checks: 18 * M, landing: 6 * M },
      steps: [
        step('approved', 0),
        step('dispatch', 0, 2),
        step('build', 2, 12),
        step('checks', 14, 6),
        step('build', 20, 10, 'send_back'),
        step('checks', 30, 6),
        step('build', 36, 12, 'send_back'),
        step('checks', 48, 6),
        step('verified', 54),
        step('landing', 54, 6),
        step('shipped', 60),
      ],
    },
    {
      agentId: 'r2',
      projectId: 'oide',
      boardId: 'gone',
      cardId: 'c2',
      title: 'Tokens per card',
      provider: 'claude',
      startedBy: 'schedule',
      startedAt: at(-120),
      endedAt: at(-20),
      outcome: 'archived',
      rounds: 2,
      sentBack: { checks: 1, review: 1, conflicts: 0, unknown: 0 },
      leadMs: 100 * M,
      msByNode: { build: 50 * M, checks: 20 * M, review: 15 * M },
      steps: [step('build', -120, 20), step('checks', -100, 10), step('build', -90, 10, 'send_back'), step('checks', -80, 5), step('review', -75, 15), step('build', -60, 40, 'send_back')],
    },
    {
      agentId: 'r3',
      projectId: 'oide',
      title: 'Invoice rounding',
      provider: 'claude',
      startedBy: 'hand',
      startedAt: at(-300),
      endedAt: at(-200),
      outcome: 'discarded',
      gate: 'needs_person',
      rounds: 0,
      sentBack: { checks: 0, review: 0, conflicts: 0, unknown: 0 },
      leadMs: 100 * M,
      msByNode: { build: 60 * M, checks: 10 * M, needs_you: 30 * M },
      steps: [step('build', -300, 60), step('checks', -240, 10), step('needs_you', -230, 30, 'hand_over'), step('closed', -200, undefined, 'close')],
    },
  ],
  more: true,
});

let invoke: ReturnType<typeof vi.fn>;
const tracked = () => invoke.mock.calls.filter((c) => c[0] === 'telemetry.track').map((c) => c[1]);

/** A phone's window: `usePhone` and `isPhone` say yes. */
const onPhone = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === PHONE_QUERY, addEventListener: () => {}, removeEventListener: () => {} }));

const graph = () => screen.getByTestId('line-graph');
const nodeButton = (title: string) => within(graph()).getByRole('button', { name: new RegExp(`^${title},`) });
const inspector = () => screen.getByRole('complementary', { name: 'Inspector' });
const listbox = () => within(inspector()).getByRole('listbox', { name: 'Runs' });
const options = () => within(listbox()).getAllByRole('option');
const option = (title: string) => within(listbox()).getByRole('option', { name: new RegExp(title) });
const traced = () =>
  within(graph())
    .getAllByRole('button')
    .filter((b) => b.getAttribute('data-traced') === 'true')
    .map((b) => b.getAttribute('data-node'));

let rect: typeof HTMLElement.prototype.getBoundingClientRect;
beforeEach(() => {
  // Stages measured top to bottom in flow order, so the edges route and their counts are drawn.
  rect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const node = this.getAttribute('data-node') as LineNode | null;
    const i = node ? LINE_NODES.indexOf(node) : -1;
    const box = i < 0 ? { left: 0, top: 0, width: 800, height: 1200 } : { left: 100, top: 20 + i * 100, width: 240, height: 60 };
    return { ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => ({}) } as DOMRect;
  };
  invoke = vi.fn(async (command: string) => {
    if (command === 'autopilot.runs') return RUNS;
    if (command === 'artifacts.list') return [{ id: 'b1' }];
    return null;
  });
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  const s = structuredClone(fxSettings);
  s.agents.verification.reviewer = true;
  s.privacy = { ...s.privacy, usageAnalytics: true };
  useSettings.setState({ settings: Settings.parse(s) });
  useScope.setState({ scope: 'all' });
  useRouter.setState({ route: { screen: 'autopilot', params: { tab: 'runs', by: 'any' } }, back: [{ screen: 'wall', params: {} }], forward: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  HTMLElement.prototype.getBoundingClientRect = rect;
  delete (window as { oide?: unknown }).oide;
  useAgents.setState({ byId: {}, order: [] });
});

async function selectRun(title: string) {
  fireEvent.click(await waitFor(() => option(title)));
}

describe('Autopilot screen › Runs', () => {
  it('lists the runs newest first with title, outcome, lead time, send-backs, start and who started them', async () => {
    render(<AutopilotScreen />);
    await waitFor(() => expect(options()).toHaveLength(3));
    expect(invoke).toHaveBeenCalledWith('autopilot.runs', { range: '7d', startedBy: 'any' });
    const [one, two, three] = options().map((o) => o.textContent ?? '');
    // The card's title, else the agent's.
    expect(one).toContain('Fix login');
    expect(one).toContain('Merged');
    expect(one).toContain('1 h · 2 send-backs: checks 2');
    expect(options()[0]!.getAttribute('aria-label')).toMatch(/^Fix login, Merged, lead time 1 h, 2 send-backs: checks 2, started Dec 20(, 2026)?, 11:50/);
    expect(one).toMatch(/Dec 20(, 2026)?, 11:50/);
    expect(one).toContain('By Autopilot');
    expect(two).toContain('Tokens per card');
    expect(two).toContain('Archived');
    expect(two).toContain('2 send-backs: checks 1, review 1');
    expect(two).toMatch(/Dec 20(, 2026)?, 09:50 · By schedule/);
    expect(three).toContain('Invoice rounding');
    expect(three).toContain('Discarded');
    expect(three).toContain('No send-backs');
    expect(three).toContain('By hand');
    expect(within(inspector()).getByRole('note').textContent).toBe('Only the newest 200 runs are listed.');
  });

  it('filters by title with the search field', async () => {
    render(<AutopilotScreen />);
    await waitFor(() => expect(options()).toHaveLength(3));
    fireEvent.change(within(inspector()).getByRole('searchbox', { name: 'Search runs' }), { target: { value: 'INVOICE' } });
    expect(options().map((o) => o.getAttribute('data-run'))).toEqual(['r3']);
    fireEvent.change(within(inspector()).getByRole('searchbox', { name: 'Search runs' }), { target: { value: 'nothing like it' } });
    expect(within(inspector()).getByText('No run matches.')).toBeTruthy();
  });

  it('Review’s runs count in Overview opens the list filtered to the runs through Review; the chip removes it', async () => {
    useRouter.setState({ route: { screen: 'autopilot', params: { node: 'review' } } });
    render(<AutopilotScreen />);
    const past = await screen.findByRole('region', { name: 'Past runs' });
    fireEvent.click(within(past).getByRole('button', { name: '1 run: list the runs through Review' }));
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { node: 'review', tab: 'runs', through: 'review' } });
    expect(options().map((o) => o.getAttribute('data-run'))).toEqual(['r2']);
    const filters = within(inspector()).getByRole('list', { name: 'Filters' });
    expect(filters.textContent).toContain('Through: Review');
    fireEvent.click(within(filters).getByRole('button', { name: 'Remove the filter Through: Review' }));
    expect(useRouter.getState().route.params).toEqual({ node: 'review', tab: 'runs' });
    expect(options()).toHaveLength(3);
  });

  it('a loop’s count filters to the runs that took it', async () => {
    useRouter.setState({ route: { screen: 'autopilot', params: { node: 'review' } } });
    render(<AutopilotScreen />);
    const past = await screen.findByRole('region', { name: 'Past runs' });
    fireEvent.click(within(past).getByRole('button', { name: 'Sent back · 1: list these runs' }));
    expect(useRouter.getState().route.params).toEqual({ node: 'review', tab: 'runs', took: 'review-build' });
    expect(options().map((o) => o.getAttribute('data-run'))).toEqual(['r2']);
    expect(within(inspector()).getByRole('list', { name: 'Filters' }).textContent).toContain('Sent back by the review');
  });

  it('selecting a run the checks sent back twice traces it: Checks → Build ×2, the rest dimmed, its steps in order; Esc clears it', async () => {
    render(<AutopilotScreen />);
    await selectRun('Fix login');
    expect(useRouter.getState().route.params).toEqual({ tab: 'runs', by: 'any', runId: 'r1' });
    expect(tracked()).toContainEqual({ type: 'event', name: 'autopilot_run_opened', props: { outcome: 'merged', rounds: '2-5' } });
    expect(option('Fix login').getAttribute('aria-selected')).toBe('true');

    // The stages it went through, and not Review or Needs you.
    expect(traced()).toEqual(['approved', 'dispatch', 'build', 'checks', 'verified', 'landing', 'shipped']);
    expect(nodeButton('Review').getAttribute('data-traced')).toBe('false');
    const loop = graph().querySelector('path[data-edge="checks-build"]')!;
    expect(loop.getAttribute('data-traced')).toBe('true');
    expect(loop.getAttribute('stroke')).toBe('var(--color-accent)');
    expect(graph().querySelector('[data-edge-label="checks-build"]')?.textContent).toBe('×2');
    expect(graph().querySelector('path[data-edge="review-build"]')?.getAttribute('data-traced')).toBe('false');
    expect(within(screen.getByRole('list', { name: 'Edges' })).getByText(/^Checks sends work back to Build/).textContent).toContain('taken 2 times by this run');

    const timeline = within(inspector()).getByRole('list', { name: 'Timeline' });
    expect(within(timeline).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Approved · 11:50',
      'Dispatch · 11:50 · 2m',
      'Build · 11:52 · 12m',
      'Checks · 12:04 · 6m',
      'Build · 12:10 · 10m · sent back',
      'Checks · 12:20 · 6m',
      'Build · 12:26 · 12m · sent back',
      'Checks · 12:38 · 6m',
      'Verified · 12:44',
      'Landing · 12:44 · 6m',
      'Shipped · 12:50',
      'Gate: verified',
      'Merged · 12:50',
    ]);

    fireEvent.keyDown(listbox(), { key: 'Escape' });
    expect(useRouter.getState().route.params).toEqual({ tab: 'runs', by: 'any' });
    expect(traced()).toEqual([]);
    expect(graph().querySelector('[data-traced]')).toBeNull();
    expect(within(inspector()).queryByRole('list', { name: 'Timeline' })).toBeNull();
  });

  it('an opened run’s Dispatch step lists its reasons and times, largest first', async () => {
    const answer = structuredClone(RUNS);
    const r = answer.runs[0]!;
    r.msByNode.dispatch = 200 * M;
    r.dispatch = { paused: 60 * M, blocked: 120 * M, no_slot: 10_000 };
    r.steps[1]!.ms = 200 * M;
    invoke.mockImplementation(async (command: string) => (command === 'autopilot.runs' ? answer : null));
    render(<AutopilotScreen />);
    await selectRun('Fix login');
    const timeline = within(inspector()).getByRole('list', { name: 'Timeline' });
    const step = timeline.querySelector<HTMLElement>('[data-step="dispatch"]')!;
    expect(step.textContent).toContain('Dispatch · 11:50 · 3.3 h');
    const waits = within(step).getByRole('list', { name: 'Why it waited' });
    expect(within(waits).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Blocked by another card · 2 h', 'Autopilot paused · 1 h', 'Waiting for a slot · <1m', 'Not recorded · 20m']);
    expect(within(timeline).getAllByRole('list', { name: 'Why it waited' })).toHaveLength(1);
  });

  it('moves through the list with the arrow keys; Enter selects', async () => {
    render(<AutopilotScreen />);
    await waitFor(() => expect(options()).toHaveLength(3));
    const list = listbox();
    list.focus();
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(list.getAttribute('aria-activedescendant')).toBe(option('Invoice rounding').id);
    fireEvent.keyDown(list, { key: 'ArrowUp' });
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(useRouter.getState().route.params).toMatchObject({ runId: 'r2' });
    expect(traced()).toEqual(['build', 'checks', 'review']);
  });

  it('Back after selecting a run shows the line without it; Forward selects it again', async () => {
    render(<AutopilotScreen />);
    await selectRun('Fix login');
    expect(traced()).toContain('checks');
    act(() => useRouter.getState().goBack());
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { tab: 'runs', by: 'any' } });
    expect(graph().querySelector('[data-traced]')).toBeNull();
    expect(options().every((o) => o.getAttribute('aria-selected') === 'false')).toBe(true);
    act(() => useRouter.getState().goForward());
    expect(useRouter.getState().route.params).toMatchObject({ runId: 'r1' });
    expect(traced()).toContain('checks');
    expect(option('Fix login').getAttribute('aria-selected')).toBe('true');
  });

  it('Open agent on an archived run opens it in Focus; Open card is off when its board was deleted', async () => {
    render(<AutopilotScreen />);
    await selectRun('Tokens per card');
    const run = within(inspector()).getByRole('region', { name: 'Run' });
    const openCard = within(run).getByRole('button', { name: 'Open card' }) as HTMLButtonElement;
    await waitFor(() => expect(openCard.disabled).toBe(true));
    expect(run.textContent).toContain('The card’s board was deleted');
    // Not live: no Review changes.
    expect(within(run).queryByRole('button', { name: 'Review changes' })).toBeNull();
    fireEvent.click(within(run).getByRole('button', { name: 'Open agent' }));
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'r2' } });
  });

  it('Open card opens the board on its card; Review changes shows while the agent is live with a worktree', async () => {
    const live = AgentSummary.parse({ ...fxAgents[0], id: 'r1', title: 'Agent for login', status: 'ready-for-review', worktreePath: '/w/r1', subagents: [], archived: undefined });
    useAgents.setState({ byId: { r1: live }, order: ['r1'] });
    render(<AutopilotScreen />);
    await selectRun('Fix login');
    const run = within(inspector()).getByRole('region', { name: 'Run' });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.list', { kind: 'board' }));
    expect((within(run).getByRole('button', { name: 'Open card' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(run).getByRole('button', { name: 'Review changes' }));
    expect(useRouter.getState().route).toEqual({ screen: 'review', params: { agentId: 'r1' } });
    act(() => useRouter.getState().goBack());
    fireEvent.click(within(within(inspector()).getByRole('region', { name: 'Run' })).getByRole('button', { name: 'Open card' }));
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b1', open: true, cardId: 'c1' } });
  });
});

describe('Autopilot screen › Runs on a phone', () => {
  // A sheet's entry in the browser's history goes a moment after it (lib/backStep.ts).
  afterEach(async () => {
    cleanup();
    await new Promise((r) => setTimeout(r, 0));
    await waitFor(() => expect(window.history.state?.oideBackSteps ?? 0).toBe(0));
  });

  const sheet = () => screen.getByRole('dialog', { name: 'Runs' });
  const line = () => screen.getByTestId('line-column');

  it('opens without a stage, and shows the chosen run on the line until all runs are asked for again', async () => {
    onPhone();
    useRouter.setState({ route: { screen: 'autopilot', params: { by: 'any' } } });
    render(<AutopilotScreen />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Runs and changes' }));
    fireEvent.click(await within(sheet()).findByRole('option', { name: /^Fix login/ }));
    expect(within(sheet()).getByRole('list', { name: 'Timeline' }).textContent).toContain('sent back');
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Show on the line' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const back = line().querySelector('[data-edge="checks-build"]')!;
    expect(back.textContent).toBe('Sends back to Build, 2 times by this run');
    expect(line().querySelector('[data-edge="review-build"]')!.textContent).toBe('Sends back to Build');
    expect(line().querySelector('[data-node="needs_you"]')!.getAttribute('data-traced')).toBe('false');

    fireEvent.click(within(screen.getByRole('region', { name: 'Run on the line' })).getByRole('button', { name: 'Show all runs' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(line().querySelector('[data-edge="checks-build"]')!.textContent).toContain('3 times');
  });

  it('filters by the arrow tapped, and a tap removes the filter', async () => {
    onPhone();
    useRouter.setState({ route: { screen: 'autopilot', params: { by: 'any' } } });
    render(<AutopilotScreen />);
    fireEvent.click(await waitFor(() => within(line()).getByRole('button', { name: /^Hands over to Needs you, 1 time/ })));
    expect(within(sheet()).getAllByRole('option')).toHaveLength(1);
    fireEvent.click(within(sheet()).getByRole('button', { name: /^Remove the filter/ }));
    expect(within(sheet()).getAllByRole('option')).toHaveLength(3);
  });

  it('has no Show on the line beside the drawing', async () => {
    render(<AutopilotScreen />);
    await selectRun('Fix login');
    expect(within(inspector()).queryByRole('button', { name: 'Show on the line' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Runs and changes' })).toBeNull();
  });
});
