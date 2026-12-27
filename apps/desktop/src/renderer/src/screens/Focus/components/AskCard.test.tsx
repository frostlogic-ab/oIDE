// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, validateTelemetryEvent, type AgentVerification, type LandingMode, type MergePrediction, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { keymap } from '../../../lib/keymap';
import { projects, settings } from '../../../lib/mock/fixtures';
import { trackFocusAskAnswered } from '../../../lib/telemetry';
import { useAgents } from '../../../stores/agents';
import { useArchive } from '../../../stores/archive';
import { useMergePredictions } from '../../../stores/mergePrediction';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useScope } from '../../../stores/scope';
import { useSettings } from '../../../stores/settings';
import { useUi } from '../../../stores/ui';
import { useGit } from '../../SourceControl/gitStore';
import { resetDrafts, setDraft } from '../composerDrafts';
import FocusScreen from '../index';

vi.mock('../../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../../lib/telemetry')>()), trackFocusAskAnswered: vi.fn() }));

/** What main predicts for a merge; undefined: git could not say. */
let prediction: Partial<MergePrediction> | undefined;
/** Holds the next predictions back until it is called. */
let hold: Promise<void> | undefined;
let refuses: string | undefined;
let gitChanged: ((e: { projectId: string }) => void)[] = [];

const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  const id = (input as { agentId?: string } | undefined)?.agentId ?? '';
  switch (command) {
    case 'agents.answerPermission':
    case 'agents.resume':
      if (refuses) throw new Error(refuses);
      return { ok: true };
    case 'git.predictMerge':
      await hold;
      if (!prediction) throw new Error('[internal] git failed');
      return { agentId: id, status: 'clean', target: { branch: 'main', sha: 'c0ffee1' }, branchSha: 'beef', files: [], binary: [], submodules: [], behind: 0, ahead: 1, canAsk: true, computedAt: 1, ...prediction };
    case 'git.mergeLocal': {
      const agent = useAgents.getState().byId[id]!;
      useAgents.getState().remove(id);
      useArchive.getState().upsert({ ...agent, archived: { at: 5, reason: 'merged', worktreeRemoved: true } });
      return { ok: true, conflicts: [] };
    }
    case 'git.prAvailable':
      return { available: true };
    case 'agents.goal':
      return { projectId: 'oide', goal: 'A goal' };
    case 'artifacts.uses':
      return {};
    case 'agents.events':
    case 'git.diff':
    case 'artifacts.list':
    case 'extensions.installed':
    case 'extensions.enabledFor':
      return [];
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
installFallbackBridge({
  invoke: invoke as unknown as OideBridge['invoke'],
  on: ((channel: string, fn: (e: { projectId: string }) => void) => {
    if (channel === 'git.changed') gitChanged.push(fn);
    return () => void (gitChanged = gitChanged.filter((f) => f !== fn));
  }) as unknown as OideBridge['on'],
  platform: 'win32',
});

let made = 0;
const agent = (title: string, patch: Partial<AgentSummary> = {}): AgentSummary =>
  AgentSummary.parse({ id: `id-${title}`, projectId: 'oide', title, status: 'running', mode: 'default', model: 'opus', branch: `oide/${title}`, worktreePath: `/w/${title}`, createdAt: ++made, updatedAt: made, ...patch });
const asks = (title: string, input: unknown = { command: 'pnpm install' }, toolName = 'Bash', patch: Partial<AgentSummary> = {}): AgentSummary =>
  agent(title, { status: 'needs-permission', pendingPermission: { requestId: `r-${title}`, agentId: `id-${title}`, toolName, input, summary: 'a summary', suggestedRule: 'Bash(pnpm install)', createdAt: 1 }, ...patch });
const ready = (gate?: Partial<AgentVerification>, patch: Partial<AgentSummary> = {}): AgentSummary =>
  agent('Open', { status: 'ready-for-review', ...(gate ? { verification: { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'pass', startedAt: 1, finishedAt: 2, ...gate } as AgentVerification } : {}), ...patch });

/** Opens the first agent in Focus. */
const open = (...agents: AgentSummary[]) => {
  useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, a])), order: agents.map((a) => a.id), events: {}, loaded: true });
  useRouter.setState({ route: { screen: 'focus', params: { agentId: agents[0]!.id } }, back: [], forward: [] });
  render(<FocusScreen />);
};
const apply = (a: AgentSummary) => act(() => useAgents.getState().applySummary(a));
const sent = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, i]) => i);
const once = (title: string) => ({ agentId: `id-${title}`, answer: { requestId: `r-${title}`, behavior: 'allow', always: false } });
const main = () => within(screen.getByRole('main'));
const button = (name: string | RegExp) => main().getByRole('button', { name });
const click = async (el: HTMLElement) => {
  el.focus();
  await act(async () => void fireEvent.click(el));
};
const press = async (key: string) => act(async () => void fireEvent.keyDown(document.activeElement ?? document.body, { key }));
const field = () => screen.getByLabelText('Message this agent') as HTMLTextAreaElement;
const card = (name: string) => main().getByRole('region', { name });
const landing = (mode: LandingMode) => useSettings.setState({ settings: { ...settings, agents: { ...settings.agents, landing: { ...settings.agents.landing, mode: { oide: mode } } } } });

