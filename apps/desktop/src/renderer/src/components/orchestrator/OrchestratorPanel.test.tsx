// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_QUERY, TOUCH_QUERY } from '@oide/ui';
import { Settings, type AgentEvent, type AgentSummary, type OrchestratorStatus, type OrchestratorThreadInput, type PermissionRequest } from '@oide/protocol';

/** Main's stored thread, oldest first; the cursor counts the older events left. */
let stored: AgentEvent[] = [];
const thread = ({ before, limit }: OrchestratorThreadInput) => {
  const end = before === undefined ? stored.length : Number(before);
  const start = Math.max(0, end - limit);
  return { events: stored.slice(start, end).reverse(), ...(start > 0 ? { next: String(start) } : {}) };
};
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => (command === 'orchestrator.thread' ? thread(input as OrchestratorThreadInput) : null));
vi.mock('../../lib/bridge', () => ({
  oide: { invoke: (command: string, input?: unknown) => invoke(command, input), on: () => () => {} },
  invokeOr: async (command: string, input: unknown, fallback: unknown) => (await invoke(command, input)) ?? fallback,
  ipcErrorMessage: (e: unknown) => String(e),
}));

/** Web mode's event stream comes back after a drop. */
const resumed = new Set<() => void>();
vi.mock('../../lib/web/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/web/bridge')>()),
  onWebResumed: (fn: () => void) => {
    resumed.add(fn);
    return () => resumed.delete(fn);
  },
}));

const { DIALOG_WAITS, OrchestratorPanel, WAITING_MARK } = await import('./OrchestratorPanel');
const { orchestratorLook, useOrchestrator } = await import('../../stores/orchestrator');
const { useAgents } = await import('../../stores/agents');
const { useRouter } = await import('../../stores/router');
const { useSettings } = await import('../../stores/settings');
const { useVoiceIn } = await import('../../lib/voice/voiceIn');
const { useVoiceSetup } = await import('../../lib/voice/voiceSetup');
const { formatDay, formatResetTime } = await import('../../lib/format');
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
  stored = [];
  useAgents.setState({ byId: {}, order: [], events: { o1: [said(1, 'Write a feature card for offline sync.')] } });
  useOrchestrator.setState({ status: status(), plans: null, draft: '', sendingDraft: false, returned: [], nextPresentation: null });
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

describe('OrchestratorPanel: a native dialog waits', () => {
  it('says so in place of Working, also once the turn was stopped, until the dialog is answered', () => {
    render(<OrchestratorPanel variant="sidebar" />);
    expect(transcript().getByText('Working…')).toBeTruthy();
    expect(DIALOG_WAITS).toBe('Waiting for your answer in the dialog');
    for (const state of ['working', 'idle'] as const) {
      act(() => useOrchestrator.getState().setStatus(status({ state, dialog: true })));
      expect(transcript().getByText(DIALOG_WAITS)).toBeTruthy();
      expect(transcript().queryByText('Working…')).toBeNull();
      // Said to screen readers in the header, and the top bar button shows its amber badge.
      expect(screen.getByText('Waits for you').getAttribute('aria-live')).toBe('polite');
      expect(orchestratorLook(useOrchestrator.getState())).toBe('confirm');
    }
    act(() => useOrchestrator.getState().setStatus(status()));
    expect(transcript().queryByText(DIALOG_WAITS)).toBeNull();
    expect(transcript().getByText('Working…')).toBeTruthy();
  });
});

