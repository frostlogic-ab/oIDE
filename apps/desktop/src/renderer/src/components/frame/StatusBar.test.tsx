// @vitest-environment jsdom
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { Settings, SetupState, TIP_IDS, type AccountUsage, type ChecksRun, type CliInfo, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { formatResetTime } from '../../lib/format';
import { agents, projects, settings as fxSettings } from '../../lib/mock/fixtures';
import { useAccounts } from '../../stores/accounts';
import { useAutopilot } from '../../stores/autopilot';
import { useLanding } from '../../stores/landing';
import { useSettings } from '../../stores/settings';
import { countAgents, useAgents } from '../../stores/agents';
import { useCli } from '../../stores/cli';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useVault } from '../../stores/vault';
import { useSetup } from '../../stores/setup';
import { useSpawnDock } from '../../stores/spawnDock';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { useTerminals } from '../../stores/terminals';
import { resetTips } from '../../stores/tips';
import { trackTipClosed } from '../../lib/telemetry';
import { StatusBar } from './StatusBar';
import { StatusSheet, useStatusNeeds } from './StatusSheet';

vi.mock('../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../lib/telemetry')>()), trackTipClosed: vi.fn() }));

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command !== 'settings.update') return null;
  const patch = (input as { patch: { agents: { notifications: { snoozedUntil: number } } } }).patch;
  const cur = useSettings.getState().settings!;
  return { ...cur, agents: { ...cur.agents, notifications: { ...cur.agents.notifications, ...patch.agents.notifications } } };
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

beforeEach(() => {
  invoke.mockClear();
  const two = agents.slice(0, 2).map((a) => structuredClone(a));
  useAgents.setState({ byId: Object.fromEntries(two.map((a) => [a.id, a])), order: two.map((a) => a.id), events: {}, loaded: true });
  useProjects.setState({ list: projects.slice(0, 1), loaded: true });
  // A stale summary from main: the bar must not use its counts.
  useCli.setState({ usage: { sessions: 6, worktrees: 6, subagentsActive: 6, projectsOpen: 3, tokensToday: 1_300_000 } });
  useSettings.setState({ settings: structuredClone(fxSettings) });
  useAccounts.setState({ usage: [] });
  useAutopilot.setState({ paused: false, boards: {} });
  useLanding.setState({ status: { paused: false, projects: [] } });
});

const HOUR = 3_600_000;
function withAccounts(labels: string[], usage: Array<Partial<AccountUsage>>) {
  const list = labels.slice(1).map((label, i) => ({ id: `acc-test0${i}`, label }));
  useSettings.setState({ settings: Settings.parse({ ...structuredClone(fxSettings), accounts: { defaultLabel: labels[0], list } }) });
  useAccounts.setState({
    usage: labels.map((label, i) => ({ accountId: i === 0 ? 'default' : list[i - 1]!.id, label, signedIn: 'yes', windows: [], tokensToday: 0, ...usage[i] }) as AccountUsage),
  });
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('StatusBar: the Setup tab and the Spawn tab together', () => {
  afterEach(() => {
    useSetup.setState({ state: null });
    useSpawnDock.setState({ docked: null });
    useVault.setState({ status: null });
    useVoiceSetup.setState({ status: null });
    useCli.setState({ info: null, detected: false });
  });

  it('shows both, Setup first and whole, each with its own ×', () => {
    useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, left: true }) });
    useVault.setState({ status: { state: 'none', runningSince: 1 } });
    useVoiceSetup.setState({ status: { available: true, stt: { installed: false }, tts: { installed: false } } as never });
    useCli.setState({ info: { found: true, inTestedRange: true, signedIn: 'yes', features: {} } as CliInfo, detected: true });
    const discard = vi.fn();
    useSpawnDock.setState({ docked: { label: 'Tidy up the storefront, its cart and the whole of the checkout', restore: vi.fn(), discard } });
    render(<StatusBar />);
    const setup = screen.getByRole('group', { name: 'Setup, not finished' });
    const spawn = screen.getByRole('group', { name: 'Minimized Spawn an agent' });
    // Agents and First project are done.
    expect(within(setup).getByRole('button', { name: 'Setup, 2 of 6 done' })).toBeTruthy();
    expect(setup.compareDocumentPosition(spawn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // On a narrow bar the draft's words give way, not the count.
    expect(setup.className).toContain('shrink-0');
    expect(spawn.className).not.toContain('shrink-0');
    fireEvent.click(within(spawn).getByRole('button', { name: 'Discard the minimized agent draft' }));
    expect(discard).toHaveBeenCalledOnce();
    expect(screen.getByRole('group', { name: 'Setup, not finished' })).toBeTruthy();
  });
});

