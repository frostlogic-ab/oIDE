// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, type AgentEvent, type AgentSummary, type OrchestratorStatus, type PermissionRequest } from '@oide/protocol';

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => (command === 'agents.events' ? [] : null));
vi.mock('../../lib/bridge', () => ({
  oide: { invoke: (command: string, input?: unknown) => invoke(command, input), on: () => () => {} },
  invokeOr: async (command: string, input: unknown, fallback: unknown) => (await invoke(command, input)) ?? fallback,
  ipcErrorMessage: (e: unknown) => String(e),
}));

const { OrchestratorPanel, WAITING_MARK } = await import('./OrchestratorPanel');
const { useOrchestrator } = await import('../../stores/orchestrator');
const { useAgents } = await import('../../stores/agents');
const { useRouter } = await import('../../stores/router');
const { useSettings } = await import('../../stores/settings');
const { formatResetTime } = await import('../../lib/format');
const { agents } = await import('../../lib/mock/fixtures');
const { useKeymapScope } = await import('../../lib/useKeymap');
const { keymap } = await import('../../lib/keymap');

const status = (patch: Partial<OrchestratorStatus> = {}): OrchestratorStatus => ({
  state: 'working',
  agentId: 'o1',
  voiceMode: 'local',
  presentation: 'drive',
  realtimeKeys: { 'openai-realtime': false, 'gemini-live': false },
  ...patch,
});

const said = (seq: number, text: string): AgentEvent => ({ type: 'user-text', text, agentId: 'o1', seq, ts: seq }) as AgentEvent;

beforeEach(() => {
  invoke.mockClear();
  useAgents.setState({ byId: {}, order: [], events: { o1: [said(1, 'Write a feature card for offline sync.')] } });
  useOrchestrator.setState({ status: status(), plans: null });
});
afterEach(() => cleanup());

const transcript = () => within(screen.getByRole('list', { name: 'Orchestrator transcript' }));

describe('OrchestratorPanel: words that wait for the running turn', () => {
  it('shows a held message as the person’s line marked waiting, and drops the mark once it was sent', () => {
    render(<OrchestratorPanel variant="sidebar" />);
    // Main holds the second request while the first turn runs.
    act(() => useOrchestrator.getState().setStatus(status({ waiting: ['Also research how other editors sync.'] })));
    const held = transcript().getByText('Also research how other editors sync.').closest('li')!;
    expect(held).toHaveProperty('dataset.waiting', '');
    expect(within(held).getByText(WAITING_MARK)).toBeTruthy();
    expect(WAITING_MARK).toBe('waiting: read when the current step ends');
    // The sent line itself carries no mark.
    const first = transcript().getByText('Write a feature card for offline sync.').closest('li')!;
    expect(within(first).queryByText(WAITING_MARK)).toBeNull();

    // The turn ended: main sent the words (they are in its transcript now) and holds nothing.
    act(() => {
      useAgents.setState({ events: { o1: [said(1, 'Write a feature card for offline sync.'), said(2, 'Also research how other editors sync.')] } });
      useOrchestrator.getState().setStatus(status({ state: 'working' }));
    });
    expect(transcript().queryByText(WAITING_MARK)).toBeNull();
    expect(transcript().getAllByText('Also research how other editors sync.')).toHaveLength(1);
  });
});

