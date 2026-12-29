// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateTelemetryEvent, type AgentSummary, type LandingMode, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { keymap } from '../../../lib/keymap';
import { formatResetTime } from '../../../lib/format';
import { projects, settings } from '../../../lib/mock/fixtures';
import { lineAgents } from '../../../lib/mock/wall';
import { trackLineAnswered, trackLineRestShown } from '../../../lib/telemetry';
import { useAgents } from '../../../stores/agents';
import { useMergePredictions } from '../../../stores/mergePrediction';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useScope } from '../../../stores/scope';
import { useSettings } from '../../../stores/settings';
import { useUi } from '../../../stores/ui';
import { useVault } from '../../../stores/vault';
import { allowAll, denyAll } from '../actions';
import WallScreen from '../index';
import { useWall } from '../wallState';
import { useGit } from '../../SourceControl/gitStore';
import { askGroups, type AskedRequest } from './asks';

vi.mock('../../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../../lib/telemetry')>()), trackLineAnswered: vi.fn(), trackLineRestShown: vi.fn() }));

/** Agents whose answer or resume main refuses, with what it says. */
let refuses: Record<string, string> = {};
/** Agents whose branch conflicts, and those that change a file that configures agents. */
let conflicts: string[] = [];
let configures: string[] = [];
/** Agents whose changed files cannot be read. */
let unreadable: string[] = [];
let vaultRequests: unknown[] = [];
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command === 'vault.listRequests') return vaultRequests;
  if (command === 'vault.listEntries') return { entries: [], damaged: 0 };
  if (command === 'vault.listAccess') return { access: [], damaged: [] };
  if (command === 'agents.answerPermission' || command === 'agents.resume') {
    const { agentId } = input as { agentId: string };
    if (refuses[agentId]) throw new Error(refuses[agentId]);
    return { ok: true };
  }
  const id = (input as { agentId?: string } | undefined)?.agentId ?? '';
  if (command === 'git.predictMerge') {
    const files = conflicts.includes(id) ? ['a.ts'] : [];
    return { agentId: id, status: files.length ? 'conflicts' : 'clean', target: { branch: 'main', sha: 'c0ffee1' }, branchSha: 'beef', files, binary: [], submodules: [], behind: 0, ahead: 1, canAsk: true, computedAt: 1 };
  }
  if (command === 'git.diff' && unreadable.includes(id)) throw new Error('[git_failed] index.lock exists');
  if (command === 'git.diff') return configures.includes(id) ? [{ path: '.mcp.json', sensitive: 'configures MCP servers' }] : [];
  if (command === 'git.mergeLocal') {
    useAgents.getState().remove(id);
    return { ok: true, conflicts: [] };
  }
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

const [base] = lineAgents();
let made = 0;
const agent = (title: string, patch: Partial<AgentSummary> = {}): AgentSummary => ({ ...base!, id: `id-${title}`, title, projectId: 'oide', createdAt: ++made, status: 'running', ...patch });
const asks = (title: string, command = 'pnpm install', patch: Partial<AgentSummary> = {}): AgentSummary => {
  const a = agent(title, { status: 'needs-permission', ...patch });
  return { ...a, pendingPermission: { requestId: `r-${title}`, agentId: a.id, toolName: 'Bash', input: { command }, summary: `Run ${command}`, createdAt: 1 } };
};
const ready = (title: string, patch: Partial<AgentSummary> = {}): AgentSummary =>
  agent(title, { status: 'ready-for-review', verification: { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'pass', startedAt: 1, finishedAt: 2 }, ...patch });
const landing = (mode: LandingMode) => useSettings.setState({ settings: { ...settings, agents: { ...settings.agents, landing: { ...settings.agents.landing, mode: { oide: mode } } } } });
/** Renders the Wall and waits until git has said what can merge. */
const show = async () => {
  render(<WallScreen />);
  await waitFor(() => expect(strip().textContent).not.toContain('Checking what can merge'));
};
const seed = (...agents: AgentSummary[]) =>
  useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, a])), order: agents.map((a) => a.id), events: {}, loaded: true, loadError: null, loading: false });
const apply = (a: AgentSummary) => act(() => useAgents.getState().applySummary(a));
/** What the strip would hand over for the agents as they are now. */
const seen = (): AskedRequest[] => askGroups(Object.values(useAgents.getState().byId)).flatMap((g) => (g.kind === 'permission' ? g.asked : []));

const sent = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, i]) => i);
const answers = () => sent('agents.answerPermission');
const once = (title: string) => ({ agentId: `id-${title}`, answer: { requestId: `r-${title}`, behavior: 'allow', always: false } });
const denied = (title: string) => ({ agentId: `id-${title}`, answer: { requestId: `r-${title}`, behavior: 'deny', message: 'Denied by user' } });
const strip = () => screen.getByRole('region', { name: 'What clears the most' });
/** By its visible label: the names of Allow and Deny also say what they answer. */
const labelled = (label: string) => ({ name: (name: string) => name === label || name.startsWith(`${label}: `) });
const button = (label: string) => within(strip()).getByRole('button', labelled(label));
const cards = () => within(strip()).getAllByRole('listitem').map((li) => li.textContent);
const light = (value: 'lit' | 'dimmed') => [...document.querySelectorAll(`[data-light=${value}]`)].map((r) => r.textContent);
const toasts = () => useUi.getState().toasts;
const click = async (name: string, init?: MouseEventInit) => {
  await act(async () => void fireEvent.click(button(name), init));
};
/** Enter on a button: the browser makes it a click without a pointer. */
const press = async (name: string) => {
  const b = button(name) as HTMLButtonElement;
  expect([b.tagName, b.tabIndex, b.disabled]).toEqual(['BUTTON', 0, false]);
  act(() => b.focus());
  await click(name, { detail: 0 });
};