describe('StatusBar', () => {
  it('Autopilot shows only while a board has it on: the board or the number of boards, running and queued, with Pause and Resume (ADR 0039)', async () => {
    render(<StatusBar />);
    expect(screen.queryByRole('group', { name: 'Autopilot' })).toBeNull();
    cleanup();
    const board = (id: string, enabled: boolean, running: number, eligible: number) => ({ boardId: id, title: `Board ${id}`, projectId: 'oide', enabled, running, eligible, waiting: 0, unapproved: 0, startsToday: 0 });
    useAutopilot.setState({ paused: false, boards: { a: board('a', true, 2, 3), b: board('b', true, 0, 1), c: board('c', false, 5, 5) } });
    invoke.mockImplementationOnce(async (command: string, input: unknown) => {
      expect(command).toBe('autopilot.pause');
      expect(input).toEqual({ paused: true });
      return { paused: true, boards: Object.values(useAutopilot.getState().boards) };
    });
    render(<StatusBar />);
    const group = screen.getByRole('group', { name: 'Autopilot' });
    // Several boards, nothing holds: the number of boards, and "queued" (not the board's "waiting").
    expect(screen.getByTestId('autopilot-status').textContent).toBe('Autopilot · 2 boards · 2 running · 4 queued');
    expect(group.textContent).not.toContain('waiting');
    expect(within(group).getByRole('button', { name: 'Pause Autopilot' }).title).toBe('Pauses every board');
    await act(async () => fireEvent.click(within(group).getByRole('button', { name: 'Pause Autopilot' })));
    expect(within(screen.getByRole('group', { name: 'Autopilot' })).getByRole('button', { name: 'Resume Autopilot' })).toBeTruthy();
    expect(screen.getByTestId('autopilot-status').textContent).toBe('Autopilot paused · 2 boards · 2 running');
    cleanup();
    // One board: named, almost as before.
    useAutopilot.setState({ paused: false, boards: { a: board('a', true, 1, 3) } });
    render(<StatusBar />);
    expect(screen.getByTestId('autopilot-status').textContent).toBe('Autopilot · Board a · 1 running · 3 queued');
  });

  it('several boards on with nothing holding: the popover lists every board by project, opens one, and Esc returns to the bar', async () => {
    useProjects.setState({ list: projects.slice(0, 2), loaded: true });
    const b = (id: string, projectId: string, extra: object = {}) => ({ boardId: id, title: `Board ${id}`, projectId, enabled: true, running: 0, eligible: 0, waiting: 0, unapproved: 0, startsToday: 0, ...extra });
    useAutopilot.setState({
      paused: false,
      boards: {
        a: b('a', 'oide', { running: 1, eligible: 2, next: 'c1', nextTitle: 'Fix the parser', queueName: 'Queue' }),
        b: b('b', 'oide', { holding: 'nothing_eligible' as const, unapproved: 2, waiting: 2, queueName: 'Queue' }),
        c: b('c', 'billing-api', { holding: 'usage_ceiling' as const, usage: 0.84, next: 'c9', nextTitle: 'Retry webhooks', eligible: 1 }),
      },
    });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    render(<StatusBar />);
    const trigger = screen.getByTestId('autopilot-status');
    // A per-board hold (plan usage) stays in the popover: the bar is not warn-coloured and names no reason.
    expect(trigger.textContent).toBe('Autopilot · 3 boards · 1 running · 3 queued');
    expect(trigger.className).not.toContain('text-warn');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    const pop = screen.getByRole('dialog', { name: 'Autopilot on for 3 boards' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(within(pop).getByRole('button', { name: 'Pause all boards' }).title).toBe('Pauses every board');
    const sections = within(pop).getAllByRole('region');
    expect(sections.map((r) => r.getAttribute('aria-labelledby') && within(r).getByRole('heading').textContent)).toEqual(['billing-api', 'oide']);
    const rows = within(pop).getAllByTestId('autopilot-board');
    // Held first in billing-api; in oide the running board before the idle one.
    expect(rows.map((r) => r.textContent)).toEqual([
      'Board c0 running · 1 queuedHolding: plan usage above 80%',
      'Board a1 running · 2 queuedNext: Fix the parser · starting',
      'Board b0 running · 0 queued2 cards are not approved by a person',
    ]);
    // Focus starts on Pause all boards; arrows move between the rows.
    expect(document.activeElement).toBe(within(pop).getByRole('button', { name: 'Pause all boards' }));
    fireEvent.keyDown(pop, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(pop, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(pop, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    // Clicking a board row opens that board.
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getAllByTestId('autopilot-board')[1]!);
    expect(useRouter.getState().route).toMatchObject({ screen: 'artifacts', params: { artifactId: 'a', open: true } });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('approved cards that waited too long: their count and reason in amber in the line and the popover, also while paused', () => {
    useProjects.setState({ list: projects.slice(0, 2), loaded: true });
    const b = (id: string, extra: object = {}) => ({ boardId: id, title: `Board ${id}`, projectId: 'oide', enabled: true, running: 0, eligible: 1, waiting: 0, unapproved: 0, startsToday: 0, next: 'c1', nextTitle: 'Fix the parser', ...extra });
    const paused = b('a', { holding: 'paused' as const, longWait: { cards: 6, reason: 'paused' as const, others: 2, since: 1 } });
    const text = '6 approved cards on Board a have waited more than 4 hours: 4 because Autopilot is paused, 2 for other reasons';
    useAutopilot.setState({ paused: true, boards: { a: paused } });
    render(<StatusBar />);
    const trigger = screen.getByTestId('autopilot-status');
    expect(trigger.textContent).toBe(`Autopilot · ${text}`);
    expect(trigger.className).toContain('text-warn');
    fireEvent.click(trigger);
    const row = within(screen.getByRole('dialog', { name: 'Autopilot paused for 1 board' })).getByTestId('autopilot-board');
    expect(within(row).getByText(text).className).toContain('text-warn');
    expect(row.getAttribute('aria-label')).toContain(text);

    // Not paused: the board with the most cards, with its own hold's number, and how many more boards have some.
    act(() =>
      useAutopilot.setState({
        paused: false,
        boards: { a: b('a', { longWait: { cards: 1, reason: 'no_slot' as const, since: 1 } }), c: b('c', { holding: 'usage_ceiling' as const, longWait: { cards: 3, reason: 'usage_ceiling' as const, since: 1 } }) },
      }),
    );
    expect(trigger.textContent).toBe('Autopilot · 3 approved cards on Board c have waited more than 4 hours: plan usage above 80% · 1 more board');
    expect(trigger.className).toContain('text-warn');
    const rows = within(screen.getByRole('dialog')).getAllByTestId('autopilot-board');
    expect(within(rows[1]!).getByText('1 approved card on Board a has waited more than 4 hours: waiting for a free slot')).toBeTruthy();
  });

  it('with an account pool the popover names the account of the next start, and a hold of the whole pool', () => {
    useProjects.setState({ list: projects.slice(0, 2), loaded: true });
    const b = (id: string, projectId: string, extra: object = {}) => ({ boardId: id, title: `Board ${id}`, projectId, enabled: true, running: 0, eligible: 1, waiting: 0, unapproved: 0, startsToday: 0, poolSize: 2, ...extra });
    useAutopilot.setState({
      paused: false,
      boards: {
        a: b('a', 'oide', { next: 'c1', nextTitle: 'Fix the parser', nextAccount: { provider: 'claude', label: 'Work' } }),
        c: b('c', 'billing-api', { holding: 'usage_ceiling' as const, usage: 0.84, next: 'c9', nextTitle: 'Retry webhooks' }),
      },
    });
    render(<StatusBar />);
    fireEvent.click(screen.getByTestId('autopilot-status'));
    const rows = within(screen.getByRole('dialog')).getAllByTestId('autopilot-board');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Board c0 running · 1 queuedHolding: every account Autopilot may use is at the usage ceiling (80%)',
      'Board a0 running · 1 queuedNext: Fix the parser · starting on Work (Claude Code)',
    ]);
  });

  it('one held project among two: the bar names the project; paused says paused', () => {
    useProjects.setState({ list: projects.slice(0, 2), loaded: true });
    const held = { boardId: 'a', title: 'Backlog', projectId: 'oide', enabled: true, running: 1, eligible: 2, waiting: 0, unapproved: 0, startsToday: 0, holding: 'main_failing' as const, mainFailing: 'Test' };
    const other = { boardId: 'b', title: 'Billing', projectId: 'billing-api', enabled: true, running: 0, eligible: 3, waiting: 0, unapproved: 0, startsToday: 0 };
    useAutopilot.setState({ paused: false, boards: { a: held, b: other } });
    render(<StatusBar />);
    const trigger = screen.getByTestId('autopilot-status');
    expect(trigger.textContent).toBe('Autopilot · oide: main fails Test');
    expect(trigger.className).toContain('text-warn');
    cleanup();
    useAutopilot.setState({ paused: true, boards: { a: held, b: other } });
    render(<StatusBar />);
    expect(screen.getByTestId('autopilot-status').textContent).toBe('Autopilot paused · 2 boards · 1 running');
  });

  it('two projects holding: "2 projects holding", and each Check main again acts only on its own project', async () => {
    useProjects.setState({ list: projects.slice(0, 2), loaded: true });
    const hold = (id: string, projectId: string, check: string) => ({ boardId: id, title: `Board ${id}`, projectId, enabled: true, running: 1, eligible: 2, waiting: 0, unapproved: 0, startsToday: 0, holding: 'main_failing' as const, mainFailing: check });
    const boards = { a: hold('a', 'oide', 'Build'), b: hold('b', 'billing-api', 'Test') };
    useAutopilot.setState({ paused: false, boards });
    let done: (v: unknown) => void = () => {};
    invoke.mockImplementationOnce(async (command: string) => {
      expect(command).toBe('autopilot.checkMain');
      return new Promise((r) => (done = r));
    });
    render(<StatusBar />);
    const trigger = screen.getByTestId('autopilot-status');
    expect(trigger.textContent).toBe('Autopilot · 2 projects holding · 2 running · 4 queued');
    fireEvent.click(trigger);
    const pop = screen.getByRole('dialog');
    const holds = within(pop).getAllByTestId('autopilot-hold');
    expect(holds.map((h) => h.textContent?.split('Check main')[0])).toEqual(['main fails Test', 'main fails Build']);
    expect(holds[1]!.textContent).toContain("Main fails Build, one of the project's checks.");
    await act(async () => fireEvent.click(within(pop).getByRole('button', { name: 'Check main of oide again' })));
    expect(invoke).toHaveBeenLastCalledWith('autopilot.checkMain', { boardId: 'a' });
    // Only that project's button says it is checking.
    const busy = within(pop).getByRole('button', { name: 'Checking main of oide…' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect((within(pop).getByRole('button', { name: 'Check main of billing-api again' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => done({ status: { paused: false, boards: [{ ...boards.a, holding: undefined, mainFailing: undefined }, boards.b] }, outcome: { state: 'passing', sha: 'abc1234def' } }));
    expect(screen.getByTestId('autopilot-status').textContent).toBe('Autopilot · billing-api: main fails Test');
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: /Check main of oide/ })).toBeNull();
  });

  it('two boards of one held project: one hold row for the project, "(2 boards)", and Open fixer opens the fixer agent', () => {
    const fix = { state: 'fixing' as const, cardId: 'c1', agentId: 'agt-fix', agentTitle: 'Fix main: Build fails on 9f5b307' };
    const hold = (id: string) => ({ boardId: id, title: `Board ${id}`, projectId: 'oide', enabled: true, running: 0, eligible: 1, waiting: 0, unapproved: 0, startsToday: 0, holding: 'main_failing' as const, mainFailing: 'Build', mainFix: fix });
    useAutopilot.setState({ paused: false, boards: { a: hold('a'), b: hold('b') } });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    render(<StatusBar />);
    expect(screen.getByTestId('autopilot-status').textContent).toBe('Autopilot · oide: main fails Build (2 boards) · fixing (Fix main: Build fails on 9f5b307)');
    fireEvent.click(screen.getByTestId('autopilot-status'));
    const pop = screen.getByRole('dialog');
    expect(within(pop).getAllByTestId('autopilot-hold')).toHaveLength(1);
    expect(within(pop).getAllByTestId('autopilot-board')).toHaveLength(2);
    fireEvent.click(within(pop).getByRole('button', { name: 'Open the agent fixing main of oide' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'agt-fix' } });
    cleanup();
    // The fix waits for the person: no agent link.
    useAutopilot.setState({ paused: false, boards: { a: { ...hold('a'), mainFix: { state: 'waiting_person' as const, cardId: 'c1' } } } });
    render(<StatusBar />);
    expect(screen.getByTestId('autopilot-status').textContent).toBe('Autopilot · oide: main fails Build · fix waiting for you');
    fireEvent.click(screen.getByTestId('autopilot-status'));
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: /Open the agent/ })).toBeNull();
  });

  it('Landing shows only while a project merges Verified work locally: the step, who waits, a hold, and Pause (ADR 0038)', async () => {
    render(<StatusBar />);
    expect(screen.queryByRole('group', { name: 'Landing' })).toBeNull();
    cleanup();
    const [a, b] = Object.keys(useAgents.getState().byId);
    const title = useAgents.getState().byId[a!]!.title;
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: true, current: { agentId: a!, step: 'checking' }, queued: [b!] }] } });
    invoke.mockImplementationOnce(async (command: string, input: unknown) => {
      expect(command).toBe('landing.pause');
      expect(input).toEqual({ paused: true });
      return { paused: true, projects: [{ projectId: 'p1', push: true, queued: [b!], holding: 'paused' }] };
    });
    render(<StatusBar />);
    const group = screen.getByRole('group', { name: 'Landing' });
    expect(group.textContent).toContain(`Landing · checking ${title} with main · 1 waiting`);
    await act(async () => fireEvent.click(within(group).getByRole('button', { name: 'Pause landing' })));
    const paused = screen.getByRole('group', { name: 'Landing' });
    expect(paused.textContent).toContain('Landing paused · 1 waiting');
    expect(within(paused).getByRole('button', { name: 'Resume landing' })).toBeTruthy();
    cleanup();
    // Several Verified changes checked together: how many, whatever the bar's width.
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: true, current: { agentId: 'x1', step: 'batch-checking' }, batch: ['x1', 'x2', 'x3'], queued: [a!, b!] }] } });
    render(<StatusBar />);
    expect(screen.getByTestId('landing-status').textContent).toBe('Landing · checking 3 together · 2 waiting');
    cleanup();
    // The queue waits on the gate checking one again with main merged in: who, and since when.
    const since = new Date(2026, 11, 14, 22, 0).getTime();
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: true, current: { agentId: a!, step: 'checking', since }, queued: [b!] }] } });
    render(<StatusBar />);
    const [fullLine, shortLine] = [...screen.getByTestId('landing-status').children] as HTMLElement[];
    expect(fullLine!.textContent).toBe(`Landing: checking ${title} with main merged in (since ${formatResetTime(since)}) · 1 waiting`);
    expect(shortLine!.textContent).toBe(`Landing: checking (since ${formatResetTime(since)}) · 1 waiting`);
    cleanup();
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: false, queued: [a!, b!], holding: 'main_dirty', holdingDetail: { operation: 'merge', files: ['a.ts'] } }] } });
    render(<StatusBar />);
    expect(screen.getByTestId('landing-status').textContent).toBe('Landing · 2 waiting · a merge is unfinished in the project folder, with conflicts in a.ts: finish or abort it');
    cleanup();
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: false, queued: [a!, b!], holding: 'main_not_base', holdingDetail: { branch: 'develop' } }] } });
    render(<StatusBar />);
    expect(screen.getByTestId('landing-status').textContent).toBe('Landing · 2 waiting · the branch develop does not exist on this computer');
  });

  it('Landing: a missing git identity with both commands in full, then a waiting retry and stopped work with the last error', () => {
    const [a, b] = Object.keys(useAgents.getState().byId);
    const title = (id: string) => useAgents.getState().byId[id]!.title;
    const tip = () => {
      const line = screen.getByTestId('landing-status');
      fireEvent.focus(line);
      return document.getElementById(line.getAttribute('aria-describedby')!)!;
    };
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: false, queued: [a!, b!], holding: 'no_identity', holdingSince: 1 }] } });
    render(<StatusBar />);
    expect(screen.getByTestId('landing-status').textContent).toBe('Landing · 2 waiting · git has no name and email for its merge commits: set user.name and user.email');
    expect(tip().textContent).toContain('on the computer oIDE runs on, as the user oIDE runs as');
    expect([...tip().querySelectorAll('code')].map((c) => c.textContent)).toEqual(['git config --global user.name "Your Name"', 'git config --global user.email you@example.com']);
    cleanup();

    const nextAt = Date.now() + 10 * 60_000;
    const retry = `Try 1 of 3 failed: index.lock exists. Next try ${formatResetTime(nextAt)}, or when main moves`;
    const retrying = [{ agentId: a!, error: 'index.lock exists', tries: 1, maxTries: 3, nextAt }];
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: false, queued: [], retrying }] } });
    render(<StatusBar />);
    expect([...screen.getByTestId('landing-status').children].map((c) => c.textContent)).toEqual([`Landing · 0 waiting · ${title(a!)}: ${retry}`, `Landing · 0 waiting · ${retry}`]);
    cleanup();

    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: false, queued: [], retrying, stopped: [{ agentId: b!, why: 'tries', error: 'EBUSY', tries: 3 }] }] } });
    render(<StatusBar />);
    const stopped = `${title(b!)}: oIDE stopped after 3 tries: EBUSY. Merge it from Review`;
    expect(screen.getByTestId('landing-status').children[0]!.textContent).toBe(`Landing · 0 waiting · ${stopped} (and 1 more)`);
    expect(tip().textContent).toContain(stopped);
    expect(tip().textContent).toContain(`${title(a!)}: ${retry}`);
  });

  it('Checks shows only while a gate batch runs: how many together, and how many runs wait (ADR 0050)', () => {
    const before = useAgents.getState().byId;
    const [a] = Object.values(before);
    const run = (checksRun: Partial<ChecksRun>, id: string) => ({ ...a!, id, checksRun: { state: 'queued', trigger: 'submit', startedAt: 1, checks: [], ...checksRun } as ChecksRun });
    const queued = [run({}, 'q1'), run({}, 'q2')];
    useAgents.setState({ byId: Object.fromEntries(queued.map((x) => [x.id, x])) });
    render(<StatusBar />);
    expect(screen.queryByTestId('gate-batch-status')).toBeNull();
    const ids = ['g1', 'g2', 'g3'];
    act(() => useAgents.setState({ byId: Object.fromEntries([...queued, ...ids.map((id) => run({ state: 'running', together: ids }, id))].map((x) => [x.id, x])) }));
    expect(screen.getByTestId('gate-batch-status').textContent).toBe('Checks · 3 together · 2 waiting');
    act(() => useAgents.setState({ byId: before }));
    expect(screen.queryByTestId('gate-batch-status')).toBeNull();
  });

  describe('status.autopilot tip', () => {
    const board = { boardId: 'a', title: 'Backlog', projectId: 'oide', enabled: true, running: 1, eligible: 2, waiting: 0, unapproved: 0, startsToday: 0 };
    const base = invoke.getMockImplementation()!;
    afterEach(() => void invoke.mockImplementation(base));
    beforeEach(() => {
      resetTips();
      vi.mocked(trackTipClosed).mockClear();
      useSettings.setState({ settings: Settings.parse({ ...structuredClone(fxSettings), ui: { ...fxSettings.ui, tipsSeen: TIP_IDS.filter((t) => t !== 'status.autopilot') } }) });
    });

    it('points at Pause once the status bar shows Autopilot; pressing Pause closes it (acted) and pauses', async () => {
      useAutopilot.setState({ paused: false, boards: { a: board } });
      const pauses: unknown[] = [];
      invoke.mockImplementation(async (command: string, input: unknown) => {
        if (command !== 'autopilot.pause') return base(command, input);
        pauses.push(input);
        return { paused: true, boards: [board] };
      });
      render(<StatusBar />);
      const tip = await screen.findByRole('dialog', { name: 'Stop Autopilot any time' }, { timeout: 3000 });
      expect(tip.textContent).toContain('Pause stops every Autopilot start at once. Agents already running keep going.');
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pause Autopilot' })));
      expect(screen.queryByRole('dialog', { name: 'Stop Autopilot any time' })).toBeNull();
      expect(trackTipClosed).toHaveBeenCalledWith('status.autopilot', 'acted');
      expect(screen.getByRole('button', { name: 'Resume Autopilot' })).toBeTruthy();
      expect(useAutopilot.getState().paused).toBe(true);
      expect(pauses).toEqual([{ paused: true }]);
    });

    it('stays away while no board has Autopilot on, and while it is paused', async () => {
      useAutopilot.setState({ paused: false, boards: { a: { ...board, enabled: false } } });
      render(<StatusBar />);
      await act(() => new Promise((r) => setTimeout(r, 900)));
      expect(screen.queryByRole('dialog', { name: 'Stop Autopilot any time' })).toBeNull();
      act(() => useAutopilot.setState({ paused: true, boards: { a: board } }));
      expect(screen.getByRole('button', { name: 'Resume Autopilot' })).toBeTruthy();
      await act(() => new Promise((r) => setTimeout(r, 900)));
      expect(screen.queryByRole('dialog', { name: 'Stop Autopilot any time' })).toBeNull();
    });
  });

  it('counts sessions, subagents and projects from the live stores (same as the header), tokens from usage', () => {
    render(<StatusBar />);
    const list = Object.values(useAgents.getState().byId);
    const subs = countAgents(list).subagentsActive;
    expect(screen.getByTestId('status-counts').textContent).toBe(`2 sessions · 2 worktrees · ${subs} ${subs === 1 ? 'subagent' : 'subagents'} active`);
    expect(screen.getByText('1 project open')).toBeTruthy();
    expect(screen.getByText('1.3M')).toBeTruthy();
  });

  it('opens the Usage screen when "Tokens today" is clicked', () => {
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: /Tokens today/ }));
    expect(useRouter.getState().route.screen).toBe('usage');
    // Back returns to where the user was.
    expect(useRouter.getState().back.at(-1)?.screen).toBe('wall');
  });

  it('shows one chip per account with two accounts, each with its own meter or a dash', () => {
    const now = Date.now();
    withAccounts(['Personal', 'Work'], [{ windows: [{ window: 'five_hour', status: 'allowed', utilization: 0.42, resetsAt: now + HOUR, seenAt: now }] }, {}]);
    render(<StatusBar />);
    expect(screen.getByRole('button', { name: 'Personal: Session plan usage 42%' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Work: no plan usage reported yet' })).toBeTruthy();
  });

  it('shows the session and the week of an account, and lists each reset time in the tooltip', () => {
    const now = Date.now();
    withAccounts(['Personal', 'Work'], [
      {
        windows: [
          { window: 'five_hour', status: 'allowed', utilization: 0.01, resetsAt: now + 2 * HOUR, seenAt: now },
          { window: 'seven_day', status: 'allowed', utilization: 0.3, resetsAt: now + 72 * HOUR, seenAt: now },
          { window: 'seven_day_overage_included', status: 'allowed', utilization: 0.2, resetsAt: now + 72 * HOUR, seenAt: now },
        ],
      },
      {},
    ]);
    render(<StatusBar />);
    const chip = screen.getByRole('button', { name: 'Personal: Session plan usage 1%, Week plan usage 30%' });
    expect(chip.textContent).toBe('PersonalSession1%Week30%');
    // The tooltip is portalled out of the status bar (which clips its overflow), one line per window.
    const tip = document.getElementById(chip.getAttribute('aria-describedby')!)!;
    expect(tip.parentElement).toBe(document.body);
    const lines = [...tip.children].map((l) => l.textContent);
    expect(lines[0]).toMatch(/^Session limit: 1% · resets .+ \(in (1 h 59 min|2 h)\)$/);
    expect(lines[1]).toMatch(/^Weekly limit: 30% · resets .+, .+ \(in (2 d 23 h|3 d)\)$/);
    expect(lines[2]).toMatch(/^Weekly limit \(overage included\): 20% · resets /);
    fireEvent.pointerEnter(chip.parentElement!);
    expect(tip.className).not.toContain('hidden');
  });

  it('shows the session and week meters with one account, from the default account', () => {
    const now = Date.now();
    useAccounts.setState({
      usage: [
        {
          accountId: 'default',
          label: 'Default',
          signedIn: 'yes',
          windows: [
            { window: 'seven_day', status: 'allowed', utilization: 0.3, resetsAt: now + 72 * HOUR, seenAt: now },
            { window: 'five_hour', status: 'allowed', utilization: 0.42, resetsAt: now + HOUR, seenAt: now },
          ],
          tokensToday: 0,
        },
      ],
    });
    render(<StatusBar />);
    const meter = screen.getByRole('button', { name: 'Session plan usage 42%, Week plan usage 30%' });
    expect(meter.textContent).toBe('Session42%Week30%');
  });

  it('marks a rate-limited account, and hides a percentage whose window already reset', () => {
    const now = Date.now();
    withAccounts(['Personal', 'Work'], [{ windows: [{ window: 'five_hour', status: 'allowed', utilization: 0.9, resetsAt: now - 1000, seenAt: now - 5 * HOUR }] }, { rateLimitedUntil: now + HOUR }]);
    render(<StatusBar />);
    expect(screen.getByRole('button', { name: 'Personal: no plan usage reported yet' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Work: rate limited, resets/ })).toBeTruthy();
  });

  it('collapses three or more accounts into one button with a popover listing each', () => {
    const now = Date.now();
    const w = (u: number) => ({ windows: [{ window: 'five_hour', status: 'allowed', utilization: u, resetsAt: now + HOUR, seenAt: now }] });
    withAccounts(['Personal', 'Work', 'Client'], [w(0.2), w(0.78), { signedIn: 'no' }]);
    render(<StatusBar />);
    const btn = screen.getByRole('button', { name: 'Plan usage of 3 accounts' });
    expect(btn.textContent).toContain('Work 78%');
    fireEvent.click(btn);
    const dialog = screen.getByRole('dialog', { name: 'Plan usage per account' });
    expect(dialog.textContent).toContain('Personal');
    expect(dialog.textContent).toContain('Not signed in');
  });

  it('keeps the single meter when there is only one account', () => {
    useAccounts.setState({ usage: [{ accountId: 'default', label: 'Default', signedIn: 'yes', windows: [], tokensToday: 0 }] });
    render(<StatusBar />);
    expect(screen.queryByRole('button', { name: /^Default:/ })).toBeNull();
  });

  it('has no "Tokens today" button before the usage summary arrives', () => {
    useCli.setState({ usage: null });
    render(<StatusBar />);
    expect(screen.queryByRole('button', { name: /Tokens today/ })).toBeNull();
  });
});

describe('StatusBar notifications (Do not disturb)', () => {
  const HOUR_MS = 3_600_000;
  const setSnooze = (snoozedUntil: number) =>
    useSettings.setState({ settings: { ...fxSettings, agents: { ...fxSettings.agents, notifications: { ...fxSettings.agents.notifications, snoozedUntil } } } });
  const savedUntil = () => invoke.mock.calls.filter(([c]) => c === 'settings.update').map(([, i]) => (i as { patch: { agents: { notifications: { snoozedUntil: number } } } }).patch.agents.notifications.snoozedUntil);

  it('has a Notifications bell that offers 1 hour, 4 hours and until tomorrow', () => {
    render(<StatusBar />);
    const bell = screen.getByRole('button', { name: 'Notifications' });
    expect(bell.getAttribute('title')).toBe('Notifications');
    fireEvent.click(bell);
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Pause notifications for 1 hour',
      'Pause notifications for 4 hours',
      'Pause notifications until tomorrow',
    ]);
  });

  it('saves the end of a 1 hour pause in the settings', async () => {
    render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    const before = Date.now();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pause notifications for 1 hour' }));
    });
    const [until] = savedUntil();
    expect(until).toBeGreaterThanOrEqual(before + HOUR_MS);
    expect(until).toBeLessThanOrEqual(Date.now() + HOUR_MS);
    // The settings broadcast turns the bell into the paused one.
    expect(useSettings.getState().settings!.agents.notifications.snoozedUntil).toBe(until);
  });

  it('saves the next 08:00 for "until tomorrow"', async () => {
    render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pause notifications until tomorrow' }));
    });
    const d = new Date(savedUntil()[0]!);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 8, 0]);
  });

  it('while paused: amber crossed-out bell, tooltip with the time, Resume and the paused-until line', async () => {
    const until = Date.now() + 2 * HOUR_MS;
    setSnooze(until);
    render(<StatusBar />);
    // The accessible name says it is paused, not only the tooltip and the icon.
    expect(screen.queryByRole('button', { name: 'Notifications' })).toBeNull();
    const bell = screen.getByRole('button', { name: /^Notifications paused until / });
    expect(bell.getAttribute('title')).toMatch(/^Notifications paused until /);
    expect(bell.className).toContain('text-warn');
    fireEvent.click(bell);
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Resume notifications', expect.stringMatching(/^Paused until /)]);
    expect((within(menu).getByRole('menuitem', { name: /^Paused until / }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Resume notifications' }));
    });
    expect(savedUntil()).toEqual([0]);
  });

  describe('with the orchestrator on', () => {
    const turnOn = (snoozedUntil: number) => {
      setSnooze(snoozedUntil);
      const s = useSettings.getState().settings!;
      useSettings.setState({ settings: { ...s, orchestrator: { ...s.orchestrator, enabled: true } } });
    };

    it('says under the choices that a pause also silences the orchestrator; 1 hour saves the same end', async () => {
      turnOn(0);
      render(<StatusBar />);
      fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
      const items = within(screen.getByRole('menu')).getAllByRole('menuitem') as HTMLButtonElement[];
      expect(items.map((i) => [i.textContent, i.disabled])).toEqual([
        ['Pause notifications for 1 hour', false],
        ['Pause notifications for 4 hours', false],
        ['Pause notifications until tomorrow', false],
        ['Also silences the orchestrator', true],
      ]);
      const before = Date.now();
      await act(async () => {
        fireEvent.click(items[0]!);
      });
      expect(savedUntil()).toHaveLength(1);
      expect(savedUntil()[0]).toBeGreaterThanOrEqual(before + HOUR_MS);
      expect(savedUntil()[0]).toBeLessThanOrEqual(Date.now() + HOUR_MS);
    });

    it('while paused, names pop-ups and voice with the end time; the bell keeps its name and Resume saves 0', async () => {
      const until = Date.now() + 2 * HOUR_MS;
      turnOn(until);
      render(<StatusBar />);
      fireEvent.click(screen.getByRole('button', { name: `Notifications paused until ${formatResetTime(until)}` }));
      const items = within(screen.getByRole('menu')).getAllByRole('menuitem') as HTMLButtonElement[];
      expect(items.map((i) => [i.textContent, i.disabled])).toEqual([
        ['Resume notifications', false],
        [`Pop-ups and orchestrator voice paused until ${formatResetTime(until)}`, true],
      ]);
      await act(async () => {
        fireEvent.click(items[0]!);
      });
      expect(savedUntil()).toEqual([0]);
    });
  });

  it('goes back to the normal bell when the pause ends', () => {
    vi.useFakeTimers();
    setSnooze(Date.now() + 60_000);
    render(<StatusBar />);
    expect(screen.getByRole('button', { name: /^Notifications paused until / }).getAttribute('title')).toMatch(/paused/);
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(screen.getByRole('button', { name: 'Notifications' }).getAttribute('title')).toBe('Notifications');
  });
});

