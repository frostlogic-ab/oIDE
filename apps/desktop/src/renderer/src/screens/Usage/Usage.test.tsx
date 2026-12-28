// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PHONE_QUERY, TOUCH_QUERY } from '@oide/ui';
import { tokenSum, type AccountsSettings, type OideBridge, type SubscriptionUsage, type UsageRange, type UsageStats } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useRouter } from '../../stores/router';
import { mockSubscriptionUsage, mockUsageStats } from '../../lib/mock/usage';
import { formatTokens } from '../../lib/format';
import { trackUsageSubscriptionChart } from '../../lib/telemetry';
import UsageScreen, { BarChart } from './index';

vi.mock('../../lib/telemetry', async (original) => ({ ...(await original<typeof import('../../lib/telemetry')>()), trackUsageSubscriptionChart: vi.fn() }));

const NOW = new Date(2026, 10, 27, 12).getTime();
const stats = (range: UsageRange): UsageStats => mockUsageStats(range, NOW);

function zeroStats(range: UsageRange): UsageStats {
  const base = stats(range);
  const zero = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  return {
    ...base,
    days: base.days.map((d) => ({ ...d, tokens: zero, sessions: 0 })),
    totals: zero,
    previousTotal: 0,
    sessions: { total: 0, merged: 0, discarded: 0, completed: 0, errored: 0, inWorktree: 0, parallel: 0, subagents: 0 },
    projects: [],
    models: [],
    hours: Array<number>(24).fill(0),
    weekdays: Array<number>(7).fill(0),
    activeDays: 0,
    longestStreak: 0,
    currentStreak: 0,
    busiestDay: undefined,
  };
}

let invoke: ReturnType<typeof vi.fn>;

const ACCOUNTS = { defaultLabel: 'Personal', list: [{ id: 'acc-work01', label: 'Work' }] } as AccountsSettings;
type SubsInput = { range: UsageRange; key?: string; window?: string };
const subs = ({ range, key, window }: SubsInput): SubscriptionUsage => mockSubscriptionUsage(ACCOUNTS, range, key, window, NOW);

/** `handler` answers `usage.stats` (and anything else); `usage.subscriptions` goes to `subsHandler` (the browser mock by default). */
function install(handler: (command: string, input: { range: UsageRange }) => Promise<unknown>, subsHandler: (input: SubsInput) => Promise<SubscriptionUsage> = async (i) => subs(i)) {
  invoke = vi.fn((command: string, input: { range: UsageRange }) => (command === 'usage.subscriptions' ? subsHandler(input) : handler(command, input)));
  installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
}

const group = () => screen.getByRole('radiogroup', { name: 'Time range' });