let detach: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  refuses = {};
  conflicts = [];
  configures = [];
  unreadable = [];
  useMergePredictions.setState({ byAgent: {} });
  useGit.setState({ byProject: {} });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useScope.setState({ scope: 'all' });
  useUi.setState({ toasts: [] });
  useWall.setState({ ...useWall.getInitialState(), view: 'line', lastLive: 'line' });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
  vi.restoreAllMocks();
});

describe('allowAll', () => {
  it('answers each agent once, with its own request id, as allow once', async () => {
    seed(asks('A'), asks('B'), asks('C'));
    expect(await allowAll(seen())).toEqual({ answered: ['id-A', 'id-B', 'id-C'], missed: [] });
    expect(answers()).toEqual([once('A'), once('B'), once('C')]);
  });

  it('skips a request that was answered, replaced or changed since, and an agent that is gone', async () => {
    seed(asks('Same'), asks('Answered'), asks('Next request'), asks('Changed'), asks('Gone'));
    const drawn = seen();
    const b = asks('Next request');
    seed(asks('Same'), agent('Answered'), { ...b, pendingPermission: { ...b.pendingPermission!, requestId: 'r-2' } }, asks('Changed', 'rm -rf /'));
    const result = await allowAll(drawn);
    expect(answers()).toEqual([once('Same')]);
    expect(result.answered).toEqual(['id-Same']);
    expect(result.missed.map((m) => m.title)).toEqual(['Answered', 'Next request', 'Changed', 'an agent that is gone']);
    expect(result.missed.every((m) => !m.failed)).toBe(true);
  });

  it('does not answer an agent that joined after the card was drawn', async () => {
    seed(asks('A'), asks('B'));
    const drawn = seen();
    seed(asks('A'), asks('B'), asks('Late'));
    await allowAll(drawn);
    expect(answers()).toEqual([once('A'), once('B')]);
  });

  it('never allows what must be read in Focus', async () => {
    const plan = asks('Plan');
    plan.pendingPermission!.toolName = 'ExitPlanMode';
    seed(plan);
    await allowAll([{ agentId: plan.id, request: plan.pendingPermission! }]);
    expect(answers()).toEqual([]);
  });
});

describe('denyAll', () => {
  it('denies each agent once, with its own request id', async () => {
    seed(asks('A'), asks('B'), asks('C'));
    expect(await denyAll(seen())).toEqual({ answered: ['id-A', 'id-B', 'id-C'], missed: [] });
    expect(answers()).toEqual([denied('A'), denied('B'), denied('C')]);
  });

  it('skips a request that was answered, replaced or changed since, and who joined after the card was drawn', async () => {
    seed(asks('Same'), asks('Answered'), asks('Next request'), asks('Changed'));
    const drawn = seen();
    const b = asks('Next request');
    seed(asks('Same'), agent('Answered'), { ...b, pendingPermission: { ...b.pendingPermission!, requestId: 'r-2' } }, asks('Changed', 'pnpm test'), asks('Late'));
    const result = await denyAll(drawn);
    expect(answers()).toEqual([denied('Same')]);
    expect(result.answered).toEqual(['id-Same']);
    expect(result.missed.map((m) => m.title)).toEqual(['Answered', 'Next request', 'Changed']);
  });

  it('never denies what must be read in Focus', async () => {
    const plan = asks('Plan');
    plan.pendingPermission!.toolName = 'ExitPlanMode';
    seed(plan);
    await denyAll([{ agentId: plan.id, request: plan.pendingPermission! }]);
    expect(answers()).toEqual([]);
  });
});