describe('OrchestratorPanel: the draft', () => {
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the orchestrator' });
  const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
  const enter = () => fireEvent.keyDown(box(), { key: 'Enter' });
  const sends = () => invoke.mock.calls.filter(([c]) => c === 'orchestrator.send').map(([, input]) => (input as { text: string }).text);
  /** The next command (the send) waits until the test answers it. */
  const holdSend = () => {
    let answer!: { ok(): void; fail(): void };
    invoke.mockImplementationOnce(() => new Promise((resolve, reject) => (answer = { ok: () => resolve({ ok: true }), fail: () => reject(new Error('offline')) })));
    return { ok: () => act(async () => answer.ok()), fail: () => act(async () => answer.fail()) };
  };

  it('a sent message clears it, also when the panel closed meanwhile', async () => {
    const { unmount } = render(<OrchestratorPanel variant="sidebar" />);
    type('Tidy the board');
    const main = holdSend();
    enter();
    unmount();
    await main.ok();
    render(<OrchestratorPanel variant="popover" />);
    expect(sends()).toEqual(['Tidy the board']);
    expect(box().value).toBe('');
  });

  it('a failed send keeps it, and it can be sent again', async () => {
    render(<OrchestratorPanel variant="sidebar" />);
    type('Tidy the board');
    const main = holdSend();
    enter();
    await main.fail();
    expect(box().value).toBe('Tidy the board');
    await act(async () => void enter());
    expect(sends()).toEqual(['Tidy the board', 'Tidy the board']);
    expect(box().value).toBe('');
  });

  it('opened again while it is being sent, it is not sent twice, and words typed after it stay', async () => {
    const { unmount } = render(<OrchestratorPanel variant="sidebar" />);
    type('Tidy the board');
    const main = holdSend();
    enter();
    unmount();
    render(<OrchestratorPanel variant="popover" />);
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    enter();
    type('Tidy the board and then');
    await main.ok();
    expect(sends()).toEqual(['Tidy the board']);
    expect(box().value).toBe(' and then');
  });

  describe('messages that waited when the person pressed Stop', () => {
    /** Main's answer to a stop: `returned`, with the messages it held. */
    const returned = (...texts: string[]) => act(() => useOrchestrator.getState().apply({ kind: 'returned', texts }));
    const interrupts = () => invoke.mock.calls.filter(([c]) => c === 'orchestrator.interrupt').map(([, input]) => input);

    it('one comes back to the box, and only Send sends it', async () => {
      render(<OrchestratorPanel variant="sidebar" />);
      const stop = screen.getByRole('button', { name: 'Stop' });
      expect(stop.title).toContain('Messages still waiting come back to the text box');
      await act(async () => stop.click());
      expect(interrupts()).toEqual([{ by: 'button' }]);
      returned('No, the other board');
      expect(box().value).toBe('No, the other board');
      expect(sends()).toEqual([]);
      await act(async () => void enter());
      expect(sends()).toEqual(['No, the other board']);
      expect(box().value).toBe('');
    });

    it('two and a draft, after Esc twice: all three, in order', async () => {
      render(<OrchestratorPanel variant="sidebar" />);
      type('And tell me when');
      fireEvent.keyDown(box(), { key: 'Escape' });
      await act(async () => void fireEvent.keyDown(box(), { key: 'Escape' }));
      expect(interrupts()).toEqual([{ by: 'esc' }]);
      returned('No, the other board', 'Then open it');
      expect(box().value).toBe('No, the other board\n\nThen open it\n\nAnd tell me when');
      expect(sends()).toEqual([]);
    });

    it('stopped by voice with the panel closed: they are there when it opens', () => {
      returned('No, the other board');
      render(<OrchestratorPanel variant="popover" />);
      expect(box().value).toBe('No, the other board');
      expect(sends()).toEqual([]);
    });

    it('stopped while a message is on its way: neither it nor what was typed after it is lost or doubled', async () => {
      render(<OrchestratorPanel variant="sidebar" />);
      type('No, the other board');
      const main = holdSend();
      enter();
      type('No, the other board and then');
      returned('First this', 'No, the other board');
      await main.ok();
      expect(box().value).toBe('First this\n\nNo, the other board\n\n and then');
    });

    it('Show me / In the background comes back as the choice, not as text', async () => {
      useOrchestrator.setState({ nextPresentation: 'background' });
      render(<OrchestratorPanel variant="sidebar" />);
      type('Tidy the board');
      await act(async () => void enter());
      expect(sends()).toEqual(['Tidy the board\n\n(in the background)']);
      returned(...sends());
      expect(box().value).toBe('Tidy the board');
      expect(useOrchestrator.getState().nextPresentation).toBe('background');
    });
  });
});