describe('StatusBar: Antigravity (ADR 0030)', () => {
  const agyInfo = (over: Partial<CliInfo> = {}): CliInfo => ({ provider: 'antigravity', found: true, version: '1.5.20', inTestedRange: true, signedIn: 'yes', features: {}, ...over });
  afterEach(() => useAgy.setState({ info: null, detected: false }));

  it('shows agy connected in the Agent CLIs chip, with its version and plan in the popover', () => {
    useAgy.setState({ info: agyInfo({ planName: 'Antigravity Starter Quota' }), detected: true });
    render(<StatusBar />);
    const chip = screen.getByTestId('cli-status');
    expect(chip.textContent).toBe('2 CLIs');
    fireEvent.click(chip);
    const row = within(screen.getByRole('dialog', { name: 'Agent CLIs' })).getAllByTestId('cli-row')[1]!;
    expect(row.textContent).toBe('Antigravity1.5.20Connected · Antigravity Starter QuotaSettings');
  });

  it('shows a used-up quota and when it resets, from main or from a rate-limited Antigravity agent', () => {
    const until = Date.now() + 165 * 3_600_000;
    useAgy.setState({ info: agyInfo({ rateLimitedUntil: until }), detected: true });
    const { unmount } = render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: /^Antigravity quota used up · resets in 6 d/ }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'antigravity' } });
    unmount();
    // An Antigravity agent waiting on the quota is not Claude Code's plan limit: the generic notice stays off.
    useCli.setState({ usage: { sessions: 1, worktrees: 1, subagentsActive: 0, projectsOpen: 1, tokensToday: 0 } });
    const a = Object.values(useAgents.getState().byId)[0]!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, [a.id]: { ...a, provider: 'antigravity', status: 'rate-limited', rateLimitResetAt: Date.now() + 2 * 3_600_000 } } });
    render(<StatusBar />);
    expect(screen.queryByRole('button', { name: /^Rate limited/ })).toBeNull();
  });

  it('follows main only: a quota that reset, or that a turn cleared, shows connected again', () => {
    useAgy.setState({ info: agyInfo({ rateLimitedUntil: Date.now() - 1000 }), detected: true });
    const { unmount } = render(<StatusBar />);
    expect(screen.queryByRole('button', { name: /^Antigravity quota/ })).toBeNull();
    expect(screen.getByTestId('cli-status').textContent).toBe('2 CLIs');
    unmount();
    // An agent still marked rate-limited does not keep the chip amber once main cleared the quota.
    const a = Object.values(useAgents.getState().byId)[0]!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, [a.id]: { ...a, provider: 'antigravity', status: 'rate-limited', rateLimitResetAt: Date.now() + 3_600_000 } } });
    useAgy.setState({ info: agyInfo(), detected: true });
    render(<StatusBar />);
    expect(screen.queryByRole('button', { name: /^Antigravity quota/ })).toBeNull();
    fireEvent.click(screen.getByTestId('cli-status'));
    expect(within(screen.getByRole('dialog', { name: 'Agent CLIs' })).getAllByTestId('cli-row')[1]!.textContent).toContain('Connected');
  });
});