describe('AnswerStrip: requests', () => {
  it('one click allows all of them, says so without an Undo, and leaves them highlighted', async () => {
    seed(asks('A'), asks('B'), asks('C'), agent('Busy'));
    render(<WallScreen />);
    expect(cards()).toEqual(['3 want pnpm installA, B and C carry on.Allow for all 3Deny for all 3']);
    await click('Allow for all 3');
    expect(answers()).toEqual([once('A'), once('B'), once('C')]);
    expect(toasts()).toMatchObject([{ message: 'pnpm install allowed for 3 agents', level: 'success' }]);
    expect(toasts()[0]!.action).toBeUndefined();
    expect(Object.keys(useWall.getState().highlighted)).toEqual(['id-A', 'id-B', 'id-C']);
    // The highlight takes neither the selection nor the focus.
    expect(useWall.getState().focusedId).toBeNull();
    expect(trackLineAnswered).toHaveBeenCalledExactlyOnceWith('permission', 3, 'allow');
  });

  it('one that fails leaves the others answered, and the toast names it', async () => {
    seed(asks('A'), asks('B'), asks('C'));
    refuses = { 'id-B': '[internal] The agent process ended.' };
    render(<WallScreen />);
    await click('Allow for all 3');
    expect(answers()).toHaveLength(3);
    expect(toasts()).toMatchObject([{ message: 'pnpm install allowed for 2 agents. B: The agent process ended', level: 'error' }]);
    expect(Object.keys(useWall.getState().highlighted)).toEqual(['id-A', 'id-C']);
  });

  it('a second click while the first is under way answers nothing twice', async () => {
    seed(asks('A'), asks('B'));
    render(<WallScreen />);
    act(() => void fireEvent.click(button('Allow for both')));
    await click('Allow for both');
    expect(answers()).toHaveLength(2);
  });

  it('Deny for all denies the agents on the card and nobody else, and says so', async () => {
    seed(asks('A'), asks('B'), asks('C'), asks('Other', 'pnpm db:migrate'), agent('Busy'));
    render(<WallScreen />);
    await click('Deny for all 3');
    expect(answers()).toEqual([denied('A'), denied('B'), denied('C')]);
    expect(toasts()).toMatchObject([{ message: 'pnpm install denied for 3 agents', level: 'success' }]);
    expect(Object.keys(useWall.getState().highlighted)).toEqual(['id-A', 'id-B', 'id-C']);
    expect(trackLineAnswered).toHaveBeenCalledExactlyOnceWith('permission', 3, 'deny');
  });

  it('Allow and Deny are in the tab order, named and described by what they answer', () => {
    seed(asks('A'));
    render(<WallScreen />);
    for (const label of ['Allow', 'Deny']) {
      const b = within(strip()).getByRole('button', { name: `${label}: pnpm install`, description: '1 wants pnpm install' });
      expect([b.tagName, b.tabIndex, (b as HTMLButtonElement).disabled]).toEqual(['BUTTON', 0, false]);
    }
  });

  it('while one answer is under way the other button does nothing', async () => {
    seed(asks('A'));
    render(<WallScreen />);
    act(() => void fireEvent.click(button('Deny')));
    await click('Allow');
    expect(answers()).toEqual([denied('A')]);
  });

  it('a double click does not deny the card that moves under the pointer', async () => {
    seed(asks('A'), asks('B'), asks('C', 'pnpm db:migrate'));
    render(<WallScreen />);
    await click('Deny for both', { detail: 1 });
    apply(agent('A'));
    apply(agent('B'));
    await click('Deny', { detail: 2 });
    expect(answers()).toEqual([denied('A'), denied('B')]);
  });

  it('a double click does not allow the card that moves under the pointer', async () => {
    seed(asks('A'), asks('B'), asks('C', 'pnpm db:migrate'));
    render(<WallScreen />);
    await click('Allow for both', { detail: 1 });
    apply(agent('A'));
    apply(agent('B'));
    await click('Allow', { detail: 2 });
    expect(answers()).toEqual([once('A'), once('B')]);
    const later = performance.now() + 1000;
    vi.spyOn(performance, 'now').mockReturnValue(later);
    await click('Allow', { detail: 1 });
    expect(answers()).toHaveLength(3);
  });

  it('after a keyboard answer the focus stays in the strip, on no button', async () => {
    seed(asks('A'), asks('B', 'pnpm db:migrate'));
    render(<WallScreen />);
    const first = within(strip()).getAllByRole('button', labelled('Allow'))[0]!;
    act(() => first.focus());
    await act(async () => void fireEvent.click(first));
    apply(agent('A'));
    expect(document.activeElement).toBe(strip());
  });

  it('the same request of two projects is two cards, each with its project', () => {
    seed(asks('A'), asks('B', undefined, { projectId: 'billing-api' }));
    render(<WallScreen />);
    expect(cards()).toEqual(['1 wants pnpm installA carries on in oide.AllowDeny', '1 wants pnpm installB carries on in billing-api.AllowDeny']);
    expect(within(strip()).getAllByRole('button', { name: /^(Allow|Deny)/ }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Allow: pnpm install in oide',
      'Deny: pnpm install in oide',
      'Allow: pnpm install in billing-api',
      'Deny: pnpm install in billing-api',
    ]);
  });

  it('a long command is there in full, and Show all opens it when part of it is out of view', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(300);
    const command = `${'pnpm test && '.repeat(40)}rm -rf ./tmp`;
    seed(asks('A', command));
    render(<WallScreen />);
    expect(within(strip()).getByText(command).tagName).toBe('CODE');
    fireEvent.click(button('Show all'));
    expect(button('Show less').getAttribute('aria-expanded')).toBe('true');
    expect(answers()).toEqual([]);
  });

  it('answers no agent that the search or the scope hides', async () => {
    seed(asks('Alpha'), asks('Beta'));
    render(<WallScreen />);
    act(() => useWall.getState().setQuery('Alpha'));
    await click('Allow');
    expect(answers()).toEqual([once('Alpha')]);
  });
});

