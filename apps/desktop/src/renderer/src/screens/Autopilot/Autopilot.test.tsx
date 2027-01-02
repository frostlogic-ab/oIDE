// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentSummary, AutopilotRuns, Settings, type AutopilotBoardStatus, type AutopilotStatus, type OideBridge } from '@oide/protocol';
import { PHONE_QUERY } from '@oide/ui';
import { installFallbackBridge } from '../../lib/bridge';
import { agents as fxAgents, settings as fxSettings } from '../../lib/mock/fixtures';
import { connectAutopilot, useAutopilot } from '../../stores/autopilot';
import { useAgents } from '../../stores/agents';
import { useNewProject } from '../../stores/newProject';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { useNewArtifact } from '../Artifacts/newArtifactStore';
import AutopilotScreen from './index';

function withReviewer(on: boolean) {
  const s = structuredClone(fxSettings);
  s.agents.verification.reviewer = on;
  useSettings.setState({ settings: Settings.parse(s) });
}

/** A phone's window: `usePhone` and `isPhone` say yes. */
const onPhone = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === PHONE_QUERY, addEventListener: () => {}, removeEventListener: () => {} }));

const graph = () => screen.getByTestId('line-graph');
const nodeButton = (title: string) => within(graph()).getByRole('button', { name: new RegExp(`^${title},`) });