let detach: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  prediction = {};
  hold = undefined;
  refuses = undefined;
  gitChanged = [];
  resetDrafts();
  useMergePredictions.setState({ byAgent: {} });
  useGit.setState({ byProject: {} });
  useArchive.setState({ byId: {}, items: [], total: 0, count: 0 });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useScope.setState({ scope: 'all' });
  useUi.setState({ toasts: [] });
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
});

describe('AskCard: a permission', () => {
  it('shows the whole command, line breaks included, with Allow once, Always and Deny', () => {
    const command = `node -e "\n${'x'.repeat(400)}\nend"`;
    open(asks('Open', { command }));
    const prompt = main().getByRole('group', { name: 'Permission request' });
    expect(within(prompt).getByText('Wants to run')).toBeTruthy();
    expect(within(prompt).getByLabelText('What it asks for').textContent).toBe(command);
    expect(within(prompt).getAllByRole('button').map((b) => b.textContent)).toEqual(['Allow onceY', 'Always in oide', 'DenyD']);
  });

  it('Y answers only the open agent, with its exact request id', async () => {
    open(asks('Open'), asks('B'), asks('C'));
    await press('y');
    await press('y');
    expect(sent('agents.answerPermission')).toEqual([once('Open')]);
  });

  it('the group button answers each agent that asks the same with its own request id, once', async () => {
    open(asks('Open'), asks('B'), asks('C'), asks('Other', { command: 'pnpm install --force' }), asks('Elsewhere', undefined, 'Bash', { projectId: 'acme-web' }));
    const all = button('Allow for all 3 that ask this');
    await click(all);
    await press('y');
    expect(sent('agents.answerPermission')).toEqual([once('Open'), once('B'), once('C')]);
    expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['pnpm install allowed for 3 agents']);
    expect(trackFocusAskAnswered).toHaveBeenCalledExactlyOnceWith('allow-all', 3);
  });

  it('says "for both" for two, and has no group button when no other agent in the scope asks the same', () => {
    open(asks('Open'), asks('B'));
    expect(button('Allow for both that ask this')).toBeTruthy();
    // The list beside the card then shows no other agent of this project.
    act(() => useScope.setState({ scope: 'acme-web' }));
    expect(main().queryByRole('button', { name: /that ask this/ })).toBeNull();
  });

  it('shows the whole input of any other tool before it is allowed for several', () => {
    const input = { title: 'Same', body: 'the part that matters' };
    open(asks('Open', input, 'mcp__github__create_issue'), asks('B', input, 'mcp__github__create_issue'));
    expect(screen.getByLabelText('What it asks for').textContent).toBe(JSON.stringify(input, null, 2));
  });

  it.each<[string, unknown]>([
    ['mcp__oide__agents_start', { title: 'New', goal: 'Do it' }],
    ['ExitPlanMode', { plan: '# Plan' }],
    ['AskUserQuestion', { questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }],
  ])('%s has no group button: it is read in full and answered one by one', (toolName, input) => {
    open(asks('Open', input, toolName), asks('B', input, toolName));
    expect(main().queryByRole('button', { name: /that ask this/ })).toBeNull();
  });

  it('a click moves the focus to the message field; a key from elsewhere leaves it, so N still goes on', async () => {
    open(asks('Open'));
    await click(button(/^Allow once/));
    apply(agent('Open'));
    expect(document.activeElement).toBe(field());
    cleanup();
    open(asks('Open'));
    await press('y');
    apply(agent('Open'));
    expect(document.activeElement).not.toBe(field());
  });

  it('an answer that did not go through can be given again', async () => {
    refuses = '[internal] no';
    open(asks('Open'));
    await click(button(/^Allow once/));
    refuses = undefined;
    await click(button(/^Allow once/));
    expect(sent('agents.answerPermission')).toHaveLength(2);
  });
});