describe('AnswerStrip: questions and errors', () => {
  it('Answer opens the first one in Focus and answers nothing', async () => {
    seed(agent('Coupon field', { status: 'has-question' }), agent('Shortcut', { status: 'has-question' }));
    render(<WallScreen />);
    expect(cards()).toEqual(['2 have a questionCoupon field and Shortcut.Answer']);
    await click('Answer');
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'id-Coupon field' } });
    expect(answers()).toEqual([]);
    expect(trackLineAnswered).toHaveBeenCalledExactlyOnceWith('question', 2);
  });

  it.each(['ExitPlanMode', 'AskUserQuestion', 'mcp__oide__agents_start'])('a card for %s has only Answer: no Allow and no Deny', (toolName) => {
    const a = asks('A');
    a.pendingPermission!.toolName = toolName;
    seed(a);
    render(<WallScreen />);
    expect(within(strip()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Answer']);
  });

  it('Resume resumes each one, says so without an Undo, and says which could not', async () => {
    seed(agent('Keys', { status: 'error' }), agent('Report', { status: 'error' }), agent('Lost', { status: 'error', resumeBlocked: 'Its worktree was deleted.' }));
    refuses = { 'id-Report': '[internal] No session' };
    render(<WallScreen />);
    expect(cards()).toEqual(['2 stopped with an errorKeys and Report carry on.Resume']);
    await click('Resume');
    expect(sent('agents.resume')).toEqual([{ agentId: 'id-Keys' }, { agentId: 'id-Report' }]);
    expect(toasts().map((t) => t.message)).toEqual(['Could not resume: No session', 'Keys resumed']);
    expect(toasts().every((t) => !t.action)).toBe(true);
    expect(Object.keys(useWall.getState().highlighted)).toEqual(['id-Keys']);
  });
});

describe('AnswerStrip: which agents, and what went wrong', () => {
  const opened = () => useRouter.getState().route;

  it.each<[string, () => AgentSummary[]]>([
    ['an Allow card', () => ['A', 'B', 'C', 'D'].map((t) => asks(t))],
    ['a Resume card', () => ['A', 'B', 'C', 'D'].map((t) => agent(t, { status: 'error' }))],
    ['a Resume card after a plan limit', () => ['A', 'B', 'C', 'D'].map((t) => agent(t, { status: 'rate-limited', rateLimitResetAt: 1 }))],
  ])('%s names its agents, and a click on a name opens that agent and answers nothing', async (_, agents) => {
    seed(...agents());
    render(<WallScreen />);
    expect(cards()[0]).toContain('A, B and 2 more carry on.');
    expect(within(strip()).queryByRole('button', { name: 'C' })).toBeNull();
    await click('B');
    expect(opened()).toMatchObject({ screen: 'focus', params: { agentId: 'id-B' } });
    expect([...answers(), ...sent('agents.resume')]).toEqual([]);
    expect(trackLineAnswered).not.toHaveBeenCalled();
  });

  it('a double click on an answer does not open the agent whose name moves under the pointer', async () => {
    seed(asks('A'), asks('B', 'pnpm db:migrate'));
    render(<WallScreen />);
    apply(agent('A'));
    await click('B', { detail: 2 });
    expect(opened().screen).toBe('wall');
    // From the keyboard it is meant.
    await click('B');
    expect(opened().screen).toBe('focus');
  });

  it('a Resume card shows the first line of the error, as text', () => {
    seed(agent('Keys', { status: 'error', error: '<img src=x> **401**\n    at main.js:1' }));
    render(<WallScreen />);
    expect(cards()).toEqual(['1 stopped with an error<img src=x> **401**Keys carries on.Resume']);
    expect(strip().querySelector('img')).toBeNull();
  });

  it('a long title is one line and a long error two, so the buttons stay in the card', () => {
    const title = 'T'.repeat(400);
    seed(agent(title, { status: 'error', error: 'e'.repeat(5000) }));
    render(<WallScreen />);
    const name = within(strip()).getByRole('button', { name: title });
    expect([...name.classList]).toEqual(expect.arrayContaining(['max-w-full', 'truncate']));
    const error = within(strip()).getByText(/^e+…$/);
    expect(error.textContent).toHaveLength(200);
    expect([...error.classList]).toEqual(expect.arrayContaining(['line-clamp-2', '[overflow-wrap:anywhere]']));
  });
});

