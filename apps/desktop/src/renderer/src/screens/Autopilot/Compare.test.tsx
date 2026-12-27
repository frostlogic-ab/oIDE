// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AutopilotRuns, Settings, type LineChange, type OideBridge } from '@oide/protocol';
import { PHONE_QUERY } from '@oide/ui';
import { installFallbackBridge } from '../../lib/bridge';
import { settings as fxSettings } from '../../lib/mock/fixtures';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import AutopilotScreen from './index';

const M = 60_000;
const DAY = 24 * 60 * M;
const NOW = 1_800_000_000_000;
const CHANGE: LineChange = { at: NOW - 4 * DAY, setting: 'max_rounds', from: 3, to: 2 };

/** One side of a change: `total` merged runs, Build's median, and how often Checks sent work back. */
const side = (total: number, buildMin: number, sentBack: number): AutopilotRuns =>
  AutopilotRuns.parse({
    from: 0,
    to: 1,
    nodes: {
      approved: { runs: total },
      build: { runs: total, medianMs: buildMin * M, p90Ms: buildMin * M },
      checks: { runs: total, medianMs: 5 * M, p90Ms: 8 * M },
      shipped: { runs: total },
    },
    edges: [
      { id: 'build-checks', n: total },
      ...(sentBack ? [{ id: 'checks-build', n: sentBack }] : []),
    ],
    outcomes: { merged: total, discarded: 0, archived: 0, open: 0 },
    runs: [],
    more: false,
  });

type RunsInput = { range?: string; from?: number; to?: number };

function mock(before: AutopilotRuns, after: AutopilotRuns) {
  const invoke = vi.fn(async (command: string, input: RunsInput) => {
    if (command === 'autopilot.lineChanges') return [CHANGE];
    if (command === 'autopilot.runs') return input.from === undefined ? side(9, 30, 4) : input.to === CHANGE.at ? before : after;
    return null;
  });
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  return invoke;
}

/** A phone's window: `usePhone` and `isPhone` say yes. */
const onPhone = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === PHONE_QUERY, addEventListener: () => {}, removeEventListener: () => {} }));

const graph = () => screen.getByTestId('line-graph');
const nodeButton = (title: string) => within(graph()).getByRole('button', { name: new RegExp(`^${title},`) });
const edgeItem = (start: RegExp) => within(screen.getByRole('list', { name: 'Edges' })).getByText(start);

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  useRouter.setState({ route: { screen: 'autopilot', params: { tab: 'changes' } }, back: [], forward: [] });
  useScope.setState({ scope: 'all' });
  useSettings.setState({ settings: Settings.parse(structuredClone(fxSettings)) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as { oide?: unknown }).oide;
});