describe('StatusBar: Codex (ADR 0040)', () => {
  const codexInfo = (over: Partial<CliInfo> = {}): CliInfo => ({ provider: 'codex', found: true, version: '0.172.0', inTestedRange: true, signedIn: 'yes', features: {}, ...over });
  afterEach(() => useCodex.setState({ info: null, detected: false }));
  const tip = (el: HTMLElement) => document.getElementById(el.getAttribute('aria-describedby')!)!.textContent;

  it('shows a meter for the Codex window closest to its limit, with every window and its reset on hover', () => {
    const resets = Date.now() + 3 * HOUR;
    useCodex.setState({ info: codexInfo({ planName: 'plus', usage: [{ usedPercent: 6.4, windowMinutes: 300, resetsAt: resets }, { usedPercent: 71, windowMinutes: 10080 }] }), detected: true });
    render(<StatusBar />);
    expect(screen.getByTestId('cli-status').textContent).toBe('2 CLIs');
    const meter = screen.getByRole('button', { name: 'Codex plan usage: 7 days 71%' });
    expect(meter.textContent).toBe('Codex7d71%');
    expect(within(screen.getByRole('group', { name: 'Usage' })).getByRole('button', { name: /^Codex plan usage/ })).toBe(meter);
    expect(tip(meter)).toMatch(/^Codex plan: plus5 hours: 6% used · resets .+\(in 3 h\)7 days: 71% used/);
    fireEvent.click(meter);
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'codex' } });
  });

  it('shows no meter before Codex reported usage, once every window reset, or when signed out', () => {
    useCodex.setState({ info: codexInfo(), detected: true });
    const { unmount } = render(<StatusBar />);
    expect(screen.queryByRole('button', { name: /^Codex plan usage/ })).toBeNull();
    unmount();
    useCodex.setState({ info: codexInfo({ usage: [{ usedPercent: 40, windowMinutes: 300, resetsAt: Date.now() - 1000 }] }), detected: true });
    const second = render(<StatusBar />);
    expect(screen.queryByRole('button', { name: /^Codex plan usage/ })).toBeNull();
    second.unmount();
    useCodex.setState({ info: codexInfo({ signedIn: 'no', usage: [{ usedPercent: 40, windowMinutes: 300 }] }), detected: true });
    render(<StatusBar />);
    expect(screen.getByRole('button', { name: 'Sign in to Codex' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Codex plan usage/ })).toBeNull();
  });
});