describe('AnswerStrip: plan limits', () => {
  const MIN = 60_000;
  const limited = (title: string, resetAt?: number, patch: Partial<AgentSummary> = {}) => agent(title, { status: 'rate-limited', rateLimitResetAt: resetAt, ...patch });
  const rows = () => [...document.querySelectorAll('section[data-step=working] li button')].map((r) => r.getAttribute('aria-label'));
  afterEach(() => vi.useRealTimers());

  it('before the reset it only says when, on the row, the chip and the card; the clock turns it into Resume and resumes nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const at = Date.now() + 10 * MIN;
    seed(limited('Keys', at), limited('Report', at), agent('Busy'));
    render(<WallScreen />);
    const time = formatResetTime(at);
    expect(rows()).toEqual([`Keys: Waits for the plan limit, resets ${time}`, `Report: Waits for the plan limit, resets ${time}`, 'Busy: Running']);
    expect([...document.querySelectorAll('section[data-step=working] [data-mark]')].map((m) => (m as HTMLElement).dataset.mark)).toEqual(['limit', 'limit', 'running']);
    expect(screen.getByRole('button', { name: '2 plan limit' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 running' })).toBeTruthy();
    expect(cards()).toEqual([`2 wait for the plan limitResets ${time}. Keys and Report.Open`]);
    expect(within(strip()).queryByRole('button', { name: 'Resume' })).toBeNull();

    act(() => void vi.advanceTimersByTime(11 * MIN));
    expect(cards()).toEqual(['2 waited for the plan limitIt has reset. Keys and Report carry on.Resume']);
    expect(rows()[0]).toBe(`Keys: Waits for the plan limit, reset ${time}`);
    expect(sent('agents.resume')).toEqual([]);

    await click('Resume');
    expect(sent('agents.resume')).toEqual([{ agentId: 'id-Keys' }, { agentId: 'id-Report' }]);
    expect(toasts()).toMatchObject([{ message: '2 agents resumed', level: 'success' }]);
    expect(trackLineAnswered).toHaveBeenCalledExactlyOnceWith('limit', 2);
  });

  it('Resume leaves alone who still waits, whose reset is not known, and who cannot be resumed', async () => {
    const past = Date.now() - MIN;
    seed(limited('Over', past), limited('Later', Date.now() + 60 * MIN), limited('Unknown'), limited('Gone', past, { resumeBlocked: 'Its worktree was deleted.' }), agent('Failed', { status: 'error' }));
    render(<WallScreen />);
    const card = strip().querySelector<HTMLElement>('[data-card=limit]')!;
    expect(card.textContent).toBe('1 waited for the plan limitIt has reset. Over carries on.Resume');
    await act(async () => void fireEvent.click(within(card).getByRole('button', { name: 'Resume' })));
    expect(sent('agents.resume')).toEqual([{ agentId: 'id-Over' }]);
  });

  it('without a known reset time it says so and opens the agent', async () => {
    seed(limited('Keys'));
    render(<WallScreen />);
    expect(rows()).toEqual(['Keys: Waits for the plan limit']);
    expect(cards()).toEqual(['1 waits for the plan limitWhen it resets is not known. Keys.Open']);
    await click('Open');
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'id-Keys' } });
    expect(sent('agents.resume')).toEqual([]);
  });
});

describe('AnswerStrip: finished work', () => {
  it('merges nothing before the person confirms, then the ones that were listed, oldest first', async () => {
    seed(ready('Newest', { createdAt: 9e12 }), ready('A'), ready('B'));
    await show();
    expect(cards()).toEqual(['3 branches are readyLands 3 in main.Merge all 3']);
    await click('Merge all 3');
    const dialog = screen.getByRole('dialog', { name: 'Merge 3 branches into main?' });
    expect(within(dialog).getAllByRole('listitem').map((li) => li.firstChild!.textContent)).toEqual(['A', 'B', 'Newest']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent('git.mergeLocal')).toEqual([]);
    expect(trackLineAnswered).not.toHaveBeenCalled();

    await click('Merge all 3');
    apply(ready('Late'));
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Merge all 3' })));
    await waitFor(() => expect(toasts()).toMatchObject([{ message: '3 branches merged into main.', level: 'success' }]));
    expect(sent('git.mergeLocal')).toEqual(['A', 'B', 'Newest'].map((t) => ({ agentId: `id-${t}`, unread: true })));
    expect(trackLineAnswered).toHaveBeenCalledExactlyOnceWith('merge', 3);
    await waitFor(() => expect(cards()).toEqual(['1 branch is readyLands 1 in main.Merge']));
  });

  it.each(['merge_main', 'pull_request'] as const)('a project that lands by %s gets no card: oIDE lands it', async (mode) => {
    landing(mode);
    const pr = mode === 'pull_request' ? { pr: { number: 1, url: 'https://example.com/1', state: 'open' as const } } : {};
    seed(ready('A', pr), ready('B', pr));
    await show();
    expect(cards()).toEqual(['Nothing waits for you. The line runs on its own.']);
    expect(sent('git.predictMerge')).toEqual([]);
  });

  it('what cannot merge from here goes to Review, which says why and opens the first one', async () => {
    conflicts = ['id-Conflicts'];
    configures = ['id-Configures'];
    seed(ready('Merges'), ready('Conflicts'), ready('Configures'), ready('Unverified', { verification: undefined }));
    await show();
    await waitFor(() => expect(cards()).toEqual(['3 are ready for reviewConflicts: would cause merge conflicts.\nConfigures: changes in files that configure agents, git or MCP.\nUnverified: not verified by oIDE.Review', '1 branch is readyLands 1 in main.Merge']));
    await click('Review');
    expect(useRouter.getState().route).toMatchObject({ screen: 'review', params: { agentId: 'id-Conflicts' } });
    expect(trackLineAnswered).toHaveBeenCalledExactlyOnceWith('review', 3);
    expect(sent('git.mergeLocal')).toEqual([]);
  });

  it('work with the same reason shares one line, with a count', async () => {
    const needsPerson = { count: 1, sample: [], submittedAt: 1 };
    const unverified = { verification: undefined };
    seed(ready('A', unverified), ready('Fix login', { needsPerson }), ready('B', unverified), ready('C', { ...unverified, projectId: 'billing-api' }), ready('D', unverified));
    await show();
    expect(cards()).toEqual(['5 are ready for reviewA, B and 2 more (4): not verified by oIDE.\nFix login: changes in files that always need a person.Review']);
    await click('Review');
    expect(useRouter.getState().route).toMatchObject({ screen: 'review', params: { agentId: 'id-A' } });
  });

  it('files that could not be read are not called files that configure agents', async () => {
    unreadable = ['id-A'];
    seed(ready('A'));
    await show();
    await waitFor(() => expect(cards()).toEqual(['1 is ready for reviewA: oIDE could not check which files changed.Review']));
  });

  it("the row's tooltip says the same, only while the work is on the review card", async () => {
    conflicts = ['id-Conflicts'];
    seed(ready('Merges'), ready('Conflicts'));
    await show();
    const tip = (title: string) => {
      const row = screen.getByRole('button', { name: new RegExp(`^${title}: `) });
      act(() => row.focus());
      return document.getElementById(row.getAttribute('aria-describedby')!)!.textContent;
    };
    await waitFor(() => expect(tip('Conflicts')).toContain('Cannot merge from the Line: would cause merge conflicts '));
    expect(tip('Merges')).not.toContain('Cannot merge');
    apply(ready('Conflicts', { status: 'running' }));
    expect(tip('Conflicts')).not.toContain('Cannot merge');
  });

  it('each project has its own card, which names it', async () => {
    seed(ready('A'), ready('B'), ready('C', { projectId: 'billing-api' }));
    await show();
    await waitFor(() => expect(cards()).toEqual(['2 branches are readyLands 2 in main of oide.Merge all 2', '1 branch is readyLands 1 in main of billing-api.Merge']));
  });
});