describe('Autopilot screen, before and after a change', () => {
  it('lists the change with its stage; choosing it asks for both windows and shows before → after on a node and an edge', async () => {
    const invoke = mock(side(7, 40, 7), side(6, 20, 2));
    render(<AutopilotScreen />);
    const changes = within(await screen.findByRole('list', { name: 'Setting changes' }));
    const item = changes.getByRole('button', { name: /^Send back at most 3 → 2 · 4 days ago/ });
    expect(item.textContent).toContain('Checks');
    expect(invoke).toHaveBeenCalledWith('autopilot.lineChanges', {});

    fireEvent.click(item);
    expect(useRouter.getState().route.params).toMatchObject({ tab: 'changes', change: `${CHANGE.at}.max_rounds` });
    await waitFor(() => expect(nodeButton('Build').textContent).toContain('median 40m → 20m'));
    expect(invoke).toHaveBeenCalledWith('autopilot.runs', { from: CHANGE.at - 4 * DAY, to: CHANGE.at, startedBy: 'autopilot' });
    expect(invoke).toHaveBeenCalledWith('autopilot.runs', { from: CHANGE.at, to: NOW, startedBy: 'autopilot' });
    expect(edgeItem(/^Checks sends work back to Build/).textContent).toContain('Sent back · 7 → 2');
    expect(nodeButton('Shipped').textContent).toContain('7 → 6 runs');
    // The changed stage is outlined; the others are not.
    expect(nodeButton('Checks').getAttribute('data-changed')).toBe('true');
    expect(nodeButton('Build').getAttribute('data-changed')).toBeNull();
    const banner = within(screen.getByRole('region', { name: 'Before and after' }));
    expect(banner.getByText('4 days on each side')).toBeTruthy();
    expect(screen.queryByTestId('compare-too-few')).toBeNull();

    // Stop comparing: the range's numbers come back.
    fireEvent.click(banner.getByRole('button', { name: 'Stop comparing' }));
    await waitFor(() => expect(nodeButton('Build').textContent).toContain('9 runs · median 30m'));
    expect(nodeButton('Checks').getAttribute('data-changed')).toBeNull();
  });

  it("lists a project's builder model on the Build stage, in words", async () => {
    const invoke = mock(side(7, 40, 7), side(6, 20, 2));
    const rest = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, input) => (command === 'autopilot.lineChanges' ? [{ at: CHANGE.at, setting: 'builder_models', from: 'project_default', to: 'cheap', projectId: 'p-shop' }] : rest(command, input)));
    render(<AutopilotScreen />);
    const changes = within(await screen.findByRole('list', { name: 'Setting changes' }));
    expect(changes.getByRole('button', { name: /^Builder model Project’s default → Cheap · 4 days ago/ }).textContent).toContain('Build');
  });

  it("lists a project's builder extensions on the Build stage, as all or a number", async () => {
    const invoke = mock(side(7, 40, 7), side(6, 20, 2));
    const rest = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, input) => (command === 'autopilot.lineChanges' ? [{ at: CHANGE.at, setting: 'builder_extensions', from: 'all', to: 0, projectId: 'p-shop' }] : rest(command, input)));
    render(<AutopilotScreen />);
    const changes = within(await screen.findByRole('list', { name: 'Setting changes' }));
    expect(changes.getByRole('button', { name: /^Builder extensions All → none · 4 days ago/ }).textContent).toContain('Build');
  });

  it('says there are too few runs to compare with fewer than 5 on a side', async () => {
    mock(side(3, 40, 2), side(8, 20, 1));
    useRouter.setState({ route: { screen: 'autopilot', params: { tab: 'changes', change: `${CHANGE.at}.max_rounds` } }, back: [], forward: [] });
    render(<AutopilotScreen />);
    const note = await screen.findByTestId('compare-too-few');
    expect(note.textContent).toContain('Too few runs to compare: 3 before and 8 after');
    expect(nodeButton('Build').textContent).toContain('median 40m → 20m');
  });
});

describe('Autopilot screen, before and after a change on a phone', () => {
  // A sheet's entry in the browser's history goes a moment after it (lib/backStep.ts).
  afterEach(async () => {
    cleanup();
    await new Promise((r) => setTimeout(r, 0));
    await waitFor(() => expect(window.history.state?.oideBackSteps ?? 0).toBe(0));
  });

  it('says the result and too few runs in the sheet, then before → after on the line', async () => {
    onPhone();
    mock(side(3, 40, 7), side(8, 20, 2));
    render(<AutopilotScreen />);
    const sheet = within(screen.getByRole('dialog', { name: 'Changes' }));
    fireEvent.click(await sheet.findByRole('button', { name: /^Send back at most 3 → 2/ }));
    expect((await sheet.findByTestId('compare-too-few')).textContent).toContain('3 before and 8 after');
    expect(sheet.getByText('Runs', { selector: 'dt' }).nextElementSibling?.textContent).toBe('3 → 8');
    fireEvent.click(sheet.getByRole('button', { name: 'Show on the line' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const line = screen.getByTestId('line-column');
    expect(line.querySelector('[data-edge="checks-build"]')!.textContent).toBe('Sends back to Build, 7 → 2 times');
    expect(line.querySelector('[data-edge="build-checks"]')!.textContent).toContain('3 → 8 runs');
    expect(line.querySelector('[data-node="build"]')!.textContent).toContain('median 40m → 20m');
    expect(line.querySelector('[data-node="checks"]')!.getAttribute('data-changed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Stop comparing' }));
    await waitFor(() => expect(line.querySelector('[data-edge="checks-build"]')!.textContent).toContain('4 times'));
  });
});