beforeEach(() => {
  // The range lives in the route: start every test on the Usage screen with no range (7 days).
  useRouter.setState({ route: { screen: 'usage', params: {} }, back: [], forward: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('UsageScreen', () => {
  it('asks for the last 7 days first and shows the totals in the tiles', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1, name: /Usage, last 7 days/ });

    expect(invoke).toHaveBeenCalledWith('usage.stats', { range: '7d' });
    const s = stats('7d');
    const tile = (label: string) => screen.getByText(label, { selector: 'span' }).parentElement!;
    expect(within(tile('Tokens')).getByText(formatTokens(tokenSum(s.totals)))).toBeTruthy();
    expect(within(tile('Agent sessions')).getByText(String(s.sessions.total))).toBeTruthy();
    expect(within(tile('Active days')).getByText(`${s.activeDays} / 7`)).toBeTruthy();
    expect(within(tile('Projects')).getByText(String(s.projects.length))).toBeTruthy();
    expect(within(tile('Projects')).getByText(`Most: ${s.projects[0]!.name}`)).toBeTruthy();
    // Up against the 7 days before.
    expect(within(tile('Tokens')).getByText(/vs the 7 days before/)).toBeTruthy();
  });

  it('lists the projects, token mix, models and the "How you work" facts', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1 });

    const s = stats('7d');
    const byProject = screen.getByRole('region', { name: 'By project' });
    for (const p of s.projects) expect(within(byProject).getByText(p.name)).toBeTruthy();

    const mix = screen.getByRole('region', { name: 'Token mix' });
    for (const kind of ['Input', 'Output', 'Cache read', 'Cache write']) expect(within(mix).getByText(kind)).toBeTruthy();
    for (const m of s.models) expect(within(mix).getByText(m.model)).toBeTruthy();

    expect(screen.getByRole('region', { name: 'How you work' })).toBeTruthy();
    expect(screen.getByTestId('fact-peak-hour')).toBeTruthy();
    expect(screen.getByTestId('fact-peak-weekday')).toBeTruthy();
    expect(screen.getByTestId('fact-cache')).toBeTruthy();
    expect(screen.queryByText('No agent sessions in this range')).toBeNull();
  });

  it('keeps its screen-reader-only content inside its own scroller', async () => {
    // sr-only elements are absolutely positioned: with no positioned ancestor inside the scroller
    // they escape it and scroll the whole window instead of the page.
    install(async (_c, { range }) => stats(range));
    const { container } = render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1, name: /Usage, last 7 days/ });
    const scroller = screen.getByTestId('usage-scroll');
    expect(scroller.className).toMatch(/\brelative\b/);
    expect(container.querySelectorAll('.sr-only').length).toBeGreaterThan(0);
    for (const el of container.querySelectorAll('.sr-only')) expect(scroller.contains(el)).toBe(true);
  });

  it('renders one bar per day for 7 days', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    const tokens = await screen.findByRole('region', { name: 'Tokens per day' });
    expect(within(tokens).getAllByTestId('bar')).toHaveLength(7);
  });

  it('re-invokes usage.stats with range 30d when switching to "30 days"', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1, name: /last 7 days/ });
    expect(within(group()).getByRole('radio', { name: '7 days' }).getAttribute('aria-checked')).toBe('true');

    fireEvent.click(within(group()).getByRole('radio', { name: '30 days' }));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('usage.stats', { range: '30d' }));
    await screen.findByRole('heading', { level: 1, name: /last 30 days/ });
    expect(within(group()).getByRole('radio', { name: '30 days' }).getAttribute('aria-checked')).toBe('true');
    expect(within(screen.getByRole('region', { name: 'Tokens per day' })).getAllByTestId('bar')).toHaveLength(30);
    expect(screen.getByText('Active days').parentElement!.textContent).toContain(`${stats('30d').activeDays} / 30`);
  });

  it('shows the year per week', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1 });
    fireEvent.click(within(group()).getByRole('radio', { name: '1 year' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('usage.stats', { range: '1y' }));
    const tokens = await screen.findByRole('region', { name: 'Tokens per week' });
    expect(within(tokens).getAllByTestId('bar')).toHaveLength(52);
  });

  it('shows the empty state for an all-zero payload', async () => {
    install(async (_c, { range }) => zeroStats(range));
    render(<UsageScreen />);

    expect(await screen.findByText('No agent sessions in this range')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Spawn an agent' })).toBeTruthy();
    // The tiles still render; the charts do not.
    expect(screen.getByText('Agent sessions', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Tokens per day' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'How you work' })).toBeNull();
  });

  it('says the usage could not be loaded when the command rejects', async () => {
    install(async () => {
      throw new Error('boom');
    });
    render(<UsageScreen />);

    expect(await screen.findByText('Usage could not be loaded')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    // The range control stays, so the user can retry another range.
    expect(group()).toBeTruthy();
  });

  it('keeps showing the loaded stats when a later range fails', async () => {
    let calls = 0;
    install(async (_c, { range }) => {
      if (++calls > 1) throw new Error('boom');
      return stats(range);
    });
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1, name: /last 7 days/ });
    fireEvent.click(within(group()).getByRole('radio', { name: '30 days' }));
    await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === 'usage.stats')).toHaveLength(2));
    expect(screen.queryByText('Usage could not be loaded')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: /last 7 days/ })).toBeTruthy();
  });
});