describe('AnswerStrip: nothing to answer', () => {
  it('says that the line runs on its own', () => {
    seed(agent('A'), agent('B', { status: 'queued' }));
    render(<WallScreen />);
    expect(cards()).toEqual(['Nothing waits for you. The line runs on its own.']);
    expect(within(strip()).queryAllByRole('button')).toEqual([]);
  });

  it('does not say so while something waits that no card can answer, or a search hides the rest', () => {
    seed(ready('A', { verification: { ...ready('A').verification!, state: 'failed' } }), agent('Busy'));
    render(<WallScreen />);
    expect(cards()).toEqual(['No request or question to answer. 1 could not be verified.Show them']);
    act(() => useWall.getState().setQuery('Busy'));
    expect(cards()).toEqual(['None of the agents you searched for waits for you.']);
    expect(within(strip()).queryAllByRole('button')).toEqual([]);
  });

  const failed = (title: string) => ready(title, { verification: { ...ready(title).verification!, state: 'failed', checks: 'failed' } });
  const row = (title: string) => screen.getByRole('button', { name: new RegExp(`^${title}: `) });

  it('Show them selects and scrolls to the first row that waits, also by keyboard', async () => {
    const scrolled: Element[] = [];
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this);
    };
    try {
      seed(agent('Lost', { status: 'rate-limited', resumeBlocked: 'gone', createdAt: 9e12 }), agent('Busy'), failed('Second'), failed('First'), agent('Queued', { status: 'queued' }));
      apply({ ...useAgents.getState().byId['id-First']!, createdAt: 0 });
      render(<WallScreen />);
      expect(cards()).toEqual(['No request or question to answer. 1 hit the plan limit and cannot be resumed, 2 failed their checks.Show them']);
      act(() => useAgents.getState().remove('id-Lost'));
      expect(cards()).toEqual(['No request or question to answer. 2 failed their checks.Show them']);
      await press('Show them');
      expect(useWall.getState().focusedId).toBe('id-First');
      expect(document.activeElement).toBe(row('First'));
      expect(scrolled.at(-1)).toBe(row('First'));
      expect(trackLineRestShown).toHaveBeenCalledExactlyOnceWith('rows', 2);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
  });
});

describe('AnswerStrip: cards, and agents on none of them', () => {
  const unverified = (title: string) => ready(title, { verification: { ...ready(title).verification!, state: 'failed' } });
  const rest = () => within(strip()).queryByTestId('answer-strip-rest')?.textContent;

  it('says after the cards what the others wait for, and Show them goes to the first of their rows', async () => {
    seed(asks('A'), unverified('B'), agent('Busy'));
    await show();
    expect(cards()).toEqual([expect.stringContaining('pnpm install')]);
    expect(rest()).toBe('No card can answer the rest: 1 could not be verified.Show them');
    await press('Show them');
    expect(useWall.getState().focusedId).toBe('id-B');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^B: / }));
    expect(trackLineRestShown).toHaveBeenCalledExactlyOnceWith('rows', 1);
    expect(answers()).toEqual([]);
  });

  it('adds nothing when every agent that waits is on a card, also on one behind "and N more"', async () => {
    seed(...Array.from({ length: 6 }, (_, i) => asks(`A${i}`, `cmd ${i}`)), agent('Stopped', { status: 'error', error: 'boom' }), ready('Done'), agent('Busy'));
    await show();
    await waitFor(() => expect(button('and 3 more')).toBeTruthy());
    expect(rest()).toBeUndefined();
    expect(within(strip()).queryByRole('button', { name: 'Show them' })).toBeNull();
    apply(unverified('B'));
    expect(rest()).toBe('No card can answer the rest: 1 could not be verified.Show them');
  });

  it('does not count finished work while git is asked whether it can merge', async () => {
    seed(asks('A'), ready('Done'));
    render(<WallScreen />);
    expect(cards()).toHaveLength(1);
    expect(rest()).toBeUndefined();
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(rest()).toBeUndefined();
  });
});