describe('StatusBar: one Agent CLIs chip, and what gives way on a narrow bar', () => {
  const claude = (over: Partial<CliInfo> = {}): CliInfo => ({ found: true, version: '2.1.325', inTestedRange: true, signedIn: 'yes', features: {}, ...over });
  const agy = (over: Partial<CliInfo> = {}): CliInfo => ({ provider: 'antigravity', found: true, version: '1.5.20', inTestedRange: true, signedIn: 'yes', features: {}, ...over });
  const codex = (over: Partial<CliInfo> = {}): CliInfo => ({ provider: 'codex', found: true, version: '0.172.0', inTestedRange: true, signedIn: 'yes', features: {}, planName: 'plus', ...over });
  const openSignIn = vi.fn((..._args: unknown[]) => 'term-signin');
  const realOpenSignIn = useTerminals.getState().openSignIn;
  beforeEach(() => {
    openSignIn.mockClear();
    useTerminals.setState({ openSignIn: openSignIn as unknown as typeof realOpenSignIn });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  });
  afterEach(() => {
    useTerminals.setState({ openSignIn: realOpenSignIn });
    useCli.setState({ info: null, detected: false });
    useAgy.setState({ info: null, detected: false });
    useCodex.setState({ info: null, detected: false });
  });
  const warnChips = () => within(screen.getByRole('group', { name: 'Agent CLIs' })).getAllByRole('button').filter((b) => b.dataset.testid !== 'cli-status');

  it('shows the three connected CLIs as one "3 CLIs" chip whose popover lists each one with its version and state, and opens its Settings', () => {
    useCli.setState({ info: claude(), detected: true });
    useAgy.setState({ info: agy(), detected: true });
    useCodex.setState({ info: codex(), detected: true });
    render(<StatusBar />);
    const chip = screen.getByTestId('cli-status');
    expect(chip.textContent).toBe('3 CLIs');
    expect(warnChips()).toEqual([]);
    expect(screen.queryByText(/CLI connected/)).toBeNull();
    // Hover and focus: each CLI's state.
    expect(document.getElementById(chip.getAttribute('aria-describedby')!)!.textContent).toBe(
      'Claude Code: connectedAntigravity: connectedCodex: connectedClick for versions and settings.',
    );
    for (const [i, name, section] of [
      [0, 'Claude Code', 'cli'],
      [1, 'Antigravity', 'antigravity'],
      [2, 'Codex', 'codex'],
    ] as const) {
      fireEvent.click(chip);
      expect(chip.getAttribute('aria-expanded')).toBe('true');
      const pop = screen.getByRole('dialog', { name: 'Agent CLIs' });
      const rows = within(pop).getAllByTestId('cli-row');
      expect(rows.map((r) => r.textContent)).toEqual([
        'Claude Code2.1.325ConnectedSettings',
        'Antigravity1.5.20ConnectedSettings',
        'Codex0.172.0Connected · Plan: plusSettings',
      ]);
      fireEvent.click(within(rows[i]!).getByRole('button', { name: `Open Settings › ${name}` }));
      expect(screen.queryByRole('dialog', { name: 'Agent CLIs' })).toBeNull();
      expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section } });
    }
    // Keyboard: focus starts on the first control, Esc closes back to the chip.
    fireEvent.click(chip);
    const pop = screen.getByRole('dialog', { name: 'Agent CLIs' });
    expect(document.activeElement).toBe(within(pop).getByRole('button', { name: 'Open Settings › Claude Code' }));
    fireEvent.keyDown(pop, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(within(pop).getByRole('button', { name: 'Open Settings › Antigravity' }));
    fireEvent.keyDown(pop, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it('names the CLI when only Claude Code is installed', () => {
    useCli.setState({ info: claude(), detected: true });
    render(<StatusBar />);
    expect(screen.getByTestId('cli-status').textContent).toBe('Claude Code');
  });

  /** The popover's rows, each with its text and the colour of its dot. */
  const cliRows = () => within(screen.getByRole('dialog', { name: 'Agent CLIs' })).getAllByTestId('cli-row');
  const green = (el: HTMLElement) => el.innerHTML.includes('var(--color-ok)');

  it('found with the sign-in unknown: a neutral dot and "Sign-in not checked" for all three, never Connected, and no warn chip', () => {
    useCli.setState({ info: claude({ signedIn: 'unknown' }), detected: true });
    useAgy.setState({ info: agy({ signedIn: 'unknown' }), detected: true });
    useCodex.setState({ info: codex({ signedIn: 'unknown' }), detected: true });
    render(<StatusBar />);
    const chip = screen.getByTestId('cli-status');
    expect(green(chip)).toBe(false);
    expect(warnChips()).toEqual([]);
    expect(document.getElementById(chip.getAttribute('aria-describedby')!)!.textContent).toBe(
      'Claude Code: sign-in not checkedAntigravity: sign-in not checkedCodex: sign-in not checkedClick for versions and settings.',
    );
    fireEvent.click(chip);
    expect(cliRows().map((r) => r.textContent)).toEqual([
      'Claude Code2.1.325Sign-in not checkedSettings',
      'Antigravity1.5.20Sign-in not checkedSettings',
      'Codex0.172.0Sign-in not checked · Plan: plusSettings',
    ]);
    expect(cliRows().some(green)).toBe(false);
  });

  it('turns to Connected, or to Signed out with Sign in, when main pushes the sign-in (no reload)', () => {
    useCli.setState({ info: claude({ signedIn: 'unknown' }), detected: true });
    render(<StatusBar />);
    const chip = screen.getByTestId('cli-status');
    fireEvent.click(chip);
    expect(cliRows()[0]!.textContent).toContain('Sign-in not checked');
    act(() => useCli.getState().apply(claude({ signedIn: 'yes' })));
    expect(cliRows()[0]!.textContent).toContain('Connected');
    expect(green(chip)).toBe(true);
    act(() => useCli.getState().apply(claude({ signedIn: 'no' })));
    expect(cliRows()[0]!.textContent).toContain('Signed out');
    expect(green(chip)).toBe(false);
    expect(warnChips().map((b) => b.textContent)).toEqual(['Sign in to Claude Code CLI']);
  });

  it('says "Checking sign-in…" while a check runs, and goes back when no answer comes; a confirmed sign-in stays Connected', async () => {
    const unknown = { claude: claude({ signedIn: 'unknown' }), antigravity: agy({ signedIn: 'unknown' }), codex: codex() };
    useCli.setState({ info: unknown.claude, detected: true });
    useAgy.setState({ info: unknown.antigravity, detected: true });
    useCodex.setState({ info: unknown.codex, detected: true });
    render(<StatusBar />);
    fireEvent.click(screen.getByTestId('cli-status'));
    const answers: Array<() => void> = [];
    for (const info of [unknown.claude, unknown.antigravity, unknown.codex]) invoke.mockImplementationOnce(() => new Promise((r) => answers.push(() => r(info))));
    let checks: Promise<unknown> = Promise.resolve();
    act(() => {
      checks = Promise.all([useCli.getState().detect(), useAgy.getState().detect(true), useCodex.getState().detect(true)]);
    });
    const states = () => cliRows().map((r) => /Checking sign-in…|Sign-in not checked|Connected/.exec(r.textContent!)?.[0]);
    expect(states()).toEqual(['Checking sign-in…', 'Checking sign-in…', 'Connected']);
    expect(cliRows().map(green)).toEqual([false, false, true]);
    await act(async () => {
      answers.forEach((a) => a());
      await checks;
    });
    expect(states()).toEqual(['Sign-in not checked', 'Sign-in not checked', 'Connected']);
    // A check that fails ends too.
    invoke.mockImplementationOnce(async () => {
      throw new Error('[internal] no answer');
    });
    await act(async () => void (await useCli.getState().detect().catch(() => undefined)));
    expect(states()[0]).toBe('Sign-in not checked');
  });

  it('Claude Code signed out, not found or untested: its own chip beside the summary, with the action it had', () => {
    useCli.setState({ info: claude({ signedIn: 'no' }), detected: true });
    const first = render(<StatusBar />);
    expect(warnChips().map((b) => b.textContent)).toEqual(['Sign in to Claude Code CLI']);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Claude Code CLI' }));
    expect(openSignIn).toHaveBeenCalledWith();
    // The popover has Sign in too.
    fireEvent.click(screen.getByTestId('cli-status'));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign in to Claude Code' })).toBeTruthy();
    first.unmount();
    useCli.setState({ info: { found: false, inTestedRange: false, signedIn: 'unknown', features: {} }, detected: true });
    const second = render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code CLI not found' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'cli' } });
    second.unmount();
    useCli.setState({ info: claude({ version: '3.0.1', inTestedRange: false }), detected: true });
    render(<StatusBar />);
    expect(warnChips().map((b) => b.textContent)).toEqual(['Claude Code CLI 3.0.1 (untested version)']);
  });

  it('Antigravity signed out or out of quota: its own warn chip beside "3 CLIs"', () => {
    useCli.setState({ info: claude(), detected: true });
    useCodex.setState({ info: codex(), detected: true });
    useAgy.setState({ info: agy({ signedIn: 'no' }), detected: true });
    const first = render(<StatusBar />);
    expect(screen.getByTestId('cli-status').textContent).toBe('3 CLIs');
    expect(warnChips().map((b) => b.textContent)).toEqual(['Sign in to Antigravity']);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Antigravity' }));
    expect(openSignIn).toHaveBeenCalledWith(undefined, 'Antigravity', 'antigravity');
    first.unmount();
    useAgy.setState({ info: agy({ rateLimitedUntil: Date.now() + 2 * HOUR }), detected: true });
    render(<StatusBar />);
    expect(warnChips().map((b) => b.textContent)).toEqual(['Antigravity quota used up · resets in 2 h']);
    fireEvent.click(screen.getByTestId('cli-status'));
    expect(within(screen.getByRole('dialog')).getAllByTestId('cli-row')[1]!.textContent).toContain('Quota used up · resets in 2 h');
  });

  it('Codex signed out or at its limit: its own warn chip beside "3 CLIs"', () => {
    useCli.setState({ info: claude(), detected: true });
    useAgy.setState({ info: agy(), detected: true });
    useCodex.setState({ info: codex({ signedIn: 'no' }), detected: true });
    const first = render(<StatusBar />);
    expect(warnChips().map((b) => b.textContent)).toEqual(['Sign in to Codex']);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex' }));
    expect(openSignIn).toHaveBeenCalledWith(undefined, 'Codex', 'codex');
    first.unmount();
    useCodex.setState({ info: codex({ rateLimitedUntil: Date.now() + 3 * HOUR }), detected: true });
    render(<StatusBar />);
    const chip = screen.getByRole('button', { name: 'Codex limit reached · resets in 3 h' });
    expect(document.getElementById(chip.getAttribute('aria-describedby')!)!.textContent).toMatch(/^Codex usage limit reached\. It resets in 3 h/);
    fireEvent.click(chip);
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'codex' } });
  });

  it('below the narrow width, Tokens today and "projects open" hide; the Agent CLIs popover still has both and the counts', () => {
    useCli.setState({ info: claude(), detected: true });
    render(<StatusBar />);
    const footer = screen.getByTestId('status-bar');
    // The rules follow the bar's own width (jsdom has no container queries, so the classes are the contract).
    expect(footer.className).toContain('@container/status');
    expect(footer.className).toContain('justify-end');
    expect(screen.getByTestId('status-projects').className).toContain('@max-[1100px]/status:hidden');
    expect(screen.getByRole('button', { name: /Tokens today/ }).parentElement!.className).toContain('@max-[1100px]/status:hidden');
    // The right side never shrinks.
    expect(screen.getByRole('group', { name: 'Usage' }).className).toContain('shrink-0');
    expect(screen.getByRole('button', { name: 'Notifications' }).closest('span.shrink-0')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cli-status'));
    const extras = within(screen.getByRole('dialog')).getByTestId('cli-popover-extras');
    const counts = screen.getByTestId('status-counts').textContent!;
    expect(extras.textContent).toBe(`${counts}1 project openTokens today 1.3M`);
    fireEvent.click(within(extras).getByRole('button', { name: 'Tokens today 1.3M: open Usage' }));
    expect(useRouter.getState().route.screen).toBe('usage');
  });

  it('Autopilot and Landing give way: their lines truncate with the full text on hover and focus, and Pause stays whole and works', async () => {
    const [a, b] = Object.keys(useAgents.getState().byId);
    const title = useAgents.getState().byId[a!]!.title;
    useAutopilot.setState({ paused: false, boards: { x: { boardId: 'x', title: 'Backlog', projectId: 'oide', enabled: true, running: 1, eligible: 2, waiting: 0, unapproved: 0, startsToday: 0 } } });
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: true, current: { agentId: a!, step: 'checking' }, queued: [b!] }] } });
    render(<StatusBar />);
    const autopilot = screen.getByRole('group', { name: 'Autopilot' });
    const landing = screen.getByRole('group', { name: 'Landing' });
    for (const g of [autopilot, landing]) {
      expect(g.className).toContain('min-w-0');
      expect(g.className).not.toContain('shrink-0');
    }
    // Autopilot: the trigger's tooltip (hover and keyboard focus) has the whole line.
    const trigger = screen.getByTestId('autopilot-status');
    expect(trigger.querySelector('.truncate')).toBeTruthy();
    const apTip = document.getElementById(trigger.getAttribute('aria-describedby')!)!;
    expect(apTip.textContent).toBe('Autopilot · Backlog · 1 running · 2 queuedAutopilot is on for 1 board. Click for every board.');
    // Landing: the full line and the short one (no card title) for a bar under 1600px; the tooltip has the full line.
    const line = screen.getByTestId('landing-status');
    expect(line.getAttribute('tabindex')).toBe('0');
    const [full, short] = [...line.children] as HTMLElement[];
    expect(full!.textContent).toBe(`Landing · checking ${title} with main · 1 waiting`);
    expect(full!.className).toContain('@max-[1600px]/status:hidden');
    expect(short!.textContent).toBe('Landing · checking · 1 waiting');
    expect(short!.className).toContain('@max-[1600px]/status:inline');
    expect(document.getElementById(line.getAttribute('aria-describedby')!)!.textContent).toMatch(new RegExp(`^Landing · checking ${title} with main · 1 waitingMerges Verified work`));
    // Pause buttons never shrink, and work.
    const pauseAp = within(autopilot).getByRole('button', { name: 'Pause Autopilot' });
    const pauseLanding = within(landing).getByRole('button', { name: 'Pause landing' });
    expect(pauseAp.className).toContain('shrink-0');
    expect(pauseLanding.className).toContain('shrink-0');
    invoke.mockImplementationOnce(async () => ({ paused: true, boards: Object.values(useAutopilot.getState().boards) }));
    await act(async () => fireEvent.click(pauseAp));
    expect(within(screen.getByRole('group', { name: 'Autopilot' })).getByRole('button', { name: 'Resume Autopilot' })).toBeTruthy();
    invoke.mockImplementationOnce(async () => ({ paused: true, projects: [{ projectId: 'p1', push: true, queued: [b!], holding: 'paused' }] }));
    await act(async () => fireEvent.click(pauseLanding));
    expect(within(screen.getByRole('group', { name: 'Landing' })).getByRole('button', { name: 'Resume landing' })).toBeTruthy();
  });
});

