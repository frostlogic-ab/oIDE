// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentSummary, AutopilotRuns, Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { agents as fxAgents, settings as fxSettings } from '../../lib/mock/fixtures';
import { useAgents } from '../../stores/agents';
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
  delete (window as { oide?: unknown }).oide;
  useAgents.setState({ byId: {}, order: [] });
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
    fireEvent.click(screen.getByRole('button', { name: 'Switch Autopilot on for a board…' }));
    expect(useRouter.getState().route.screen).toBe('artifacts');
  });

  it('with no board, says what a board is for and opens New artifact with Board chosen', async () => {
    const invoke = vi.fn(async (command: string) => (command === 'autopilot.runs' ? EMPTY_RUNS : command === 'artifacts.list' ? [] : null));
    installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
    useScope.setState({ scope: 'oide' });
    render(<AutopilotScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create a board…' }));
    expect(screen.getByText('Autopilot works through the cards you approve on a board.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Switch Autopilot on for a board…' })).toBeNull();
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
});
