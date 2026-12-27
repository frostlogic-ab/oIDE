// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateTelemetryEvent, type AgentSummary, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { keymap } from '../../../lib/keymap';
import { projects, settings } from '../../../lib/mock/fixtures';
import { lineAgents } from '../../../lib/mock/wall';
import { trackLineAnswered } from '../../../lib/telemetry';
import { useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useScope } from '../../../stores/scope';
import { useSettings } from '../../../stores/settings';
import { useUi } from '../../../stores/ui';
import { allowAll } from '../actions';
import WallScreen from '../index';
import { useWall } from '../wallState';
import { askGroups, type AskedRequest } from './asks';

vi.mock('../../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../../lib/telemetry')>()), trackLineAnswered: vi.fn() }));

/** Agents whose answer or resume main refuses, with what it says. */
let refuses: Record<string, string> = {};
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command === 'agents.answerPermission' || command === 'agents.resume') {
    const { agentId } = input as { agentId: string };
    if (refuses[agentId]) throw new Error(refuses[agentId]);
    return { ok: true };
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
const seed = (...agents: AgentSummary[]) =>
  useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, a])), order: agents.map((a) => a.id), events: {}, loaded: true, loadError: null, loading: false });
const apply = (a: AgentSummary) => act(() => useAgents.getState().applySummary(a));
/** What the strip would hand over for the agents as they are now. */
const seen = (): AskedRequest[] => askGroups(Object.values(useAgents.getState().byId)).flatMap((g) => (g.kind === 'permission' ? g.asked : []));

const sent = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, i]) => i);
const answers = () => sent('agents.answerPermission');
const once = (title: string) => ({ agentId: `id-${title}`, answer: { requestId: `r-${title}`, behavior: 'allow', always: false } });
const strip = () => screen.getByRole('region', { name: 'What clears the most' });
const button = (name: string) => within(strip()).getByRole('button', { name });
const cards = () => within(strip()).getAllByRole('listitem').map((li) => li.textContent);
const light = (value: 'lit' | 'dimmed') => [...document.querySelectorAll(`[data-light=${value}]`)].map((r) => r.textContent);
const toasts = () => useUi.getState().toasts;
const click = async (name: string, init?: MouseEventInit) => {
  await act(async () => void fireEvent.click(button(name), init));
};

let detach: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  refuses = {};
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
    expect(await allowAll(seen())).toEqual({ allowed: ['id-A', 'id-B', 'id-C'], missed: [] });
    expect(answers()).toEqual([once('A'), once('B'), once('C')]);
  });

  it('skips a request that was answered, replaced or changed since, and an agent that is gone', async () => {
    seed(asks('Same'), asks('Answered'), asks('Next request'), asks('Changed'), asks('Gone'));
    const drawn = seen();
    const b = asks('Next request');
    seed(asks('Same'), agent('Answered'), { ...b, pendingPermission: { ...b.pendingPermission!, requestId: 'r-2' } }, asks('Changed', 'rm -rf /'));
    const result = await allowAll(drawn);
    expect(answers()).toEqual([once('Same')]);
    expect(result.allowed).toEqual(['id-Same']);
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

describe('AnswerStrip: requests', () => {
  it('one click allows all of them, says so without an Undo, and leaves them highlighted', async () => {
    seed(asks('A'), asks('B'), asks('C'), agent('Busy'));
    render(<WallScreen />);
    expect(cards()).toEqual(['3 want pnpm install3 agents carry on.Allow for all 3']);
    await click('Allow for all 3');
    expect(answers()).toEqual([once('A'), once('B'), once('C')]);
    expect(toasts()).toMatchObject([{ message: 'pnpm install allowed for 3 agents', level: 'success' }]);
    expect(toasts()[0]!.action).toBeUndefined();
    expect(Object.keys(useWall.getState().highlighted)).toEqual(['id-A', 'id-B', 'id-C']);
    // The highlight takes neither the selection nor the focus.
    expect(useWall.getState().focusedId).toBeNull();
    expect(trackLineAnswered).toHaveBeenCalledExactlyOnceWith('permission', 3);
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
    const first = within(strip()).getAllByRole('button', { name: 'Allow' })[0]!;
    act(() => first.focus());
    await act(async () => void fireEvent.click(first));
    apply(agent('A'));
    expect(document.activeElement).toBe(strip());
  });

  it('the same request of two projects is two cards, each with its project', () => {
    seed(asks('A'), asks('B', undefined, { projectId: 'billing-api' }));
    render(<WallScreen />);
    expect(cards()).toEqual(['1 wants pnpm install1 agent carries on in oide.Allow', '1 wants pnpm install1 agent carries on in billing-api.Allow']);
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

  it('Resume resumes each one, says so without an Undo, and says which could not', async () => {
    seed(agent('Keys', { status: 'error' }), agent('Report', { status: 'error' }), agent('Lost', { status: 'error', resumeBlocked: 'Its worktree was deleted.' }));
    refuses = { 'id-Report': '[internal] No session' };
    render(<WallScreen />);
    expect(cards()).toEqual(['2 stopped with an error2 agents carry on.Resume']);
    await click('Resume');
    expect(sent('agents.resume')).toEqual([{ agentId: 'id-Keys' }, { agentId: 'id-Report' }]);
    expect(toasts().map((t) => t.message)).toEqual(['Could not resume: No session', 'Keys resumed']);
    expect(toasts().every((t) => !t.action)).toBe(true);
    expect(Object.keys(useWall.getState().highlighted)).toEqual(['id-Keys']);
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
    seed(agent('A', { status: 'ready-for-review' }), agent('Busy'));
    render(<WallScreen />);
    expect(cards()).toEqual(['No request or question to answer. 1 agent waits for you in another way.']);
    act(() => useWall.getState().setQuery('Busy'));
    expect(cards()).toEqual(['None of the agents you searched for waits for you.']);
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

it('the usage event takes the kind of card and a count bucket, nothing else', () => {
  const event = { card: 'permission', agents: '2-5' };
  expect(validateTelemetryEvent('wall_line_answered', event, 'renderer')).toEqual({ name: 'wall_line_answered', props: event });
  expect(validateTelemetryEvent('wall_line_answered', { card: 'pnpm install', agents: '1' }, 'renderer')).toBeNull();
});