describe('Flow section', () => {
  const H = 3_600_000;
  const noFlow = { outcome: { merged: 0, discarded: 0, closed: 0, open: 0 }, shipped: 0, gated: 0, firstPass: 0, rounds: [0, 0, 0, 0], weeks: [], projects: [] };

  it('shows the flow numbers as tiles, the fix rounds, and both weekly charts with their tables', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1 });
    fireEvent.click(within(group()).getByRole('radio', { name: '30 days' }));
    await screen.findByRole('heading', { level: 1, name: /last 30 days/ });
    const flow = screen.getByRole('region', { name: 'Flow' });
    for (const id of ['lead', 'working', 'waiting', 'yield', 'tokens', 'outcome']) expect(within(flow).getByTestId(`flow-${id}`)).toBeTruthy();
    expect(within(within(flow).getByTestId('flow-lead')).getByText('5 h')).toBeTruthy();
    expect(within(flow).getByRole('table', { name: 'Gated submissions by send-back rounds' })).toBeTruthy();
    expect(within(flow).getByRole('table', { name: 'Median lead time' })).toBeTruthy();
    expect(within(flow).getByRole('table', { name: 'First-pass yield' })).toBeTruthy();
    expect(within(flow).getByText('Lead time per week')).toBeTruthy();
    expect(within(flow).getByText('First-pass yield per week')).toBeTruthy();
    expect(within(flow).getByRole('table', { name: 'Flow per project' })).toBeTruthy();
  });

  it('shows Verified to merged only for projects the landing queue merged in, and nothing without any', async () => {
    const full = async (range: '7d' | '30d' | '1y') => stats(range);
    install(async (_c, { range }) => full(range));
    const { unmount } = render(<UsageScreen />);
    const times = await screen.findByRole('list', { name: 'Verified to merged per project' });
    expect(within(times).getAllByText(/^median /)).toHaveLength(1);
    expect(within(times).getByText(/Mostly checks/)).toBeTruthy();
    unmount();
    install(async (_c, { range }) => {
      const s = await full(range);
      return { ...s, flow: { ...s.flow!, projects: s.flow!.projects.map(({ landings: _l, ...p }) => p) } };
    });
    render(<UsageScreen />);
    await screen.findByRole('region', { name: 'Flow' });
    expect(screen.queryByText(/Verified to merged/)).toBeNull();
  });

  it('shows where the time went per project with merges: a named bar, and a label and a value per stage; no row without merges', async () => {
    install(async (_c, { range }) => stats(range));
    const { unmount } = render(<UsageScreen />);
    const list = await screen.findByRole('list', { name: 'Where the time went per project' });
    const bars = within(list).getAllByRole('img', { name: /^Where the time went in .*, mean per merged card: / });
    expect(bars).toHaveLength(2);
    const [first] = stats('30d').flow!.projects;
    const stages = within(list).getByRole('list', { name: `Stages in ${first!.name}, mean per merged card` });
    const items = within(stages).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['Before the start 52m', 'Setup 3m', 'Waiting for a slot 11m', 'Working 1.6 h', 'Checks 14m', 'Review 9m', 'Waiting for you 47m', 'Landing 26m']);
    // No stage uses a status colour (running, needs you, review, error).
    const status = ['rgb(127, 200, 169)', 'rgb(242, 192, 120)', 'rgb(157, 187, 250)', 'rgb(240, 138, 138)'];
    const colours = [...bars[0]!.children].map((c) => (c as HTMLElement).style.background);
    expect(colours).toHaveLength(8);
    for (const c of colours) expect(c).toMatch(/^rgb/);
    for (const c of colours) expect(status).not.toContain(c);
    // The other project had no approval and no landing: those stages are left out.
    const other = within(list).getByRole('list', { name: `Stages in ${stats('30d').flow!.projects[1]!.name}, mean per merged card` });
    expect(within(other).queryByText('Landing')).toBeNull();
    expect(within(other).queryByText('Before the start')).toBeNull();
    unmount();
    install(async (_c, { range }) => {
      const s = stats(range);
      return { ...s, flow: { ...s.flow!, projects: s.flow!.projects.map(({ stages: _s, ...p }) => p) } };
    });
    render(<UsageScreen />);
    await screen.findByRole('region', { name: 'Flow' });
    expect(screen.queryByText('Where the time went')).toBeNull();
  });

  it('splits gate yield by oIDE version and by checks list, and filters the numbers to one version', async () => {
    install(async (_c, input) => mockUsageStats(input.range, NOW, (input as { oideVersion?: string }).oideVersion));
    render(<UsageScreen />);
    const flow = await screen.findByRole('region', { name: 'Flow' });
    const byVersion = within(flow).getByRole('table', { name: 'Gated submissions by the oIDE version that ran the gate' });
    expect(within(byVersion).getByText('oIDE 0.42.1')).toBeTruthy();
    expect(within(byVersion).getByText('oIDE 0.41.0')).toBeTruthy();
    const byList = within(flow).getByRole('table', { name: 'Gated submissions by the checks list the gate used' });
    expect(within(byList).getByText('Checks list a1b2c3')).toBeTruthy();

    fireEvent.change(within(flow).getByLabelText('oIDE version'), { target: { value: '0.41.0' } });
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('usage.stats', { range: '7d', oideVersion: '0.41.0' }));
    await screen.findByText('Only the gates oIDE 0.41.0 ran, and the agents they ran on.');
    expect((screen.getByLabelText('oIDE version') as HTMLSelectElement).value).toBe('0.41.0');
    // Filtered to one version: its split by version would be one row, so it goes.
    expect(screen.queryByRole('table', { name: 'Gated submissions by the oIDE version that ran the gate' })).toBeNull();

    fireEvent.change(screen.getByLabelText('oIDE version'), { target: { value: '' } });
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('usage.stats', { range: '7d' }));
  });

  it('leaves out numbers without data: no empty tiles, no charts, no rounds', async () => {
    install(async (_c, { range }) => ({ ...stats(range), flow: { ...noFlow, outcome: { merged: 0, discarded: 0, closed: 0, open: 2 } } }));
    render(<UsageScreen />);
    const flow = await screen.findByRole('region', { name: 'Flow' });
    expect(within(flow).getAllByRole('term').map((t) => t.textContent)).toEqual(['Outcome']);
    expect(within(flow).getByText('0 merged')).toBeTruthy();
    expect(within(flow).queryByText('Lead time per week')).toBeNull();
    expect(within(flow).queryByText('Fix rounds')).toBeNull();
    expect(within(flow).queryAllByTestId('bar')).toHaveLength(0);
  });

  it('has no Flow section when the range has no flow', async () => {
    install(async (_c, { range }) => ({ ...stats(range), flow: undefined }));
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('region', { name: 'Flow' })).toBeNull();
  });

  it('a week without merges reads "No data" in its chart, never a zero', async () => {
    const weeks = [
      { start: '2026-11-02', merged: 2, leadMs: 4 * H, gated: 0, firstPass: 0 },
      { start: '2026-11-09', merged: 0, gated: 2, firstPass: 1 },
    ];
    install(async (_c, { range }) => ({
      ...stats(range),
      flow: { ...noFlow, shipped: 2, leadMs: { median: 4 * H, p90: 4 * H, n: 2, fromApproval: 2 }, gated: 2, firstPass: 1, rounds: [1, 1, 0, 0], weeks },
    }));
    render(<UsageScreen />);
    const flow = await screen.findByRole('region', { name: 'Flow' });
    const lead = within(flow).getByRole('table', { name: 'Median lead time' });
    expect(within(lead).getAllByRole('cell').map((c) => c.textContent)).toEqual(['4 h', 'No data']);
    const passed = within(flow).getByRole('table', { name: 'First-pass yield' });
    expect(within(passed).getAllByRole('cell').map((c) => c.textContent)).toEqual(['No data', '50%']);
    expect(within(flow).getAllByRole('img', { name: /: no data$/ })).toHaveLength(2);
    // No setup recorded in the range: no setup chart.
    expect(within(flow).queryByTestId('flow-setup')).toBeNull();
  });

  it('shows the time agents spent in setup per week next to the other flow charts', async () => {
    const M = 60_000;
    const weeks = [
      { start: '2026-11-02', merged: 1, leadMs: 4 * H, gated: 1, firstPass: 1, setup: { n: 3, medianMs: 6 * M, totalMs: 20 * M } },
      { start: '2026-11-09', merged: 0, gated: 0, firstPass: 0 },
    ];
    install(async (_c, { range }) => ({
      ...stats(range),
      flow: { ...noFlow, shipped: 1, leadMs: { median: 4 * H, p90: 4 * H, n: 1, fromApproval: 1 }, gated: 1, firstPass: 1, rounds: [1, 0, 0, 0], weeks },
    }));
    render(<UsageScreen />);
    const flow = await screen.findByRole('region', { name: 'Flow' });
    expect(within(flow).getByRole('heading', { name: 'Setup time per week' })).toBeTruthy();
    const setup = within(flow).getByRole('table', { name: 'Time agents spent in setup' });
    expect(within(setup).getAllByRole('cell').map((c) => c.textContent)).toEqual(['20m', 'No data']);
  });

  it('shows what gate batches cost per week: check runs per submission and the share that failed, and submit to checks done', async () => {
    const M = 60_000;
    const weeks = [
      // 2 batches: 7 submissions for 6 runs; 1 of the 2 failed.
      { start: '2026-11-02', merged: 1, leadMs: 4 * H, gated: 7, firstPass: 6, gateBatches: { batches: 2, submissions: 7, runs: 6, answered: 2, failed: 1 } },
      { start: '2026-11-09', merged: 0, gated: 1, firstPass: 1 },
      // Only a cancelled batch: runs but no submission, and nothing answered.
      { start: '2026-11-16', merged: 0, gated: 0, firstPass: 0, gateBatches: { batches: 1, submissions: 0, runs: 1, answered: 0, failed: 0 } },
    ];
    const gateBatches = { batches: 3, submissions: 7, runs: 7, answered: 2, failed: 1 };
    const checkedMs = { median: 12 * M, p90: 40 * M, n: 8 };
    install(async (_c, { range }) => ({
      ...stats(range),
      flow: {
        ...noFlow,
        shipped: 1,
        leadMs: { median: 4 * H, p90: 4 * H, n: 1, fromApproval: 1 },
        gated: 8,
        firstPass: 7,
        rounds: [7, 1, 0, 0],
        checkedMs,
        gateBatches,
        weeks,
        projects: [
          { ...noFlow, projectId: 'p1', name: 'alpha', shipped: 1, gated: 7, firstPass: 6, rounds: [6, 1, 0, 0], checkedMs, gateBatches },
          { ...noFlow, projectId: 'p2', name: 'beta', gated: 1, firstPass: 1, rounds: [1, 0, 0, 0] },
        ],
      },
    }));
    render(<UsageScreen />);
    const flow = await screen.findByRole('region', { name: 'Flow' });
    expect(within(within(flow).getByTestId('flow-batch-runs')).getByText('1.0')).toBeTruthy();
    expect(within(flow).getByText('7 runs for 7 submissions in 3 gate batches')).toBeTruthy();
    expect(within(within(flow).getByTestId('flow-batch-failed')).getByText('50%')).toBeTruthy();
    expect(within(within(flow).getByTestId('flow-checked')).getByText('12m')).toBeTruthy();
    const runs = within(flow).getByRole('table', { name: 'Check runs per submission in gate batches' });
    expect(within(runs).getAllByRole('cell').map((c) => c.textContent)).toEqual(['0.9', 'No data', 'No data']);
    const failed = within(flow).getByRole('table', { name: 'Gate batches that failed' });
    expect(within(failed).getAllByRole('cell').map((c) => c.textContent)).toEqual(['50%', 'No data', 'No data']);
    const byProject = within(flow).getByRole('table', { name: 'Flow per project' });
    expect(within(byProject).getByText('1.0 runs each · 1 of 2 failed')).toBeTruthy();
    expect(within(byProject).getByText('12m to checks done')).toBeTruthy();
  });
});