beforeEach(() => {
  installFallbackBridge({ invoke: (async () => null) as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  useRouter.setState({ route: { screen: 'autopilot', params: {} }, back: [{ screen: 'wall', params: {} }], forward: [] });
  useScope.setState({ scope: 'all' });
  withReviewer(false);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as { oide?: unknown }).oide;
  useAgents.setState({ byId: {}, order: [] });
  useAutopilot.setState({ loaded: false, paused: false, boards: {} });
});

describe('Autopilot screen', () => {
  it('draws every stage as a button, in flow order, named by title, who runs it and its chips', () => {
    render(<AutopilotScreen />);
    const titles = within(graph())
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label')!.split(',')[0]);
    expect(titles).toEqual(['Approved', 'Dispatch', 'Setup', 'Build', 'Checks', 'Review', 'Needs you', 'Verified', 'Landing', 'Shipped', 'Closed']);
    expect(nodeButton('Dispatch').getAttribute('aria-label')).toMatch(/^Dispatch, run by Autopilot, Usage ceiling \d+%/);
    // All projects: landing is per project.
    expect(nodeButton('Landing').getAttribute('aria-label')).toContain('Per project');
    // The gate is one group.
    expect(within(screen.getByRole('group', { name: 'Gate' })).getAllByRole('button').map((b) => b.getAttribute('aria-label')!.split(',')[0])).toEqual(['Checks', 'Review']);
  });

  it('draws Review off with the reviewer off, and Overview says so', () => {
    render(<AutopilotScreen />);
    expect(nodeButton('Review').getAttribute('aria-label')).toMatch(/, off$/);
    expect(screen.getByRole('list', { name: 'Edges' }).textContent).toContain('Checks goes on to Verified');
    fireEvent.click(nodeButton('Review'));
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { node: 'review' } });
    expect(nodeButton('Review').getAttribute('aria-current')).toBe('true');
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    expect(within(inspector).getByRole('heading', { name: 'Review' })).toBeTruthy();
    expect(inspector.textContent).toContain('Off: the reviewer is turned off');
  });

  it('redraws Review as on when the reviewer is turned on in the settings store, without a reload', () => {
    useRouter.setState({ route: { screen: 'autopilot', params: { node: 'review' } } });
    render(<AutopilotScreen />);
    expect(nodeButton('Review').getAttribute('aria-label')).toMatch(/, off$/);
    act(() => withReviewer(true));
    expect(nodeButton('Review').getAttribute('aria-label')).not.toMatch(/off/);
    expect(nodeButton('Review').getAttribute('aria-label')).toMatch(/^Review, run by Reviewer agent · /);
    const edges = screen.getByRole('list', { name: 'Edges' }).textContent;
    expect(edges).toContain('Checks goes on to Review');
    expect(edges).toContain('Review sends work back to Build, at most');
    expect(edges).not.toContain('Checks goes on to Verified');
    expect(screen.getByRole('complementary', { name: 'Inspector' }).textContent).not.toContain('Off:');
  });

  it('moves along the flow with the arrow keys; Enter selects', () => {
    render(<AutopilotScreen />);
    nodeButton('Build').focus();
    fireEvent.keyDown(nodeButton('Build'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(nodeButton('Checks'));
    fireEvent.keyDown(nodeButton('Checks'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(nodeButton('Build'));
    // A button's Enter is its click.
    fireEvent.click(document.activeElement!);
    expect(useRouter.getState().route.params).toEqual({ node: 'build' });
  });

  it('names every edge for screen readers', () => {
    withReviewer(true);
    render(<AutopilotScreen />);
    const items = within(screen.getByRole('list', { name: 'Edges' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toContain('Checks sends work back to Build, at most 3 rounds');
    expect(items).toContain('Needs you answers Build');
    expect(items).toContain('Landing ends in Closed, discarded or archived');
  });

  it('Open in Settings on Checks goes to Settings with the verify anchor; Back returns to the line', () => {
    render(<AutopilotScreen />);
    fireEvent.click(nodeButton('Checks'));
    fireEvent.click(screen.getByRole('button', { name: 'Open in Settings' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor: 'verify' } });
    act(() => useRouter.getState().goBack());
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { node: 'checks' } });
  });

  it('shows an introduction with nothing selected, and the runs list under Runs', async () => {
    render(<AutopilotScreen />);
    const inspector = screen.getByRole('complementary', { name: 'Inspector' });
    expect(within(inspector).getByRole('heading', { name: 'The Autopilot line' })).toBeTruthy();
    fireEvent.click(within(inspector).getByRole('tab', { name: 'Runs' }));
    expect(useRouter.getState().route.params).toEqual({ tab: 'runs' });
    expect(await within(inspector).findByText('No past runs to show.')).toBeTruthy();
  });
});

const M = 60_000;
const EMPTY_RUNS = AutopilotRuns.parse({ from: 0, to: 1, nodes: {}, edges: [], outcomes: { merged: 0, discarded: 0, archived: 0, open: 0 }, runs: [], more: false });
/** Three runs through Build (median 40m); Checks sent work back twice; one went to you. */
const RUNS = AutopilotRuns.parse({
  from: 0,
  to: 1,
  nodes: {
    approved: { runs: 3 },
    dispatch: { runs: 3, medianMs: 5 * M, p90Ms: 9 * M },
    setup: { runs: 3, medianMs: 2 * M, p90Ms: 3 * M },
    build: { runs: 3, medianMs: 40 * M, p90Ms: 70 * M },
    checks: { runs: 3, medianMs: 8 * M, p90Ms: 12 * M },
    needs_you: { runs: 1, medianMs: 25 * M, p90Ms: 25 * M },
    verified: { runs: 2 },
    landing: { runs: 2, medianMs: 9 * M, p90Ms: 15 * M },
    shipped: { runs: 2 },
  },
  edges: [
    { id: 'approved-dispatch', n: 3 },
    { id: 'build-checks', n: 3 },
    { id: 'checks-build', n: 2 },
    { id: 'checks-needs_you', n: 1 },
  ],
  outcomes: { merged: 2, discarded: 0, archived: 0, open: 1 },
  runs: [
    {
      agentId: 'r1',
      projectId: 'oide',
      title: 'One',
      provider: 'claude',
      startedBy: 'autopilot',
      outcome: 'merged',
      rounds: 3,
      sentBack: { checks: 2, review: 0, conflicts: 0, unknown: 1 },
      leadMs: 100 * M,
      msByNode: { build: 60 * M, checks: 20 * M, landing: 20 * M },
      steps: [],
    },
  ],
  more: false,
});

function mockRuns(answer: (input: { range: string }) => AutopilotRuns) {
  const invoke = vi.fn(async (command: string, input: { range: string }) => (command === 'autopilot.runs' ? answer(input) : null));
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  return invoke;
}

const liveAgent = (id: string, title: string, status: AgentSummary['status']) =>
  AgentSummary.parse({ ...fxAgents[0], id, title, status, subagents: [], verification: undefined, archived: undefined });

describe('Autopilot screen, past runs and live agents', () => {
  it('puts the range’s runs on the nodes and edges, and the outcomes above the line', async () => {
    const invoke = mockRuns(() => RUNS);
    render(<AutopilotScreen />);
    await waitFor(() => expect(nodeButton('Build').textContent).toContain('3 runs · median 40m'));
    expect(invoke).toHaveBeenCalledWith('autopilot.runs', { range: '7d', startedBy: 'autopilot' });
    // Dispatch adds the 90th percentile; the other stages do not.
    expect(nodeButton('Dispatch').querySelector('[data-stat]')?.textContent).toBe('3 runs · median 5m · 90th 9m');
    expect(nodeButton('Build').querySelector('[data-stat]')?.textContent).toBe('3 runs · median 40m');
    // Milestones show only their count.
    expect(nodeButton('Shipped').textContent).toContain('2 runs');
    expect(nodeButton('Shipped').textContent).not.toContain('median');
    const edges = within(screen.getByRole('list', { name: 'Edges' }));
    expect(edges.getByText(/^Checks sends work back to Build/).textContent).toContain('Sent back · 2');
    expect(edges.getByText(/^Checks hands work over to Needs you/).textContent).toContain('Handed to you · 1');
    expect(edges.getByText(/^The gate sends work back to Build, step not recorded/).textContent).toContain('Sent back (step not recorded) · 1');
    expect(edges.getByText(/^Landing ends in Closed/).textContent).toContain('not taken');
    expect(screen.getByTestId('line-outcomes').textContent).toBe('2 merged · 0 discarded · 0 archived without a merge · 1 still open');
    // The overview of the selected stage: its numbers and the loops that leave it.
    fireEvent.click(nodeButton('Checks'));
    const past = within(screen.getByRole('region', { name: 'Past runs' }));
    expect(past.getByText('90th percentile').nextElementSibling?.textContent).toBe('12m');
    expect(past.getByText('Share of lead time').nextElementSibling?.textContent).toBe('20%');
    expect(past.getByRole('list', { name: 'Loops from Checks' }).textContent).toContain('Sent back · 2');
  });

  it('asks for 30 days when chosen, and Back restores 7 days', async () => {
    const invoke = mockRuns(() => RUNS);
    render(<AutopilotScreen />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('autopilot.runs', { range: '7d', startedBy: 'autopilot' }));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Time range' })).getByRole('radio', { name: '30 days' }));
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { range: '30d' } });
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('autopilot.runs', { range: '30d', startedBy: 'autopilot' }));
    act(() => useRouter.getState().goBack());
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: {} });
    expect(within(screen.getByRole('radiogroup', { name: 'Time range' })).getByRole('radio', { name: '7 days' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('autopilot.runs', { range: '7d', startedBy: 'autopilot' }));
    // Anyone asks for every starter.
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Started by' })).getByRole('radio', { name: 'Anyone' }));
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('autopilot.runs', { range: '7d', startedBy: 'any' }));
  });

  it('shows the empty state with the line still drawn when no run is in the range', async () => {
    mockRuns(() => EMPTY_RUNS);
    render(<AutopilotScreen />);
    await screen.findByText('No Autopilot runs in the last 7 days');
    expect(within(graph()).getAllByRole('button')).toHaveLength(11);
    expect(screen.queryByRole('button', { name: /Switch Autopilot on/ })).toBeNull();
  });

  it('with no board, says what a board is for and opens New artifact with Board chosen', async () => {
    const invoke = vi.fn(async (command: string) => (command === 'autopilot.runs' ? EMPTY_RUNS : command === 'artifacts.list' ? [] : null));
    installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
    useScope.setState({ scope: 'oide' });
    render(<AutopilotScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create a board…' }));
    expect(screen.getByText('Autopilot works through the cards you approve on a board.')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('artifacts.list', { kind: 'board', projectId: 'oide' });
    expect(useNewArtifact.getState().request).toEqual({ kind: 'board', projectId: 'oide' });
    useNewArtifact.getState().close();
  });

  it('asks to open a project when none is open', () => {
    mockRuns(() => RUNS);
    useProjects.setState({ list: [], loaded: true });
    render(<AutopilotScreen />);
    expect(screen.getByText('Open a project to see its line')).toBeTruthy();
    expect(screen.queryByTestId('line-graph')).toBeNull();
    useProjects.setState({ loaded: false });
  });

  it('opens the New project dialog on Open folder from "Open a project…", and opens no folder itself', () => {
    const invoke = mockRuns(() => RUNS);
    useProjects.setState({ list: [], loaded: true });
    useNewProject.setState({ open: false, tab: 'clone' });
    render(<AutopilotScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Open a project…' }));
    expect(useNewProject.getState()).toMatchObject({ open: true, tab: 'open' });
    expect(invoke.mock.calls.map(([command]) => command)).not.toContain('projects.open');
    useNewProject.setState({ open: false, tab: 'open' });
    useProjects.setState({ loaded: false });
  });

  it('marks live agents on their stage, named by title and status; a click opens one in Focus', async () => {
    mockRuns(() => RUNS);
    const running = liveAgent('a-run', 'Tokens per card', 'running');
    const asking = liveAgent('a-ask', 'Invoice rounding', 'needs-permission');
    useAgents.setState({ byId: { [running.id]: running, [asking.id]: asking }, order: [running.id, asking.id] });
    render(<AutopilotScreen />);
    const markers = within(screen.getByRole('list', { name: 'Agents in Build' }));
    expect(markers.getByRole('button', { name: 'Tokens per card, Running' })).toBeTruthy();
    const ask = markers.getByRole('button', { name: 'Invoice rounding, Needs permission' });
    // They move as agents do: the running one submits and goes to Checks.
    act(() => useAgents.setState((s) => ({ byId: { ...s.byId, [running.id]: { ...running, status: 'ready-for-review', verification: { state: 'checking' } as AgentSummary['verification'] } } })));
    expect(within(screen.getByRole('list', { name: 'Agents in Checks' })).getByRole('button', { name: /^Tokens per card,/ })).toBeTruthy();
    fireEvent.click(ask);
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'a-ask' } });
  });

  it('says "Has a question" for an agent with an open question, in the amber of a permission', () => {
    const waitsOn = (id: string, title: string, toolName: string): AgentSummary => ({
      ...liveAgent(id, title, 'needs-permission'),
      pendingPermission: { requestId: 'r', agentId: id, toolUseId: 't', toolName, input: {}, summary: 'x', createdAt: 60_000 },
    });
    const question = waitsOn('a-ask', 'Invoice rounding', 'AskUserQuestion');
    const permission = waitsOn('a-perm', 'Tokens per card', 'Bash');
    useAgents.setState({ byId: { [question.id]: question, [permission.id]: permission }, order: [question.id, permission.id] });
    render(<AutopilotScreen />);
    const markers = within(screen.getByRole('list', { name: 'Agents in Build' })).getAllByRole('button');
    expect(markers.map((b) => b.getAttribute('aria-label'))).toEqual(['Invoice rounding, Has a question', 'Tokens per card, Needs permission']);
    for (const m of markers) expect(m.querySelector('span')!.style.background).toBe('var(--color-warn)');
  });

  it('says "Waits for the vault" for an agent the Vault holds, in the amber of a permission, until the wait ends', () => {
    const asking: AgentSummary = { ...liveAgent('a-ask', 'Invoice rounding', 'needs-permission'), pendingPermission: undefined, vaultWait: { since: 60_000, locked: false, requestId: 'r1' } };
    // It cannot start before the unlock: the key of its model is in the Vault.
    const queued: AgentSummary = { ...liveAgent('a-queued', 'Tokens per card', 'queued'), vaultWait: { since: 60_000, locked: true, modelKey: true } };
    useAgents.setState({ byId: { [asking.id]: asking, [queued.id]: queued }, order: [asking.id, queued.id] });
    render(<AutopilotScreen />);
    const marker = (stage: string) => within(screen.getByRole('list', { name: `Agents in ${stage}` })).getByRole('button');
    for (const [stage, name] of [['Build', 'Invoice rounding, Waits for the vault'], ['Dispatch', 'Tokens per card, Waits for the vault']] as const) {
      expect(marker(stage).getAttribute('aria-label')).toBe(name);
      expect(marker(stage).querySelector('span')!.style.background).toBe('var(--color-warn)');
    }
    // Only the wait ends, with the status as it was: main sends the summary without it.
    act(() => useAgents.getState().applySummary({ ...asking, vaultWait: undefined }));
    expect(marker('Build').getAttribute('aria-label')).toBe('Invoice rounding, Needs permission');
    act(() => useAgents.getState().applySummary({ ...queued, vaultWait: undefined }));
    expect(marker('Dispatch').getAttribute('aria-label')).toBe('Tokens per card, Queued');
  });
});