describe('AskCard: a plan or a question', () => {
  it('a plan keeps its own answers', async () => {
    open(asks('Open', { plan: '# The plan\n\nDo it.' }, 'ExitPlanMode'));
    const prompt = main().getByRole('group', { name: 'Plan approval' });
    expect(within(prompt).getByLabelText('Plan').textContent).toContain('The plan');
    await click(button('Start, ask before edits'));
    expect(sent('agents.answerPermission')).toEqual([{ agentId: 'id-Open', answer: { requestId: 'r-Open', behavior: 'allow', always: false, implementIn: 'default' } }]);
  });

  it('a question keeps its form, and its answer moves the focus to the message field', async () => {
    open(asks('Open', { questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }, 'AskUserQuestion'));
    fireEvent.click(main().getByRole('radio', { name: 'A' }));
    await click(button('Send answer'));
    expect(sent('agents.answerPermission')).toEqual([{ agentId: 'id-Open', answer: { requestId: 'r-Open', behavior: 'allow', always: false, updatedInput: { answers: { 'Which one?': 'A' } } } }]);
    apply(agent('Open'));
    expect(document.activeElement).toBe(field());
  });
});

describe('AskCard: stopped with an error', () => {
  const failed = (patch: Partial<AgentSummary> = {}) => agent('Open', { status: 'error', error: 'API Error: 500 upstream', exitCode: 1, ...patch });

  it('gives the real reason and resumes', async () => {
    open(failed());
    const text = card('Stopped with an error').textContent;
    expect(text).toContain('API Error: 500 upstream');
    expect(text).toContain('Its work is kept. Resume starts the session again where it left off.');
    await click(within(card('Stopped with an error')).getByRole('button', { name: 'Resume' }));
    expect(sent('agents.resume')).toEqual([{ agentId: 'id-Open' }]);
    apply(agent('Open'));
    expect(document.activeElement).toBe(field());
  });

  it('says why it cannot be resumed, and then does not say the work is kept', () => {
    open(failed({ resumeBlocked: 'Its worktree was deleted.' }));
    const at = card('Stopped with an error');
    expect(at.textContent).toContain('It cannot be resumed. Its worktree was deleted.');
    expect(at.textContent).not.toContain('Its work is kept');
    expect(within(at).queryByRole('button')).toBeNull();
  });

  it('over its budget as well: the budget note stays, and only its Continue resumes', () => {
    open(failed({ budget: { tokens: 3e6, workingMs: 1, maxTokens: 2e6, maxMs: 1e7, budgets: 1, over: { kind: 'tokens', at: 1 } } }));
    expect(main().getByRole('note', { name: 'Over its budget' })).toBeTruthy();
    expect(button('Continue')).toBeTruthy();
    expect(within(card('Stopped with an error')).queryByRole('button')).toBeNull();
  });
});