describe('OrchestratorPanel: its own permission prompts', () => {
  const request = (requestId: string, patch: Partial<PermissionRequest> = {}): PermissionRequest => ({
    requestId,
    agentId: 'o1',
    toolName: 'Bash',
    input: { command: `echo ${requestId}` },
    summary: `Run echo ${requestId}`,
    createdAt: 0,
    ...patch,
  });
  const pend = (pendingPermission?: PermissionRequest) => {
    const o1: AgentSummary = { ...structuredClone(agents[0]!), id: 'o1', title: 'Orchestrator', kind: 'orchestrator', status: pendingPermission ? 'needs-permission' : 'running', pendingPermission };
    useAgents.setState({ byId: { o1 }, order: ['o1'] });
    useOrchestrator.setState({ status: status({ state: pendingPermission ? 'needs-you' : 'working' }) });
  };
  const answers = () => invoke.mock.calls.filter(([c]) => c === 'agents.answerPermission').map(([, input]) => input);

  it.each(['popover', 'sidebar'] as const)('%s: shows what is asked, and Allow once and Deny quote the exact request id; no Always', (variant) => {
    pend(request('r1'));
    render(<OrchestratorPanel variant={variant} />);
    const prompt = within(screen.getByRole('group', { name: 'Permission request' }));
    expect(prompt.getByText('echo r1')).toBeTruthy();
    expect(prompt.getAllByRole('button').map((b) => b.textContent)).toEqual(['Allow once', 'Deny']);
    fireEvent.click(prompt.getByRole('button', { name: 'Allow once' }));
    expect(answers()).toEqual([{ agentId: 'o1', answer: { requestId: 'r1', behavior: 'allow', always: false } }]);

    // A second prompt waited behind the first: it takes its place, and is answered on its own id.
    act(() => pend(request('r2')));
    expect(screen.queryByText('echo r1')).toBeNull();
    expect(screen.getByText('echo r2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(answers()).toHaveLength(2);
    expect(answers()[1]).toMatchObject({ agentId: 'o1', answer: { requestId: 'r2', behavior: 'deny' } });

    // Resolved: the prompt goes away.
    act(() => pend());
    expect(screen.queryByRole('group', { name: 'Permission request' })).toBeNull();
  });

  it('shows the questions of an AskUserQuestion and sends the chosen answers', () => {
    pend(request('q1', { toolName: 'AskUserQuestion', summary: 'Asks: Which board?', input: { questions: [{ question: 'Which board?', header: 'Board', multiSelect: false, options: [{ label: 'Backlog' }, { label: 'Bugs' }] }] } }));
    render(<OrchestratorPanel variant="popover" />);
    const form = within(screen.getByRole('form', { name: 'Question from the agent' }));
    expect(form.getByText('Which board?')).toBeTruthy();
    fireEvent.click(form.getByRole('radio', { name: 'Bugs' }));
    fireEvent.click(form.getByRole('button', { name: 'Send answer' }));
    expect(answers()).toEqual([{ agentId: 'o1', answer: { requestId: 'q1', behavior: 'allow', always: false, updatedInput: { answers: { 'Which board?': 'Bugs' } } } }]);
  });

  it('pinned beside the Wall: the Allow and Deny keys answer only the focused tile', () => {
    const tile = { 'permission.allow': vi.fn(), 'permission.deny': vi.fn() };
    function Wall() {
      useKeymapScope('wall', tile);
      return null;
    }
    pend(request('r1'));
    render(
      <>
        <Wall />
        <OrchestratorPanel variant="sidebar" />
      </>,
    );
    act(() => {
      keymap.trigger('permission.allow');
      keymap.trigger('permission.deny');
    });
    expect(tile['permission.allow']).toHaveBeenCalledTimes(1);
    expect(tile['permission.deny']).toHaveBeenCalledTimes(1);
    expect(answers()).toEqual([]);
  });
});

describe('OrchestratorPanel: Bypass on', () => {
  const setBypass = (bypassApprovals: boolean) =>
    useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator: { bypassApprovals } }) });
  afterEach(() => useSettings.setState({ settings: null }));

  it.each([
    ['popover', 'open', 'closed'],
    ['sidebar', 'pinned', 'pinned'],
  ] as const)('%s: shows only while Bypass all permissions is on, and opens Settings › Orchestrator', (variant, panel, after) => {
    setBypass(false);
    useOrchestrator.setState({ panel });
    useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
    render(<OrchestratorPanel variant={variant} />);
    expect(screen.queryByText('Bypass on')).toBeNull();

    act(() => setBypass(true));
    const badge = screen.getByRole('button', { name: /^Bypass on/ });
    expect(badge.textContent).toBe('Bypass on');
    fireEvent.click(badge);
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'orchestrator' } });
    // The popover makes room for the setting; a pinned panel stays.
    expect(useOrchestrator.getState().panel).toBe(after);

    act(() => setBypass(false));
    expect(screen.queryByText('Bypass on')).toBeNull();
  });
});

describe('OrchestratorPanel: voice paused', () => {
  const setSnooze = (snoozedUntil: number) =>
    useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: { snoozedUntil } }, permissions: {}, ui: {} }) });
  afterEach(() => {
    vi.useRealTimers();
    useSettings.setState({ settings: null });
  });

  it('says until when and where to resume, adds no button, and goes away when the pause ends', () => {
    vi.useFakeTimers();
    setSnooze(0);
    render(<OrchestratorPanel variant="sidebar" />);
    expect(screen.queryByText(/^Voice paused/)).toBeNull();
    const buttons = screen.getAllByRole('button').length;

    const until = Date.now() + 60_000;
    act(() => setSnooze(until));
    const line = screen.getByText(/^Voice paused/);
    expect(line.textContent).toBe(`Voice paused until ${formatResetTime(until)}. Resume from the bell in the status bar.`);
    expect(line.closest('button, a')).toBeNull();
    expect(within(line).queryByRole('button')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(buttons);

    act(() => void vi.advanceTimersByTime(59_000));
    expect(screen.queryByText(/^Voice paused/)).not.toBeNull();
    act(() => void vi.advanceTimersByTime(2_000));
    expect(screen.queryByText(/^Voice paused/)).toBeNull();
  });
});