describe('BarChart', () => {
  const bars = [
    { key: 'a', label: 'Mon 1 Jan', value: 0 },
    { key: 'b', label: 'Tue 2 Jan', value: 5 },
  ];

  it('labels each bar and exposes a table for screen readers', () => {
    render(<BarChart bars={bars} name="Sessions" format={String} height={100} />);
    expect(screen.getByRole('img', { name: 'Tue 2 Jan: 5 sessions' })).toBeTruthy();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Mon 1 Jan' })).toBeTruthy();
  });

  it('shows a tooltip on hover and hides it on leave', () => {
    render(<BarChart bars={bars} name="Sessions" format={String} height={100} />);
    const bar = screen.getByRole('img', { name: 'Tue 2 Jan: 5 sessions' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(bar);
    expect(within(screen.getByRole('tooltip')).getByText('5')).toBeTruthy();
    fireEvent.mouseLeave(bar.parentElement!.parentElement!.parentElement!);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('draws an empty chart without throwing', () => {
    render(<BarChart bars={[{ key: 'a', label: 'x', value: 0 }]} name="Sessions" format={String} height={100} />);
    expect(screen.getAllByTestId('bar')).toHaveLength(1);
  });
});

describe('Per subscription', () => {
  const card = () => screen.findByRole('region', { name: 'Per subscription' });
  const subCalls = () => invoke.mock.calls.filter(([c]) => c === 'usage.subscriptions').map(([, input]) => input as SubsInput);

  beforeEach(() => vi.mocked(trackUsageSubscriptionChart).mockClear());

  it('loads usage.subscriptions for the screen range, and again when the range changes', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('usage.subscriptions', { range: '7d' }));
    await within(await card()).findByTestId('subscription-chart');

    fireEvent.click(within(group()).getByRole('radio', { name: '30 days' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('usage.subscriptions', { range: '30d' }));
  });

  it('refetches with the key or the window the person picks, keeping the previous chart dimmed', async () => {
    let release: () => void = () => {};
    install(
      async (_c, { range }) => stats(range),
      (input) => (input.key || input.window ? new Promise((r) => (release = () => r(subs(input)))) : Promise.resolve(subs(input))),
    );
    render(<UsageScreen />);
    await within(await card()).findByTestId('subscription-chart');
    const picker = within(await card()).getByRole('combobox', { name: 'Subscription' });
    expect([...(picker as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Personal', 'Work', 'Codex', 'Antigravity']);

    fireEvent.change(picker, { target: { value: 'claude:acc-work01' } });
    await waitFor(() => expect(subCalls().at(-1)).toEqual({ range: '7d', key: 'claude:acc-work01' }));
    // The previous chart stays, dimmed, until the answer arrives.
    expect(within(await card()).getByTestId('subscription-body').getAttribute('aria-busy')).toBe('true');
    expect(within(await card()).getByTestId('subscription-chart')).toBeTruthy();
    expect(trackUsageSubscriptionChart).toHaveBeenLastCalledWith('claude', 'seven_day', '7d');
    release();
    const region = await card();
    await waitFor(() => expect(within(region).getByTestId('subscription-body').getAttribute('aria-busy')).toBe('false'));

    const windowPicker = within(await card()).getByRole('combobox', { name: 'Plan window' });
    expect([...(windowPicker as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Weekly', '5-hour']);
    fireEvent.change(windowPicker, { target: { value: 'five_hour' } });
    await waitFor(() => expect(subCalls().at(-1)).toEqual({ range: '7d', key: 'claude:acc-work01', window: 'five_hour' }));
    expect(trackUsageSubscriptionChart).toHaveBeenLastCalledWith('claude', 'five_hour', '7d');
    release();
  });

  it('draws a total bar behind a cache-read bar per bucket, the cache-read bar never taller', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await within(await card()).findByTestId('subscription-chart');
    const data = subs({ range: '7d' });
    const buckets = within(await card()).getAllByTestId('subscription-bucket');
    expect(buckets).toHaveLength(data.buckets.length);
    for (const b of buckets) {
      const [first, second] = [...b.children];
      // SVG paints in document order: the total first (behind), the cache reads over it.
      expect(first!.getAttribute('data-testid')).toBe('subscription-total');
      expect(second!.getAttribute('data-testid')).toBe('subscription-cache');
      expect(Number(second!.getAttribute('height'))).toBeLessThanOrEqual(Number(first!.getAttribute('height')));
      expect(Number(second!.getAttribute('width'))).toBeLessThan(Number(first!.getAttribute('width')));
    }
    // Dashed average line, a reset tick, the legend and the footnote.
    expect(within(await card()).getByTestId('subscription-average').getAttribute('stroke-dasharray')).toBeTruthy();
    expect(within(await card()).getAllByTestId('subscription-reset')).toHaveLength(1);
    expect(within(within(await card()).getByTestId('subscription-legend')).getByText('Weekly quota burn per hour')).toBeTruthy();
    expect(within(await card()).getByTestId('subscription-footnote').textContent).toMatch(/^index: range average = 100; tokens [\d.]+M\/h, burn \d+\.\d{2}%\/h$/);
  });

  it('labels burn as x.xx%/h and tokens per hour at the bar foot', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await within(await card()).findByTestId('subscription-chart');
    const labels = within(await card()).getAllByTestId('subscription-burn-label');
    expect(labels.length).toBeGreaterThan(0);
    for (const l of labels) expect(l.textContent).toMatch(/^\d+\.\d{2}%\/h$/);
    for (const l of within(await card()).getAllByTestId('subscription-tokens-label')) expect(l.textContent).toMatch(/^[\d.]+[kMB]? tok\/h$/);
  });

  it('says Antigravity reports no quota and draws bars only', async () => {
    install(
      async (_c, { range }) => stats(range),
      async (input) => subs({ ...input, key: 'antigravity' }),
    );
    render(<UsageScreen />);
    expect(await within(await card()).findByText('Antigravity does not report its quota: tokens only')).toBeTruthy();
    expect(within(await card()).queryByTestId('subscription-burn')).toBeNull();
    expect(within(await card()).queryByRole('combobox', { name: 'Plan window' })).toBeNull();
    expect(within(await card()).queryByText('No quota readings in this range')).toBeNull();
  });

  it('says when a subscription has no quota readings in the range', async () => {
    install(
      async (_c, { range }) => stats(range),
      async (input) => {
        const u = subs(input);
        return { ...u, subscriptions: u.subscriptions.map((s) => ({ ...s, windows: [] })), window: undefined, buckets: u.buckets.map(({ burnPerHour: _b, ...b }) => b), averages: { tokensPerHour: u.averages.tokensPerHour, cacheReadPerHour: u.averages.cacheReadPerHour }, resets: [] };
      },
    );
    render(<UsageScreen />);
    expect(await within(await card()).findByText('No quota readings in this range')).toBeTruthy();
    expect(within(await card()).queryByRole('combobox', { name: 'Plan window' })).toBeNull();
    expect(within(await card()).queryByTestId('subscription-burn-dot')).toBeNull();
  });

  it('shows an empty state when the subscription has no tokens in the range', async () => {
    install(
      async (_c, { range }) => stats(range),
      async (input) => subs({ ...input, key: 'claude:acc-nobody1' }),
    );
    render(<UsageScreen />);
    expect(await within(await card()).findByText('No tokens on this subscription in this range')).toBeTruthy();
    expect(within(await card()).queryByTestId('subscription-chart')).toBeNull();
  });

  it('lists every bucket in a screen-reader table, and the 90-day limit in the year view', async () => {
    useRouter.setState({ route: { screen: 'usage', params: { range: '1y' } }, back: [], forward: [] });
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    const table = await within(await card()).findByTestId('subscription-table');
    const data = subs({ range: '1y' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual(data.buckets.map((b) => b.label));
    expect(table.parentElement!.className).toBe('sr-only');
    expect(within(await card()).getByTestId('subscription-footnote').textContent).toContain('Per-subscription history covers the last 90 days');
  });
});

describe('On a phone', () => {
  /** A phone's window: `usePhone` says yes. */
  const onPhone = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === PHONE_QUERY, addEventListener: () => {}, removeEventListener: () => {} }));
  /** jsdom lays nothing out: every box is 300px wide. */
  const layOut = (width = 300) =>
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width, right: width, height: 200, bottom: 200, toJSON: () => ({}) } as DOMRect);
  const open = async (range: UsageRange, answer: Parameters<typeof install>[0] = async (_c, input) => stats(input.range)) => {
    useRouter.setState({ route: { screen: 'usage', params: { range } }, back: [], forward: [] });
    install(answer);
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1 });
  };
  const days = Array.from({ length: 30 }, (_, i) => ({ key: `d${i}`, label: `Day ${i + 1}`, tick: i % 5 === 4 ? `${i + 1} Nov` : undefined, value: i * 10 }));
  const line = () => screen.getByTestId('chart-readout');

  beforeEach(onPhone);

  it('a tap near a bar shows its numbers in a line under the chart, and they stay until another tap', () => {
    layOut();
    render(<BarChart bars={days} name="Tokens" format={String} height={100} />);
    expect(line().textContent).toBe('Tap a bar for its numbers');
    const plot = screen.getAllByTestId('bar')[0]!.parentElement!;
    // 30 bars on 300px: 10px each.
    fireEvent.click(plot, { clientX: 124 });
    expect(line().textContent).toBe('120Day 13 · Tokens');
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseLeave(screen.getByTestId('bar-chart'));
    fireEvent.blur(screen.getAllByTestId('bar')[12]!);
    expect(line().textContent).toContain('Day 13');
    // Beside the chart: the nearest bar. Under it, on the labels, too.
    fireEvent.click(plot, { clientX: 500 });
    expect(line().textContent).toContain('Day 30');
    fireEvent.click(screen.getAllByTestId('bar-tick')[0]!.parentElement!, { clientX: -20 });
    expect(line().textContent).toContain('Day 1 ');
  });

  it('the arrows reach every day of a 30-day chart', () => {
    layOut();
    render(<BarChart bars={days} name="Tokens" format={String} height={100} />);
    fireEvent.click(screen.getAllByTestId('bar')[0]!, { clientX: 1 });
    const seen = [line().textContent];
    expect((screen.getByRole('button', { name: 'Previous bar' }) as HTMLButtonElement).disabled).toBe(true);
    const next = screen.getByRole('button', { name: 'Next bar' }) as HTMLButtonElement;
    while (!next.disabled) {
      fireEvent.click(next);
      seen.push(line().textContent);
    }
    expect(seen).toEqual(days.map((d) => `${d.value}${d.label} · Tokens`));
    fireEvent.click(screen.getByRole('button', { name: 'Previous bar' }));
    expect(line().textContent).toContain('Day 29');
  });

  it('draws the subscription chart for the width it has, with labels of 11px and fewer of them', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(310);
    layOut(310);
    await open('30d');
    const card = await screen.findByRole('region', { name: 'Per subscription' });
    const chart = await within(card).findByTestId('subscription-chart');
    expect(chart.getAttribute('viewBox')).toBe('0 0 310 200');
    const texts = [...chart.querySelectorAll('text')];
    for (const t of texts) expect(Number(t.getAttribute('font-size'))).toBeGreaterThanOrEqual(11);
    const names = subs({ range: '30d' }).buckets.map((b) => b.label);
    const shown = texts.filter((t) => names.includes(t.textContent!));
    expect(shown.length).toBeGreaterThan(1);
    expect(shown.length).toBeLessThan(10);

    const bucket = subs({ range: '30d' }).buckets[0]!;
    fireEvent.click(chart, { clientX: 34 });
    const numbers = within(card).getByTestId('chart-readout').textContent!;
    expect(numbers).toContain(`${bucket.label} · ${bucket.activeHours} active`);
    expect(numbers).toMatch(/tok\/h total.*tok\/h cache read/);
    expect(within(card).queryByRole('tooltip')).toBeNull();
  });

  it('By project is one block per project: name, tokens and share first', async () => {
    await open('7d');
    const s = stats('7d');
    const blocks = within(screen.getByRole('list', { name: 'Sessions and tokens per project' })).getAllByRole('listitem');
    expect(blocks).toHaveLength(s.projects.length);
    const p = s.projects[0]!;
    const share = `${Math.round((p.tokens / tokenSum(s.totals)) * 100)}%`;
    expect(blocks[0]!.textContent).toBe(`${p.name}Tokens: ${formatTokens(p.tokens)} tokensShare: ${share}Sessions: ${p.sessions} sessions`);
    expect(screen.queryByRole('table', { name: 'Sessions and tokens per project' })).toBeNull();
  });

  it("Flow's By project keeps every value, and a value without data keeps its name", async () => {
    await open('30d', async (_c, { range }) => {
      const s = stats(range);
      return { ...s, flow: { ...s.flow!, notBranch: 2, projects: s.flow!.projects.map((p, i) => ({ ...p, notBranch: i ? undefined : 2 })) } };
    });
    const [first, second] = within(screen.getByRole('list', { name: 'Flow per project' })).getAllByRole('listitem');
    for (const text of [/merged/, /5 h lead/, /first pass/, /flaky check/, /2 rounds/, /14m to checks done/, /runs each/]) expect(first!.textContent).toMatch(text);
    expect(second!.textContent).toContain('Not the branch’s: —');
    expect(within(second!).getByText('Not the branch’s:').className).not.toContain('sr-only');
  });
});

describe('Under a finger in a wide window', () => {
  it('has the line under the charts, and the wide drawing and tables', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === TOUCH_QUERY, addEventListener: () => {}, removeEventListener: () => {} }));
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    const chart = await screen.findByTestId('subscription-chart');
    expect(screen.getAllByTestId('chart-readout').length).toBeGreaterThan(1);
    expect(chart.getAttribute('viewBox')).toBe('0 0 1000 250');
    expect(screen.getByRole('table', { name: 'Sessions and tokens per project' })).toBeTruthy();
  });
});

describe('In a wide window with a mouse', () => {
  it('keeps the tooltips and tables: no line under a chart, no blocks', async () => {
    install(async (_c, { range }) => stats(range));
    render(<UsageScreen />);
    await screen.findByRole('heading', { level: 1 });
    await screen.findByTestId('subscription-chart');
    expect(screen.queryByTestId('chart-readout')).toBeNull();
    expect(screen.getByTestId('subscription-chart').getAttribute('viewBox')).toBe('0 0 1000 250');
    expect(screen.getByRole('table', { name: 'Sessions and tokens per project' })).toBeTruthy();
  });
});