describe('AskCard: ready', () => {
  it('merges after the confirm, through the shared action, and the message field then says why it is closed', async () => {
    open(ready({}));
    const at = await main().findByRole('region', { name: 'Ready to merge' });
    await waitFor(() => expect(at.textContent).toContain('Checks and review passed. No conflicts with main.'));
    expect(within(at).queryByRole('button', { name: 'Open PR' })).toBeNull();
    await click(within(at).getByRole('button', { name: 'Merge' }));
    expect(sent('git.mergeLocal')).toEqual([]);
    await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(sent('git.mergeLocal')).toEqual([{ agentId: 'id-Open', unread: true }]));
    expect(field().placeholder).toBe('Merged. This session is read-only.');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Merged. This session is read-only.' })));
  });

  it.each<[string, AgentSummary, string | undefined, RegExp]>([
    ['no gate ran', ready(), undefined, /passed/],
    ['the checks were skipped', ready({ checks: 'skipped', reviewer: 'off' }), 'No checks ran.', /passed/],
    ['only the review ran', ready({ checks: 'skipped' }), 'No checks ran. Review passed.', /[Cc]hecks (and review )?passed/],
    ['only the checks ran', ready({ reviewer: 'off' }), 'Checks passed.', /review passed/i],
    ['the gate failed', ready({ state: 'failed', reviewer: 'fail' }), undefined, /passed/],
  ])('says only what ran and passed: %s', async (_, a, says, never) => {
    open(a);
    const at = (await main().findByRole('group', { name: 'Suggested actions' })).closest('section')!;
    await waitFor(() => expect(at.textContent).toContain('No conflicts with main.'));
    if (says) expect(at.textContent).toContain(says);
    expect(at.textContent).not.toMatch(never);
  });

  it('claims "No conflicts" only from an answer git gave now, not from one another screen kept', async () => {
    const kept = { agentId: 'id-Open', status: 'clean', target: { branch: 'main', sha: '1' }, files: [], binary: [], submodules: [], behind: 0, ahead: 1, canAsk: true, computedAt: 1 } as MergePrediction;
    useMergePredictions.setState({ byAgent: { 'id-Open': { prediction: kept, loading: false } } });
    prediction = undefined;
    open(ready());
    await waitFor(() => expect(useMergePredictions.getState().byAgent['id-Open']?.error).toBeTruthy());
    expect(main().queryByText(/No conflicts/)).toBeNull();
  });

  it('takes the claim back when the project changes, until git answers again', async () => {
    open(ready({}));
    await main().findByText(/No conflicts with main/);
    act(() => gitChanged.forEach((fn) => fn({ projectId: 'oide' })));
    expect(main().queryByText(/No conflicts/)).toBeNull();
    prediction = { status: 'conflicts', files: ['a.ts'] };
    await main().findByText('Would conflict with main in 1 file.', undefined, { timeout: 2000 });
    expect(main().queryByRole('button', { name: 'Merge' })).toBeNull();
    expect(main().getByRole('link', { name: 'Review diff' })).toBeTruthy();
  });

  it('a branch without commits claims nothing about conflicts', async () => {
    prediction = { ahead: 0 };
    open(ready({}));
    await main().findByRole('button', { name: 'Open PR' });
    expect(card('Ready for review').textContent).not.toContain('No conflicts');
  });

  it('offers no Merge where the project lands work another way, and says how it lands', async () => {
    landing('pull_request');
    open(ready({}));
    expect(await main().findByRole('button', { name: 'Open PR' })).toBeTruthy();
    expect(main().queryByRole('button', { name: 'Merge' })).toBeNull();
    expect(screen.getByTestId('landing-note').textContent).toBe('Will land as a pull request');
  });

  it('while the gate runs it says so, not that the work is ready', async () => {
    open(ready({ state: 'reviewing', reviewer: 'running' }));
    expect((await main().findByRole('region', { name: 'In review' })).textContent).not.toMatch(/passed|Ready/);
  });
});

describe('AskCard: one ask at a time', () => {
  it('nothing for an agent at work', () => {
    open(agent('Open'), asks('B'));
    expect(main().queryByRole('group', { name: /request|approval|actions/ })).toBeNull();
    expect(main().queryByRole('button', { name: /Allow|^Merge$/ })).toBeNull();
    expect(field().disabled).toBe(false);
  });

  it('a request goes before an error', () => {
    open(asks('Open', undefined, 'Bash', { status: 'error', error: 'boom' }));
    expect(main().getByRole('group', { name: 'Permission request' })).toBeTruthy();
    expect(main().queryByText('Stopped with an error')).toBeNull();
  });
});

describe('the message field says why it takes no message', () => {
  it('queued, also over a draft', () => {
    setDraft('id-Open', 'half a thought');
    open(agent('Open', { status: 'queued' }));
    expect(field().disabled).toBe(true);
    expect(field().placeholder).toBe('It can take messages once it starts');
    expect(main().getByText('It can take messages once it starts')).toBeTruthy();
  });

  it('merged', async () => {
    useArchive.getState().upsert(ready({}, { archived: { at: 5, reason: 'merged', worktreeRemoved: true } }));
    useAgents.setState({ byId: {}, order: [], events: {}, loaded: true });
    useRouter.setState({ route: { screen: 'focus', params: { agentId: 'id-Open' } }, back: [], forward: [] });
    render(<FocusScreen />);
    expect(field().disabled).toBe(true);
    expect(field().placeholder).toBe('Merged. This session is read-only.');
  });
});

it('the telemetry event takes only which ask it was and a bucket of agents', () => {
  expect(validateTelemetryEvent('focus_ask_answered', { ask: 'allow-all', agents: '2-5' }, 'renderer')).not.toBeNull();
  expect(validateTelemetryEvent('focus_ask_answered', { ask: 'pnpm install', agents: '1' }, 'renderer')).toBeNull();
});