describe('AnswerStrip: where the row stands', () => {
  const list = () => within(strip()).getByRole('list');
  /** Scroll snapping, which jsdom does not have: the row follows the snapped card. Its scroll event comes later. */
  const snapTo = (left: number) => void (list().scrollLeft = left);

  it('goes back to its first card when others come in before it, until the person swipes', async () => {
    seed(agent('Q', { status: 'has-question' }));
    await show();
    snapTo(270);
    apply(asks('A', 'cmd a'));
    expect(list().scrollLeft).toBe(0);
    // The event of a snap that was undone moves nothing.
    fireEvent.scroll(list());
    snapTo(270);
    apply(asks('B', 'cmd b'));
    expect(list().scrollLeft).toBe(0);
  });

  it('stays where the person swiped to, and follows the first card again once they swiped back', async () => {
    seed(asks('A', 'cmd a'), agent('Q', { status: 'has-question' }));
    await show();
    snapTo(270);
    fireEvent.scroll(list());
    apply(asks('B', 'cmd b'));
    expect(list().scrollLeft).toBe(270);
    snapTo(0);
    fireEvent.scroll(list());
    snapTo(270);
    apply(asks('C', 'cmd c'));
    expect(list().scrollLeft).toBe(0);
  });
});

describe('AnswerStrip: more cards than fit', () => {
  const seven = () => seed(...Array.from({ length: 7 }, (_, i) => asks(`A${i}`, `cmd ${i}`)));
  const commands = () => [...strip().querySelectorAll('code')].map((c) => c.textContent);

  it('shows five of seven and says "and 2 more", which shows the other two', async () => {
    seven();
    render(<WallScreen />);
    expect(commands()).toEqual(['cmd 0', 'cmd 1', 'cmd 2', 'cmd 3', 'cmd 4']);
    expect(button('and 2 more').getAttribute('aria-expanded')).toBe('false');
    await click('and 2 more', { detail: 1 });
    expect(commands()).toEqual(['cmd 0', 'cmd 1', 'cmd 2', 'cmd 3', 'cmd 4', 'cmd 5', 'cmd 6']);
    expect(trackLineRestShown).toHaveBeenCalledExactlyOnceWith('cards', 2);
    // The second click of a double click does not hide them again.
    await click('Show fewer', { detail: 2 });
    expect(commands()).toHaveLength(7);
    await click('Show fewer', { detail: 1 });
    expect(commands()).toHaveLength(5);
    expect(answers()).toEqual([]);
  });

  it('works by keyboard: the focus stays on the button, and in the strip once it goes away', async () => {
    seven();
    render(<WallScreen />);
    await press('and 2 more');
    expect(commands()).toHaveLength(7);
    expect(document.activeElement).toBe(button('Show fewer'));
    apply(agent('A0'));
    apply(agent('A1'));
    expect(commands()).toHaveLength(5);
    expect(within(strip()).queryByRole('button', { name: /more|fewer/ })).toBeNull();
    expect(document.activeElement).toBe(strip());
  });

  it('says nothing of more when all of them fit', () => {
    seed(...Array.from({ length: 5 }, (_, i) => asks(`A${i}`, `cmd ${i}`)));
    render(<WallScreen />);
    expect(commands()).toHaveLength(5);
    expect(within(strip()).queryByRole('button', { name: /more/ })).toBeNull();
  });
});

describe('AnswerStrip: where it sits', () => {
  it('lifts the toasts only while it is at the bottom, not when a narrow window has it above the columns', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(136);
    const top = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'answer-strip' ? stripTop : 300;
    });
    let stripTop = 700;
    const lift = () => document.documentElement.style.getPropertyValue('--toast-lift');
    seed(asks('A'));
    const wide = render(<WallScreen />);
    expect(lift()).toBe('136px');
    wide.unmount();
    stripTop = 200;
    render(<WallScreen />);
    expect(lift()).toBe('0px');
    height.mockRestore();
    top.mockRestore();
  });
});

describe('AnswerStrip: light', () => {
  it('focus or hover on a card lights up its agents and dims the others', async () => {
    seed(asks('A'), asks('B'), agent('Q', { status: 'has-question' }), agent('Busy'));
    render(<WallScreen />);
    act(() => button('Allow for both').focus());
    expect(light('lit')).toEqual(['A', 'B']);
    expect(light('dimmed')).toEqual(['Q', 'Busy']);
    // One more agent asks the same while the card is pointed at.
    apply(asks('Busy'));
    await waitFor(() => expect(light('lit')).toEqual(['A', 'B', 'Busy']));
    act(() => button('Allow for all 3').blur());
    expect(light('dimmed')).toEqual([]);
    const question = button('Answer').closest('li')!;
    fireEvent.pointerEnter(question);
    expect(light('lit')).toEqual(['Q']);
    // It goes away under the pointer.
    apply(agent('Q'));
    expect(light('dimmed')).toEqual([]);
  });

  it('a status chip lights up the cards of its agents too', () => {
    seed(asks('A'), agent('Q', { status: 'has-question' }));
    render(<WallScreen />);
    act(() => useWall.getState().point('question'));
    expect([...strip().querySelectorAll('[data-lit]')].map((c) => (c as HTMLElement).dataset.card)).toEqual(['question']);
  });

  it('Y does not answer the row selected before the card had the focus', () => {
    seed(asks('Selected', 'pnpm db:migrate'), agent('Q', { status: 'has-question' }));
    render(<WallScreen />);
    act(() => screen.getByRole('button', { name: /^Selected: / }).focus());
    act(() => button('Answer').focus());
    act(() => void fireEvent.keyDown(document.activeElement!, { key: 'y' }));
    expect(answers()).toEqual([]);
  });
});