describe('StatusSheet: the status bar of a phone, as text', () => {
  // The browser-history entry of a closed sheet is settled in a task of its own (lib/backStep.ts): let it run while there is a window.
  afterAll(() => new Promise<void>((done) => setTimeout(done, 0)));
  const now = Date.now();
  const onClose = vi.fn();
  const info = (over: Partial<CliInfo> = {}): CliInfo => ({ found: true, version: '2.1.325', inTestedRange: true, signedIn: 'yes', features: {}, ...over });
  const board = (over: object = {}) => ({ boardId: 'a', title: 'Backlog', projectId: 'oide', enabled: true, running: 1, eligible: 2, waiting: 0, unapproved: 0, startsToday: 0, ...over });
  const part = (name: string) => screen.getByRole('region', { name });
  const parts = () => screen.getAllByRole('region').map((r) => within(r).queryAllByRole('heading', { level: 3 })[0]?.textContent).filter(Boolean);
  const needs = () => renderHook(() => useStatusNeeds()).result.current;

  beforeEach(() => {
    onClose.mockClear();
    useCli.setState({ info: info(), detected: true });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  });
  afterEach(() => {
    useCli.setState({ info: null, detected: false });
    useCodex.setState({ info: null, detected: false });
  });

  it('with nothing going on: the CLIs, plan usage, tokens, notifications and the counts; Autopilot and Landing only when they are on', () => {
    render(<StatusSheet onClose={onClose} />);
    expect(parts()).toEqual(['Agent CLIs', 'Plan usage', 'Tokens today', 'Notifications', 'Open now']);
    expect(part('Agent CLIs').textContent).toContain('2.1.325');
    expect(part('Agent CLIs').textContent).toContain('Connected');
    expect(part('Tokens today').textContent).toContain('1.3M');
    expect(needs()).toEqual([]);
    fireEvent.click(within(part('Tokens today')).getByRole('button', { name: 'Open Usage' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useRouter.getState().route.screen).toBe('usage');
  });

  it('plan usage: every window of every account and of Codex, each with its percentage and reset time', () => {
    const resetsAt = now + 2 * HOUR;
    withAccounts(['Personal', 'Work'], [
      { windows: [{ window: 'five_hour', status: 'allowed', utilization: 0.42, resetsAt, seenAt: now }, { window: 'seven_day', status: 'allowed', utilization: 0.71, resetsAt: resetsAt + HOUR, seenAt: now }] },
      { signedIn: 'no' },
    ]);
    useCodex.setState({ detected: true, info: info({ provider: 'codex', planName: 'plus', usage: [{ usedPercent: 63, windowMinutes: 300, resetsAt }] } as Partial<CliInfo>) });
    render(<StatusSheet onClose={onClose} />);
    const personal = within(part('Plan usage')).getByRole('group', { name: 'Personal' });
    expect(personal.textContent).toContain('42%');
    expect(personal.textContent).toContain('71%');
    expect(personal.textContent).toContain(`Resets ${formatResetTime(resetsAt, now)}`);
    expect(personal.textContent).toContain(`Resets ${formatResetTime(resetsAt + HOUR, now)}`);
    expect(within(part('Plan usage')).getByRole('group', { name: 'Work' }).textContent).toContain('Not signed in');
    const codex = within(part('Plan usage')).getByRole('group', { name: 'Codex' });
    expect(codex.textContent).toContain('63%');
    expect(codex.textContent).toContain('Resets');
    expect(needs()).toEqual(['Work: signed out']);
  });

  it('Autopilot: its line and boards, and Pause and Resume', async () => {
    useAutopilot.setState({ paused: false, boards: { a: board() } });
    render(<StatusSheet onClose={onClose} />);
    expect(part('Autopilot').textContent).toContain('1 running');
    expect(within(part('Autopilot')).getAllByTestId('autopilot-board')).toHaveLength(1);
    invoke.mockImplementationOnce(async () => ({ paused: true, boards: [board()] }));
    await act(async () => fireEvent.click(within(part('Autopilot')).getByRole('button', { name: 'Pause Autopilot' })));
    expect(invoke).toHaveBeenCalledWith('autopilot.pause', { paused: true });
    expect(within(part('Autopilot')).getByRole('button', { name: 'Resume Autopilot' })).toBeTruthy();
    // A pause is the person's own choice: no dot for it.
    expect(needs()).toEqual([]);
  });

  it('Landing: who lands and why it holds, and Pause', async () => {
    const [a, b] = useAgents.getState().order;
    useLanding.setState({ status: { paused: false, projects: [{ projectId: 'p1', push: false, queued: [a!, b!], holding: 'main_dirty', holdingDetail: { operation: 'merge', files: ['a.ts'] } }] } });
    render(<StatusSheet onClose={onClose} />);
    expect(part('Landing').textContent).toMatch(/^LandingPause/);
    expect(needs()).toEqual(['Landing waits for you']);
    invoke.mockImplementationOnce(async () => ({ paused: true, projects: [] }));
    await act(async () => fireEvent.click(within(part('Landing')).getByRole('button', { name: 'Pause landing' })));
    expect(invoke).toHaveBeenCalledWith('landing.pause', { paused: true });
  });

  it('Notifications: paused for 1 hour with one tap, then says until when and resumes', async () => {
    render(<StatusSheet onClose={onClose} />);
    await act(async () => fireEvent.click(within(part('Notifications')).getByRole('button', { name: 'Pause notifications for 1 hour' })));
    const until = useSettings.getState().settings!.agents.notifications.snoozedUntil;
    expect(until).toBeGreaterThan(Date.now() + HOUR - 60_000);
    expect(part('Notifications').textContent).toContain(`until ${formatResetTime(until)}`);
    await act(async () => fireEvent.click(within(part('Notifications')).getByRole('button', { name: 'Resume notifications' })));
    expect(useSettings.getState().settings!.agents.notifications.snoozedUntil).toBe(0);
    expect(within(part('Notifications')).getByRole('button', { name: 'Pause notifications for 4 hours' })).toBeTruthy();
  });

  it('a CLI that is signed out, and a reached plan limit, need the person', () => {
    useCli.setState({ info: info({ signedIn: 'no' }), detected: true });
    withAccounts(['Personal', 'Work'], [{ rateLimitedUntil: now + HOUR }, {}]);
    expect(needs()).toEqual(['Claude Code: signed out', 'Rate limited']);
    render(<StatusSheet onClose={onClose} />);
    expect(part('Plan usage').textContent).toContain('Agents wait, they do not retry in a loop.');
  });
});

describe('a locked Vault', () => {
  const lockedWith = (waiting: number) => {
    useVault.setState({ status: { state: 'locked', runningSince: 1 }, dialog: null });
    const list = agents.slice(0, 4).map((a, i) => ({ ...structuredClone(a), status: 'turn-ended' as const, ...(i < waiting ? { vaultWait: { since: i, locked: true, noAnswer: true as const } } : {}) }));
    useAgents.setState({ byId: Object.fromEntries(list.map((a) => [a.id, a])), order: list.map((a) => a.id) });
  };
  afterEach(() => useVault.setState({ status: null, dialog: null }));

  it('that agents wait for is in the bar, and opens the unlock dialog', () => {
    lockedWith(3);
    render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Vault locked · 3 waiting' }));
    expect(useVault.getState().dialog).toBe('unlock');
  });

  it.each([
    ['nobody waits', () => lockedWith(0)],
    ['it is unlocked', () => (lockedWith(3), useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 2 } }))],
    ['there is none', () => (lockedWith(3), useVault.setState({ status: { state: 'none', runningSince: 1 } }))],
  ])('is not in the bar when %s, nor a need of Status', (_, set) => {
    set();
    render(<StatusBar />);
    expect(screen.queryByText(/Vault/)).toBeNull();
    expect(renderHook(() => useStatusNeeds()).result.current).toEqual([]);
  });

  it('on a phone: a need of Status (More’s dot), and Unlock in the sheet closes it', () => {
    lockedWith(2);
    expect(renderHook(() => useStatusNeeds()).result.current).toEqual(['Vault locked · 2 waiting']);
    const onClose = vi.fn();
    render(<StatusSheet onClose={onClose} />);
    fireEvent.click(within(screen.getByRole('region', { name: 'Vault' })).getByRole('button', { name: 'Unlock…' }));
    expect([useVault.getState().dialog, onClose.mock.calls.length]).toEqual(['unlock', 1]);
  });
});