describe('Autopilot screen, whether it is on and why it waits', () => {
  const BOARDS = [
    { id: 'b1', title: 'Backlog', projectId: 'oide', kind: 'board' },
    { id: 'b2', title: 'Ideas', projectId: 'oide', kind: 'board' },
  ];
  const board = (over: Partial<AutopilotBoardStatus> = {}): AutopilotBoardStatus => ({
    boardId: 'b1',
    title: 'Backlog',
    projectId: 'oide',
    queueName: 'Ready',
    enabled: true,
    next: 'c1',
    nextTitle: 'Tokens per card',
    eligible: 1,
    waiting: 0,
    unapproved: 0,
    running: 0,
    startsToday: 0,
    ...over,
  });

  /** Main's answers for `status`, no runs; `push` sends `autopilot.changed` to the store, as main does. */
  function show(status: AutopilotStatus, scope = 'oide') {
    const invoke = vi.fn(async (command: string) => {
      if (command === 'autopilot.runs') return EMPTY_RUNS;
      if (command === 'artifacts.list') return BOARDS;
      if (command === 'autopilot.status') return status;
      if (command === 'autopilot.pause') return { ...status, paused: false };
      return null;
    });
    const listeners = new Set<(s: AutopilotStatus) => void>();
    const on = (event: string, fn: (s: AutopilotStatus) => void) => {
      if (event === 'autopilot.changed') listeners.add(fn);
      return () => listeners.delete(fn);
    };
    installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: on as unknown as OideBridge['on'], platform: 'win32' });
    const disconnect = connectAutopilot();
    useScope.setState({ scope });
    render(<AutopilotScreen />);
    return { invoke, disconnect, push: (s: AutopilotStatus) => act(() => listeners.forEach((fn) => fn(s))) };
  }
  const states = () => screen.getAllByTestId('autopilot-board-state').map((li) => li.textContent);

  it('off: says so and offers the project’s boards; a click opens that board', async () => {
    show({ paused: false, boards: [] });
    expect(await screen.findByText(/^Autopilot is off for this project\./)).toBeTruthy();
    const choices = within(await screen.findByRole('list', { name: 'Boards to switch Autopilot on for' }));
    expect(choices.getAllByRole('button').map((b) => b.textContent)).toEqual(['Backlog', 'Ideas']);
    fireEvent.click(choices.getByRole('button', { name: 'Ideas' }));
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b2', open: true } });
  });

  it('on: names the board and its state, opens it, and offers no switch-on', async () => {
    show({ paused: false, boards: [board()] });
    await waitFor(() => expect(states()).toEqual(['BacklogNext: Tokens per card · starting']));
    expect(screen.queryByText(/Autopilot is off/)).toBeNull();
    expect(screen.queryByText(/[Ss]witch (Autopilot|it) on/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Backlog' }));
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b1', open: true } });
  });

  it('paused: the board’s words, and Resume resumes', async () => {
    const { invoke } = show({ paused: true, boards: [board({ holding: 'paused' })] });
    await waitFor(() => expect(states()).toEqual(['BacklogPaused · next: Tokens per card']));
    expect(await screen.findByText('Nothing starts while Autopilot is paused.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull());
    expect(invoke).toHaveBeenCalledWith('autopilot.pause', { paused: false });
  });

  it('holding: the board’s words, with the reason in full while there are no runs', async () => {
    show({ paused: false, boards: [board({ holding: 'usage_ceiling', usage: 0.84 })] });
    await waitFor(() => expect(states()).toEqual(['BacklogHolding: plan usage above 80%']));
    const why = await screen.findByRole('list', { name: 'Why nothing has started' });
    expect(why.textContent).toContain('Plan usage 84%, ceiling 80%.');
  });

  it('changes with autopilot.changed, without a reload', async () => {
    const { push, disconnect } = show({ paused: false, boards: [] });
    await screen.findByText(/^Autopilot is off for this project\./);
    push({ paused: false, boards: [board({ holding: 'no_slot' })] });
    expect(states()).toEqual(['BacklogNext: Tokens per card · waiting for a free slot']);
    push({ paused: false, boards: [] });
    expect(screen.getByText(/^Autopilot is off for this project\./)).toBeTruthy();
    disconnect();
  });

  it('counts only the chosen project’s boards; All projects names each board’s project', async () => {
    const other = board({ boardId: 'b9', title: 'Site', projectId: 'elsewhere' });
    show({ paused: false, boards: [other] });
    expect(await screen.findByText(/^Autopilot is off for this project\./)).toBeTruthy();
    act(() => useScope.setState({ scope: 'all' }));
    expect(states()).toEqual(['SiteA closed projectNext: Tokens per card · starting']);
  });

  it('does not say off before main has answered, and says when it could not be read', async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === 'autopilot.status') throw new Error('store is locked');
      return command === 'autopilot.runs' ? EMPTY_RUNS : command === 'artifacts.list' ? BOARDS : null;
    });
    installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
    render(<AutopilotScreen />);
    expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t read whether Autopilot is on: store is locked');
    expect(screen.queryByText(/Autopilot is off/)).toBeNull();
  });
});