it.each(['permission', 'limit', 'merge', 'review'])('the usage event takes the kind of card (%s) and a count bucket, nothing else', (card) => {
  const event = { card, agents: '2-5' };
  expect(validateTelemetryEvent('wall_line_answered', event, 'renderer')).toEqual({ name: 'wall_line_answered', props: event });
  expect(validateTelemetryEvent('wall_line_answered', { card: 'pnpm install', agents: '1' }, 'renderer')).toBeNull();
  const refused = { card: 'permission', agents: '1', answer: 'deny' };
  expect(validateTelemetryEvent('wall_line_answered', refused, 'renderer')).toEqual({ name: 'wall_line_answered', props: refused });
  expect(validateTelemetryEvent('wall_line_answered', { ...refused, answer: 'pnpm install' }, 'renderer')).toBeNull();
});

it('the usage event for what the strip left out takes which of the two and a count bucket, nothing else', () => {
  for (const what of ['cards', 'rows']) expect(validateTelemetryEvent('wall_line_rest_shown', { what, count: '2-5' }, 'renderer')).toEqual({ name: 'wall_line_rest_shown', props: { what, count: '2-5' } });
  expect(validateTelemetryEvent('wall_line_rest_shown', { what: 'Coupon field', count: '1' }, 'renderer')).toBeNull();
});

it('by touch, three cards are all there, and each is answered by its own button', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.split(', ').includes('(pointer: coarse)'), addEventListener: () => undefined, removeEventListener: () => undefined }));
  try {
    seed(asks('Cart', 'pnpm install'), asks('Search', 'pnpm build'), asks('Login', 'rm -rf dist'));
    await show();
    const of = (command: string) => within(within(strip()).getAllByRole('listitem').find((li) => li.textContent!.includes(command))!);
    expect(cards()).toHaveLength(3);
    await act(async () => void fireEvent.click(of('pnpm build').getByRole('button', labelled('Allow')), { detail: 0 }));
    await act(async () => void fireEvent.click(of('rm -rf dist').getByRole('button', labelled('Deny')), { detail: 0 }));
    await act(async () => void fireEvent.click(of('pnpm install').getByRole('button', labelled('Allow')), { detail: 0 }));
    expect(answers()).toEqual([once('Search'), denied('Login'), once('Cart')]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('the Vault', () => {
  const since = new Date().setHours(14, 2, 0, 0);
  const waits = (title: string, patch: Partial<AgentSummary> = {}) => agent(title, { status: 'needs-permission', pendingPermission: undefined, vaultWait: { since, locked: true }, ...patch });
  const state = (s: 'none' | 'locked' | 'unlocked') => useVault.setState({ status: s === 'unlocked' ? { state: s, runningSince: 1, unlockedSince: 2 } : { state: s, runningSince: 1 }, dialog: null });
  afterEach(() => {
    vaultRequests = [];
    useVault.setState({ status: null, dialog: null });
  });

  it('locked: one card for every agent that waits, also of a project that is not on screen; Unlock opens the dialog', async () => {
    seed(waits('Publish'), waits('Nightly', { projectId: 'billing-api', status: 'turn-ended', vaultWait: { since, locked: true, noAnswer: true } }), waits('Retry'));
    useScope.setState({ scope: 'oide' });
    state('locked');
    await show();
    expect(cards()).toEqual([expect.stringContaining('Vault locked, 3 agents wait')]);
    await click('Unlock…');
    expect(useVault.getState().dialog).toBe('unlock');
    expect(trackLineAnswered).toHaveBeenLastCalledWith('vault', 3);
    expect(answers()).toEqual([]);
  });

  it('locked and nobody waits: the quiet card, and what the strip says without it', async () => {
    seed(agent('At work'));
    state('locked');
    await show();
    expect(cards()).toEqual([expect.stringContaining('No agent waits for it yet.'), 'Nothing waits for you. The line runs on its own.']);
  });

  it('no access: names the entry, and Answer opens the request in Focus without answering', async () => {
    seed(waits('Publish', { vaultWait: { since, locked: false, requestId: 'v1' } }));
    vaultRequests = [{ id: 'v1', agent: { id: 'id-Publish', name: 'Publish' }, entry: { id: 'e1', name: 'npm publish token', kind: 'token' } }];
    state('unlocked');
    await show();
    await waitFor(() => expect(cards()).toEqual(['1 wants npm publish tokenPublish has no access to it. Waiting since 14:02.Answer']));
    expect(within(strip()).queryByRole('button', { name: /Allow/ })).toBeNull();
    await click('Answer');
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'id-Publish' } });
    expect(sent('vault.answerRequest')).toEqual([]);
  });

  it('without a vault nothing is there, and nothing is asked', async () => {
    seed(agent('At work'));
    state('none');
    await show();
    expect(cards()).toEqual(['Nothing waits for you. The line runs on its own.']);
    expect(invoke.mock.calls.filter(([c]) => c.startsWith('vault.'))).toEqual([]);
  });
});