describe('OrchestratorPanel: why it stopped', () => {
  const stop = (patch: Partial<OrchestratorStatus>, variant: 'popover' | 'sidebar' = 'sidebar') => {
    useOrchestrator.setState({ status: status({ state: 'error', ...patch }), panel: variant === 'popover' ? 'open' : 'pinned' });
    return render(<OrchestratorPanel variant={variant} />);
  };
  const again = () => screen.getByRole('button', { name: 'Start again' });
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the orchestrator' });

  it('an error shows its reason, told to screen readers; Start again starts it, keeps the draft and takes the message away', async () => {
    stop({ stopKind: 'error', error: 'Claude Code CLI exited with code 1' });
    expect(screen.getByRole('alert').textContent).toBe('It stopped: Claude Code CLI exited with code 1');
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull();
    expect(box().placeholder).toBe('Type to start it again with a message…');
    fireEvent.change(box(), { target: { value: 'Half a thought' } });
    invoke.mockImplementationOnce(async () => status({ state: 'starting' }));
    again().focus();
    fireEvent.click(again());
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(invoke.mock.calls.filter(([c]) => String(c) === 'orchestrator.start')).toHaveLength(1);
    expect(invoke.mock.calls.filter(([c]) => String(c) === 'orchestrator.send')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
    expect(box().value).toBe('Half a thought');
    // The button is gone: the keyboard goes on in the text box.
    expect(document.activeElement).toBe(box());
  });

  it('a start that fails keeps the message and the draft, and can be tried again', async () => {
    stop({ stopKind: 'error', error: 'No' });
    fireEvent.change(box(), { target: { value: 'Half a thought' } });
    invoke.mockRejectedValueOnce(new Error('still broken'));
    fireEvent.click(again());
    expect(again()).toHaveProperty('disabled', true);
    await waitFor(() => expect(again()).toHaveProperty('disabled', false));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(box().value).toBe('Half a thought');
  });

  it('a plan limit says so with its reset time, or without one, never "error", and starts nothing by itself', () => {
    const at = Date.now() + 60 * 60_000;
    const { container } = stop({ stopKind: 'plan-limit', limitResetAt: at, error: 'API Error: 429' });
    expect(screen.getByRole('alert').textContent).toBe(`Your plan's limit is reached. It resets at ${formatResetTime(at)}.`);
    expect(screen.getByText('Plan limit reached')).toBeTruthy();
    expect(container.textContent).not.toMatch(/error/i);
    expect(again()).toBeTruthy();
    act(() => useOrchestrator.getState().setStatus(status({ state: 'error', stopKind: 'plan-limit' })));
    expect(screen.getByRole('alert').textContent).toBe("Your plan's limit is reached.");
    act(() => useOrchestrator.getState().setStatus(status({ state: 'error', stopKind: 'plan-limit', limitResetAt: Date.now() - 60_000 })));
    expect(screen.getByRole('alert').textContent).toMatch(/^Your plan's limit was reached\. It reset at /);
    expect(invoke.mock.calls.some(([c]) => String(c) === 'orchestrator.start')).toBe(false);
  });

  it('goes away once it works', () => {
    stop({ stopKind: 'plan-limit' });
    act(() => useOrchestrator.getState().setStatus(status({ state: 'working' })));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box().placeholder).toBe('Ask the orchestrator…');
  });

  it('a long reason is cut, as plain text, with the whole of it on demand', () => {
    const error = `<b>Broken</b>\n${'x'.repeat(500)}`;
    const { container } = stop({ stopKind: 'error', error });
    expect(screen.getByRole('alert').textContent).toMatch(/^It stopped: <b>Broken<\/b> x+…$/);
    expect(screen.getByRole('alert').textContent!.length).toBeLessThan(200);
    expect(container.querySelector('b')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    const hide = screen.getByRole('button', { name: 'Hide details' });
    expect(document.getElementById(hide.getAttribute('aria-controls')!)!.textContent).toBe(error);
    fireEvent.click(hide);
    expect(screen.queryByText(/x{500}/)).toBeNull();
  });

  it.each([
    ['cli-missing', 'claude', 'The Claude Code CLI was not found. Install it or set its path, then start again.', 'Claude Code settings', 'cli'],
    ['signed-out', 'codex', 'The Codex CLI is signed out. Sign in, then start again.', 'Codex settings', 'codex'],
    ['signed-out', 'antigravity', 'The Antigravity CLI is signed out. Sign in, then start again.', 'Antigravity settings', 'antigravity'],
  ] as const)('%s on %s links to the settings of that CLI', (stopKind, provider, text, link, section) => {
    // The CLI it runs on, whatever Settings › Orchestrator says for the next one.
    useAgents.setState({ byId: { o1: { ...structuredClone(agents[0]!), id: 'o1', kind: 'orchestrator', provider } } });
    stop({ stopKind, error: 'raw words' }, 'popover');
    expect(screen.getByRole('alert').textContent).toBe(text);
    fireEvent.click(screen.getByRole('button', { name: link }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section } });
    expect(useOrchestrator.getState().panel).toBe('closed');
  });
});

describe('OrchestratorPanel: a step that failed', () => {
  const step = (name: string, input: unknown, content: string, isError = true) =>
    useAgents.setState({
      events: {
        o1: [
          { type: 'tool-use', toolUseId: 't', name, input, agentId: 'o1', seq: 1, ts: 1 },
          { type: 'tool-result', toolUseId: 't', isError, content, agentId: 'o1', seq: 2, ts: 2 },
        ] as unknown as AgentEvent[],
      },
    });
  const landing = { command: 'settings.update', input: { patch: { agents: { landing: { mode: { p1: 'merge_main' } } } } } };

  it('a refused landing change shows why and opens How work lands of that project', () => {
    step('mcp__oide__oide_invoke', landing, JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'How work lands was not changed.' } }));
    render(<OrchestratorPanel variant="sidebar" />);
    expect(transcript().getByText('How work lands was not changed.')).toBeTruthy();
    expect(transcript().queryByText(/Could not:/)).toBeNull();
    fireEvent.click(transcript().getByRole('button', { name: /^Could not change Landing/ }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'landing', projectId: 'p1' } });
  });

  it('one without a place to open shows its reason as plain text, cut, and no link', () => {
    step('mcp__oide__oide_invoke', { command: 'notifications.pause', input: {} }, `<b>Not</b>\nnow. ${'x'.repeat(2000)}`);
    render(<OrchestratorPanel variant="sidebar" />);
    const line = transcript().getByText(/^Could not pause/).closest('li')!;
    expect(within(line).queryByRole('button')).toBeNull();
    const reason = within(line).getByText(/^<b>Not<\/b> now\. x+…$/);
    expect(reason.textContent!.length).toBeLessThanOrEqual(300);
    expect(line.querySelector('b')).toBeNull();
  });

  it('one that worked reads as before, with no reason', () => {
    step('mcp__oide__oide_invoke', landing, JSON.stringify({ ok: true, message: 'Saved' }), false);
    render(<OrchestratorPanel variant="sidebar" />);
    const link = transcript().getByRole('button', { name: 'Changed Landing on the Autopilot line: how work lands: merge into main' });
    expect(link.closest('li')!.textContent).toBe(link.textContent);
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

describe('OrchestratorPanel: one continuous thread', () => {
  const DAY = 86_400_000;
  /** Noon some days ago, so the day never depends on when the test runs. */
  const noon = (daysAgo: number) => new Date(new Date().setHours(12, 0, 0, 0)).getTime() - daysAgo * DAY;
  const at = (agentId: string, seq: number, ts: number, fields: Record<string, unknown>) => ({ agentId, seq, ts, ...fields }) as unknown as AgentEvent;
  const person = (agentId: string, seq: number, ts: number, text: string) => at(agentId, seq, ts, { type: 'user-text', text });
  /** A notice oIDE wrote and its quiet reply: no line. */
  const hidden = (agentId: string, from: number, n: number, ts: number) =>
    Array.from({ length: n }, (_, i) => at(agentId, from + i, ts, i % 2 ? { type: 'assistant-text', text: 'NOTHING_TO_SAY' } : { type: 'user-text', text: 'An agent finished.', origin: 'oide' }));
  const pages = () => invoke.mock.calls.filter(([c]) => c === 'orchestrator.thread').length;
  const list = () => screen.getByRole('list', { name: 'Orchestrator transcript' });
  const settled = () => waitFor(() => expect(screen.queryByText('Loading earlier messages…')).toBeNull());

  /** jsdom has no layout: each item is 50 px, the list shows 300 px. */
  function layout() {
    const items = (el: Element) => [...el.children];
    const spies = [
      vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
        return this.parentElement ? items(this.parentElement).indexOf(this) * 50 : 0;
      }),
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
        return items(this).length * 50;
      }),
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300),
    ];
    return () => spies.forEach((s) => s.mockRestore());
  }
  let restore = () => {};
  afterEach(() => {
    restore();
    restore = () => {};
  });
  const scrollTo = (top: number) => {
    list().scrollTop = top;
    fireEvent.scroll(list());
  };
  /** Where a line is on the screen. */
  const place = (text: string) => transcript().getByText(text).closest('li')!.offsetTop - list().scrollTop;

  it("shows the person's last message on opening, with 1,000 hidden events after it", async () => {
    stored = [person('o1', 1, noon(0), 'What is open?'), ...hidden('o1', 2, 1000, noon(0))];
    useAgents.setState({ events: { o1: stored.slice(-100) } });
    render(<OrchestratorPanel variant="popover" />);
    expect(await transcript().findByText('What is open?')).toBeTruthy();
    await settled();
    expect(transcript().queryByText(/NOTHING_TO_SAY/)).toBeNull();
  });

  it('scrolling up loads older lines past hidden ones and across agents, and keeps the place, to the first message', async () => {
    restore = layout();
    const earlier = [...Array.from({ length: 40 }, (_, i) => person('o0', i, noon(3) + i, `early ${i}`)), ...hidden('o0', 40, 700, noon(3) + 100)];
    stored = [...earlier, ...Array.from({ length: 300 }, (_, i) => person('o1', i, noon(1) + i, `late ${i}`))];
    useAgents.setState({ events: {} });
    render(<OrchestratorPanel variant="sidebar" />);
    await transcript().findByText('late 299');
    await settled();
    // Opened at the end, with enough lines: one page.
    expect(pages()).toBe(1);
    expect(list().scrollTop).toBe(list().scrollHeight);
    expect(transcript().queryByText('early 39')).toBeNull();

    scrollTo(100);
    const before = place('late 1');
    await transcript().findByText('early 39');
    await settled();
    expect(place('late 1')).toBe(before);
    // The two pages of hidden events alone did not stop it.
    expect(pages()).toBe(4);
    expect(transcript().getAllByRole('listitem').filter((li) => /early|late/.test(li.textContent)).map((li) => li.textContent)).toEqual([
      ...Array.from({ length: 40 }, (_, i) => `You: early ${i}`),
      ...Array.from({ length: 300 }, (_, i) => `You: late ${i}`),
    ]);
    // The start: nothing more to load.
    scrollTo(0);
    expect(pages()).toBe(4);
    // Days, and no mark where the new agent began.
    expect([...list().querySelectorAll('[data-day]')].map((d) => d.textContent)).toEqual([formatDay(noon(3)), 'Yesterday']);
  });

  it('a new reply keeps the place of a person who reads above, follows at the end, and their own words always show', async () => {
    restore = layout();
    stored = Array.from({ length: 40 }, (_, i) => person('o1', i, noon(0) + i, `line ${i}`));
    useAgents.setState({ events: { o1: stored } });
    render(<OrchestratorPanel variant="sidebar" />);
    await settled();
    const push = (e: AgentEvent) => act(() => useAgents.getState().applyBatch([e]));
    push(at('o1', 40, noon(0) + 40, { type: 'assistant-text', text: 'First.' }));
    expect(list().scrollTop).toBe(list().scrollHeight);
    scrollTo(500);
    push(at('o1', 41, noon(0) + 41, { type: 'assistant-text', text: 'Second.' }));
    expect(list().scrollTop).toBe(500);
    push(person('o1', 42, noon(0) + 42, 'And now?'));
    expect(list().scrollTop).toBe(list().scrollHeight);
  });

  it('keeps the thread when a new agent takes over and the store drops the old one, each event once', async () => {
    stored = [person('o1', 1, noon(0), 'Before')];
    useAgents.setState({ events: { o1: stored } });
    render(<OrchestratorPanel variant="sidebar" />);
    await settled();
    act(() => {
      useAgents.getState().remove('o1');
      useOrchestrator.setState({ status: status({ agentId: 'o2' }) });
      useAgents.getState().applyBatch([person('o2', 1, noon(0) + 5, 'After')]);
    });
    expect(transcript().getAllByRole('listitem').map((li) => li.textContent).slice(0, 2)).toEqual(['You: Before', 'You: After']);
    expect(transcript().getAllByText('Before')).toHaveLength(1);
  });

  it('web mode: once a dropped event stream is back, what was missed shows, however much, also after a try that failed', async () => {
    const line = (i: number) => person('o1', i, noon(0) + i, `line ${i}`);
    stored = Array.from({ length: 400 }, (_, i) => line(i));
    useAgents.setState({ events: { o1: stored.slice(-100) } });
    render(<OrchestratorPanel variant="sidebar" />);
    await settled();
    expect(pages()).toBe(1);
    const shown = () => transcript().getAllByRole('listitem').map((li) => /line (\d+)$/.exec(li.textContent)?.[1]).filter(Boolean).map(Number);
    const upTo = (last: number) => Array.from({ length: last - 99 }, (_, i) => i + 100);
    expect(shown()).toEqual(upTo(399));

    // Down: more than two pages of events that never arrive. Back: the first try fails, and a live event comes.
    stored = Array.from({ length: 1101 }, (_, i) => line(i));
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    invoke.mockRejectedValueOnce(new Error('unreachable'));
    await act(async () => resumed.forEach((fn) => fn()));
    act(() => useAgents.getState().applyBatch([line(1100)]));
    expect(shown()).toEqual([...upTo(399), 1100]);

    await act(async () => resumed.forEach((fn) => fn()));
    await waitFor(() => expect(shown()).toEqual(upTo(1100)));
    // Back to what it had, no further: pages down to 401, then the one that reaches 399.
    expect(pages()).toBe(1 + 1 + 3);
    cleanup();
    expect(resumed.size).toBe(0);
  });

  it('a page that cannot be read says so, and Try again loads it', async () => {
    stored = [person('o1', 0, noon(0), 'The first message')];
    useAgents.setState({ events: {} });
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    invoke.mockRejectedValueOnce(new Error('locked'));
    useOrchestrator.setState({ plans: { activeId: null, plans: [] } });
    render(<OrchestratorPanel variant="sidebar" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await transcript().findByText('The first message')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('OrchestratorPanel: the microphone button', () => {
  const row = () => screen.getByRole('textbox', { name: 'Message the orchestrator' }).parentElement!;
  afterEach(() => {
    useVoiceIn.setState({ state: 'idle', pressed: false });
    useVoiceSetup.setState({ status: null });
  });

  it.each(['popover', 'sidebar'] as const)('is in the message row, also on the desktop, and turns into Stop and send (%s)', (variant) => {
    render(<OrchestratorPanel variant={variant} />);
    expect(within(row()).getByRole('button', { name: 'Talk to the orchestrator' })).toBeTruthy();
    act(() => useVoiceIn.setState({ state: 'listening', pressed: true }));
    expect(within(row()).getByRole('button', { name: 'Stop and send' })).toBeTruthy();
    // What was typed keeps its own Send.
    expect(within(row()).getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('is not there where voice is not available', () => {
    useVoiceSetup.setState({ status: { available: false } as never });
    render(<OrchestratorPanel variant="popover" />);
    expect(within(row()).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Send']);
  });
});

describe('OrchestratorPanel on a phone and by touch', () => {
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the orchestrator' });
  const device = (...queries: string[]) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: queries.includes(query), addEventListener: () => undefined, removeEventListener: () => undefined }));
  const sent = () => invoke.mock.calls.filter(([c]) => c === 'orchestrator.send');
  beforeEach(() => useOrchestrator.setState({ panel: 'open' }));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useOrchestrator.setState({ panel: 'closed' });
  });

  it('opens without the keyboard on touch: the panel has the focus, not the text box; with a mouse the box has it', () => {
    device(TOUCH_QUERY);
    const { unmount } = render(<OrchestratorPanel variant="popover" />);
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Orchestrator' }));
    unmount();
    device();
    render(<OrchestratorPanel variant="popover" />);
    expect(document.activeElement).toBe(box());
  });

  it('Enter adds a line on touch and Send sends; no control names a key', async () => {
    device(PHONE_QUERY, TOUCH_QUERY);
    render(<OrchestratorPanel variant="popover" />);
    fireEvent.change(box(), { target: { value: 'Tidy the board' } });
    // Not prevented: the browser adds the line.
    expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(true);
    expect(sent()).toEqual([]);
    expect(document.body.innerHTML).not.toMatch(/Esc|\(Enter\)/);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })));
    expect(sent()).toHaveLength(1);
  });

  it('on a phone it is a sheet with Close and no pin; Esc closes it', () => {
    device(PHONE_QUERY, TOUCH_QUERY);
    render(<OrchestratorPanel variant="popover" />);
    const sheet = screen.getByRole('dialog', { name: 'Orchestrator' });
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    expect(screen.queryByRole('button', { name: /pin/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close the orchestrator panel' }));
    expect(useOrchestrator.getState().panel).toBe('closed');
    act(() => useOrchestrator.setState({ panel: 'open', status: status({ state: 'idle' }) }));
    fireEvent.keyDown(sheet, { key: 'Escape' });
    expect(useOrchestrator.getState().panel).toBe('closed');
  });

  it('elsewhere it keeps the pin and is not modal', () => {
    device();
    render(<OrchestratorPanel variant="popover" />);
    expect(screen.getByRole('button', { name: 'Pin as a sidebar' })).toBeTruthy();
    const panel = screen.getByRole('dialog', { name: 'Orchestrator' });
    expect(panel.hasAttribute('aria-modal')).toBe(false);
    expect(panel.hasAttribute('tabindex')).toBe(false);
  });

  it.each([true, false])('a link in the chat closes the panel where it covers the screen (phone: %s)', async (phone) => {
    device(...(phone ? [PHONE_QUERY] : []));
    const opened = [
      { type: 'tool-use', toolUseId: 't1', name: 'mcp__oide__ui_open', input: { target: 'artifact', id: 'art1' }, agentId: 'o1', seq: 2, ts: 2 },
      { type: 'tool-result', toolUseId: 't1', isError: false, content: JSON.stringify({ ok: true, id: 'art1', title: 'Landing page' }), agentId: 'o1', seq: 3, ts: 3 },
    ] as unknown as AgentEvent[];
    useAgents.setState({ events: { o1: [said(1, 'Open the landing page'), ...opened] } });
    render(<OrchestratorPanel variant="popover" />);
    fireEvent.click(transcript().getByRole('button', { name: /Landing page/ }));
    expect(useOrchestrator.getState().panel).toBe(phone ? 'closed' : 'open');
  });
});