describe('Autopilot screen on a phone', () => {
  // A sheet's entry in the browser's history goes a moment after it (lib/backStep.ts).
  afterEach(async () => {
    cleanup();
    await new Promise((r) => setTimeout(r, 0));
    await waitFor(() => expect(window.history.state?.oideBackSteps ?? 0).toBe(0));
  });

  const column = () => screen.getByTestId('line-column');
  const stage = (title: string) => within(column()).getByRole('button', { name: new RegExp(`^${title}, run by`) });
  const arrow = (id: string) => column().querySelector(`[data-edge="${id}"]`)!;
  beforeEach(onPhone);

  it('is one column of every stage in flow order, the arrows written on the stage they leave with their numbers', async () => {
    mockRuns(() => RUNS);
    render(<AutopilotScreen />);
    await waitFor(() => expect(stage('Build').textContent).toContain('3 runs · median 40m'));
    expect(screen.queryByTestId('line-graph')).toBeNull();
    expect([...column().querySelectorAll('[data-node]')].map((b) => b.getAttribute('data-node'))).toEqual(['approved', 'dispatch', 'setup', 'build', 'checks', 'review', 'needs_you', 'verified', 'landing', 'shipped', 'closed']);
    expect(stage('Review').getAttribute('aria-label')).toMatch(/, off$/);
    expect(within(column()).getByRole('group', { name: 'Gate' }).querySelectorAll('[data-node]')).toHaveLength(2);
    const lines = (title: string) => within(within(column()).getByRole('list', { name: `From ${title}` })).getAllByRole('listitem').map((li) => li.textContent);
    expect(lines('Checks')).toEqual([
      'Goes on to Verified',
      'Sends back to Build, 2 times · at most 3 rounds',
      'Hands over to Needs you, 1 time',
      'Sends back to Build, 1 time · step not recorded',
    ]);
    expect(lines('Landing')).toEqual(['Sends back to Build · conflicts or a failed re-check', 'Ends in Closed · discarded or archived']);
    // Between two blocks only the count shows; its name says the rest.
    expect(within(column()).getByRole('button', { name: 'Goes on to Checks, 3 runs' }).textContent).toContain('3 runs');
  });

  it('a stage opens its sheet, Close shows the line, and the same stage opens it again', () => {
    render(<AutopilotScreen />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(stage('Checks'));
    const sheet = screen.getByRole('dialog', { name: 'Checks' });
    expect(within(sheet).getAllByRole('switch').length).toBeGreaterThan(0);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(stage('Checks'));
    expect(screen.getByRole('dialog', { name: 'Checks' })).toBeTruthy();
  });

  it('a send-back line opens the arrow’s details; another arrow’s number lists the runs that took it', async () => {
    mockRuns(() => RUNS);
    render(<AutopilotScreen />);
    await waitFor(() => expect(arrow('checks-build').textContent).toContain('2 times'));
    fireEvent.click(arrow('checks-build'));
    expect(useRouter.getState().route.params).toEqual({ edge: 'checks-build' });
    const sheet = screen.getByRole('dialog', { name: 'Checks sends back to Build' });
    expect(within(sheet).getByRole('combobox', { name: 'Send back at most' })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    fireEvent.click(arrow('checks-needs_you'));
    expect(useRouter.getState().route.params).toMatchObject({ tab: 'runs', took: 'checks-needs_you' });
    expect(screen.getByRole('dialog', { name: 'Runs' })).toBeTruthy();
    // An arrow nothing took is text.
    expect(arrow('landing-closed').tagName).toBe('DIV');
  });

  it('counts the agents on their stage; its sheet lists them by title and status, and one opens in Focus', () => {
    const running = liveAgent('a-run', 'Tokens per card', 'running');
    const asking = liveAgent('a-ask', 'Invoice rounding', 'needs-permission');
    useAgents.setState({ byId: { [running.id]: running, [asking.id]: asking }, order: [running.id, asking.id] });
    render(<AutopilotScreen />);
    expect(stage('Build').getAttribute('aria-label')).toMatch(/, 2 agents here$/);
    fireEvent.click(stage('Build'));
    const agents = within(within(screen.getByRole('dialog', { name: 'Build' })).getByRole('list', { name: 'Agents in Build' })).getAllByRole('button');
    expect(agents.map((b) => b.textContent)).toEqual(['Tokens per cardRunning', 'Invoice roundingNeeds permission']);
    fireEvent.click(agents[1]!);
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'a-ask' } });
  });

  it('a stage in the route opens its sheet (Back from Settings, the orchestrator); another range does not', () => {
    useRouter.setState({ route: { screen: 'autopilot', params: { node: 'build' } } });
    render(<AutopilotScreen />);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Build' })).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('radio', { name: '30 days' }));
    expect(useRouter.getState().route.params).toEqual({ node: 'build', range: '30d' });
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => useRouter.getState().navigate('autopilot', { node: 'landing' }));
    expect(screen.getByRole('dialog', { name: 'Landing' })).toBeTruthy();
  });

  it('says why it waits under the board’s line, once', async () => {
    const status: AutopilotStatus = {
      paused: false,
      boards: [{ boardId: 'b1', title: 'Backlog', projectId: 'oide', queueName: 'Ready', enabled: true, holding: 'usage_ceiling', usage: 0.84, next: 'c1', nextTitle: 'Tokens per card', eligible: 1, waiting: 0, unapproved: 0, running: 0, startsToday: 0 }],
    };
    const invoke = vi.fn(async (command: string) => (command === 'autopilot.runs' ? EMPTY_RUNS : command === 'autopilot.status' ? status : command === 'artifacts.list' ? [] : null));
    installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
    render(<AutopilotScreen />);
    expect((await screen.findByTestId('autopilot-board-reason')).textContent).toContain('Plan usage 84%, ceiling 80%.');
    await screen.findByText('No Autopilot runs in the last 7 days');
    expect(screen.queryByRole('list', { name: 'Why nothing has started' })).toBeNull();
  });
});
