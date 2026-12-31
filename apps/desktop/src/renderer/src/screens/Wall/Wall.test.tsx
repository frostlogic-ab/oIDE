// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_QUERY, TOUCH_QUERY } from '@oide/ui';
import { summarizeTool, TIP_IDS, type AgentSummary, type AgentVerification, type CliInfo, type OideBridge, type TipId } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { agents, projects, settings } from '../../lib/mock/fixtures';
import { useAgents } from '../../stores/agents';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useLanding } from '../../stores/landing';
import { useProjects } from '../../stores/projects';
import { useNewProject } from '../../stores/newProject';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { useTerminals } from '../../stores/terminals';
import { resetTips } from '../../stores/tips';
import WallScreen from './index';
import { useWall } from './wallState';
import { GATE_TIPS, REVIEWER_TIP } from '../../lib/badgeTips';
import { useGit } from '../SourceControl/gitStore';
import { trackWallLimitOpened, trackWallSearch } from '../../lib/telemetry';
import { useUi } from '../../stores/ui';
import { useVault } from '../../stores/vault';

vi.mock('../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../lib/telemetry')>()), trackWallSearch: vi.fn(), trackWallLimitOpened: vi.fn() }));
// The Sketch canvas (a lazy chunk with Excalidraw) as a light stand-in: plain text, a canvas and Cancel.
vi.mock('../../components/SketchDialog', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="Sketch">
      <h2>Sketch</h2>
      <p>Draw something first.</p>
      <canvas data-testid="sketch-canvas" />
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </div>
  ),
}));

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  if (command === 'agents.answerPermission' || command === 'agents.send' || command === 'agents.compact' || command === 'agents.resume' || command === 'agents.stop' || command === 'agents.stopSubagent') return { ok: true };
  if (command === 'agents.archive') {
    const { agentId } = _input as { agentId: string };
    return { ...useAgents.getState().byId[agentId]!, archived: { at: Date.now(), reason: 'archived-by-user', worktreeRemoved: false } };
  }
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

let detach: () => void;

function seed() {
  const byId = Object.fromEntries(agents.map((a) => [a.id, structuredClone(a)]));
  useAgents.setState({ byId, order: agents.map((a) => a.id), events: {}, loaded: true });
  useProjects.setState({ list: projects, loaded: true });
  useSettings.setState({ settings });
  useScope.setState({ scope: 'all' });
  useWall.setState({ view: 'active', filter: 'all', query: '', searchFocusPending: false, focusedId: null, highlighted: {}, compactFor: null, seen: {}, reading: null });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
}

function tile(id: string): HTMLElement {
  return document.querySelector(`[data-agent-id="${id}"]`) as HTMLElement;
}

function press(key: string) {
  act(() => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key });
  });
}

beforeEach(() => {
  invoke.mockClear();
  seed();
  detach = keymap.attach(window);
});
afterEach(() => {
  cleanup();
  detach();
});


/** A badge's tooltip text: its accessible description (the kit's `Tooltip`). */
const tipOf = (el: Element) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent;

describe('a request for the Vault', () => {
  const REQUEST = {
    id: 'v1', at: 1, agent: { id: 'a-vault', name: 'Publish' }, project: { id: 'oide', name: 'oide' }, startedBy: { kind: 'person' }, unattended: false,
    entry: { id: 'e1', name: 'npm publish token', kind: 'token' }, use: { command: 'npm publish' }, outside: false, reason: 'Last step.',
  };
  const show = async (state: 'locked' | 'unlocked', patch: Partial<AgentSummary> = {}) => {
    const a = { ...structuredClone(agents[0]!), id: 'a-vault', title: 'Publish', status: 'needs-permission' as const, pendingPermission: undefined, subagents: [], vaultWait: { since: Date.now() - 60_000, locked: state === 'locked', ...(state === 'locked' ? {} : { requestId: 'v1' }) }, ...patch };
    useVault.setState({ status: state === 'locked' ? { state, runningSince: 1 } : { state, unlockedSince: 1, runningSince: 1 } });
    useAgents.setState((s) => ({ byId: { ...s.byId, [a.id]: a }, order: [...s.order, a.id] }));
    invoke.mockImplementation(async (command: string) => {
      if (command === 'vault.listRequests') return [REQUEST];
      if (command === 'vault.listEntries') return { entries: [], damaged: [] };
      if (command === 'vault.listAccess') return { access: [], damaged: [] };
      throw new Error(`[not_implemented] ${command}`);
    });
    render(<WallScreen />);
    await act(async () => {});
    return within(tile('a-vault'));
  };
  const original = invoke.getMockImplementation()!;
  afterEach(() => {
    invoke.mockImplementation(original);
    useVault.setState({ status: null });
  });

  it('shows what for, and only opens Focus: no button, Y or D answers it', async () => {
    const t = await show('unlocked');
    expect(t.getByRole('note', { name: 'Vault request' }).textContent).toBe('Wants to use npm publish tokennpm publish');
    expect(t.getAllByText(/^Waits for the vault/).length).toBeGreaterThan(0);
    expect(t.queryByRole('button', { name: /Allow|Deny|Always/ })).toBeNull();
    act(() => tile('a-vault').focus());
    press('y');
    press('d');
    expect(invoke.mock.calls.filter(([c]) => c === 'vault.answerRequest' || c === 'agents.answerPermission')).toEqual([]);
    fireEvent.click(t.getByRole('button', { name: 'Answer the vault request of Publish' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'a-vault' } });
  });

  it('a locked vault says so and names nothing; an ended turn still shows its request', async () => {
    const t = await show('locked');
    expect(t.getByRole('note', { name: 'Vault request' }).textContent).toBe('Wants to use something from the vault.The vault is locked. Unlock it to see what for.');
    cleanup();
    const ended = await show('unlocked', { status: 'turn-ended', vaultWait: { since: 1, locked: false, requestId: 'v1', noAnswer: true } });
    expect(ended.getByRole('note', { name: 'Vault request' }).textContent).toContain('npm publish token');
  });

  it('of an agent whose model key is in the locked vault: why it does not start, and Unlock on the tile', async () => {
    const t = await show('locked', { status: 'queued', vaultWait: { since: Date.now() - 60_000, locked: true, modelKey: true } });
    expect(t.getByRole('note', { name: 'Waits for the vault' }).textContent).toContain('The key of its model is in the vault.');
    fireEvent.click(t.getByRole('button', { name: 'Unlock the vault for Publish' }));
    expect(useVault.getState().dialog).toBe('unlock');
    useVault.setState({ dialog: null });
    cleanup();
    const token = await show('locked', { status: 'queued', vaultWait: { since: Date.now() - 60_000, locked: true, mcpTokens: true } });
    expect(token.getByRole('note', { name: 'Waits for the vault' }).textContent).toContain('The token of an MCP server it uses is in the vault.');
    cleanup();
    const both = await show('locked', { status: 'queued', vaultWait: { since: Date.now() - 60_000, locked: true, modelKey: true, mcpTokens: true } });
    expect(both.getByRole('note', { name: 'Waits for the vault' }).textContent).toContain('The key of its model and the token of an MCP server it uses are in the vault.');
  });
});

describe('Wall tiles', () => {
  it('an agent that worked in the project folder offers Review diff but no Open PR (no branch of its own)', () => {
    const base = structuredClone(agents[0]!);
    const local = { ...base, id: 'a-local', title: 'Fix in place', status: 'ready-for-review' as const, workIn: 'project-folder' as const, branch: undefined, pendingPermission: undefined, subagents: [], pr: undefined };
    useAgents.setState((s) => ({ byId: { ...s.byId, [local.id]: local }, order: [...s.order, local.id] }));
    render(<WallScreen />);
    const t = tile('a-local');
    expect(within(t).getByText('Review diff')).toBeTruthy();
    expect(within(t).queryByText('Open PR')).toBeNull();
  });

  it('a review tile says how many screenshots the agent handed over (ADR 0041)', () => {
    const a = useAgents.getState().byId['a-webhook']!;
    const evidence = [1, 2, 3].map((n) => ({ id: `ev-00000000000000000000000${n}`, caption: `Screen ${n}` }));
    useAgents.setState((s) => ({ byId: { ...s.byId, [a.id]: { ...a, review: { ...a.review!, evidence } } } }));
    render(<WallScreen />);
    expect(within(tile('a-webhook')).getByText('3 screenshots')).toBeTruthy();
    // Without evidence, nothing is said.
    expect(within(tile('a-bridge')).queryByText(/screenshot/)).toBeNull();
  });

  it('renders one tile per agent with its status', () => {
    render(<WallScreen />);
    expect(document.querySelectorAll('article[data-agent-id]')).toHaveLength(6);
    expect(within(tile('a-bridge')).getByText('Needs permission')).toBeTruthy();
    expect(within(tile('a-invoice')).getByText('Has a question')).toBeTruthy();
    expect(within(tile('a-webhook')).getByText('Ready for review')).toBeTruthy();
    expect(tile('a-shell').getAttribute('data-status')).toBe('running');
    expect(tile('a-shell').textContent).toMatch(/Running · 1\dm/);
    // Inline permission prompt, reply box and review actions
    expect(within(tile('a-bridge')).getByText('npm install node-pty')).toBeTruthy();
    expect(within(tile('a-bridge')).getByRole('button', { name: 'Always in oide' })).toBeTruthy();
    expect(within(tile('a-invoice')).getByLabelText(/Reply to Fix the flaky invoice test/)).toBeTruthy();
    expect(within(tile('a-invoice')).getByRole('button', { name: 'Sketch' }).parentElement!.previousElementSibling).toBe(within(tile('a-invoice')).getByRole('button', { name: 'Attach file' }));
    expect(within(tile('a-webhook')).getByRole('link', { name: 'Review diff' })).toBeTruthy();
    // Subagent chips summary, from the canvas
    expect(within(tile('a-shell')).getByRole('group', { name: 'Subagents: 2 of 3 running' })).toBeTruthy();
    // Status changes are announced
    expect(tile('a-bridge').querySelector('[aria-live="polite"]')?.textContent).toBe('Wire the Claude Code CLI bridge: Needs permission');
  });

  it("a review tile says how the project's checks oIDE ran went", () => {
    const a = useAgents.getState().byId['a-webhook']!;
    const run = a.checksRun!;
    render(<WallScreen />);
    expect(within(tile('a-webhook')).getByText('oIDE checks: 2 of 2 passed · 1 flaky')).toBeTruthy();
    const failed = { ...run, checks: [run.checks[0]!, { ...run.checks[1]!, status: 'failed' as const, exitCode: 1 }] };
    act(() => useAgents.getState().applySummary({ ...a, checksRun: failed }));
    expect(within(tile('a-webhook')).getByText('oIDE checks: 1 of 2 failed')).toBeTruthy();
    act(() => useAgents.getState().applySummary({ ...a, checksRun: { ...run, state: 'running' } }));
    expect(within(tile('a-webhook')).getByText('oIDE checks: running…')).toBeTruthy();
    act(() => useAgents.getState().applySummary({ ...a, checksRun: undefined }));
    expect(within(tile('a-webhook')).queryByText(/oIDE checks/)).toBeNull();
  });

  it('a tile says its work is being checked with main and others while it is in a landing batch', () => {
    const a = useAgents.getState().byId['a-webhook']!;
    const project = { projectId: a.projectId, push: true, queued: [] };
    useLanding.setState({ status: { paused: false, projects: [{ ...project, current: { agentId: a.id, step: 'batch-checking' }, batch: [a.id, 'other'] }] } });
    render(<WallScreen />);
    expect(within(tile('a-webhook')).getByText('Landing: being checked with main and 1 other')).toBeTruthy();
    expect(within(tile('a-webhook')).queryByText(/oIDE checks/)).toBeNull();
    act(() => useLanding.setState({ status: { paused: false, projects: [project] } }));
    expect(within(tile('a-webhook')).queryByTestId('landing-batch')).toBeNull();
    expect(within(tile('a-webhook')).getByText(/oIDE checks/)).toBeTruthy();
  });

  it('one banner for the line: agents held for the same failures show once, with their names and files', () => {
    const line = (agents: number): AgentVerification => ({ state: 'failed', round: 0, maxRounds: 3, checks: 'failed', reviewer: 'off', startedAt: 1, reason: 'The line has a problem.', line: { id: 'L1', agents, files: ['src/a.test.ts'] } });
    render(<WallScreen />);
    expect(screen.queryByTestId('line-alarm')).toBeNull();
    const ids = ['a-webhook', 'a-docs'];
    act(() => {
      for (const [i, id] of ids.entries()) useAgents.getState().applySummary({ ...useAgents.getState().byId[id]!, status: 'ready-for-review', verification: line(i + 2) });
    });
    const banners = screen.getAllByTestId('line-alarm');
    expect(banners).toHaveLength(1);
    expect(within(banners[0]!).getByText('The same tests fail in 3 agents.')).toBeTruthy();
    expect(within(banners[0]!).getByText('src/a.test.ts')).toBeTruthy();
    for (const id of ids) {
      const title = useAgents.getState().byId[id]!.title;
      expect(within(banners[0]!).getByRole('button', { name: title })).toBeTruthy();
      expect(within(tile(id)).getByText('Line problem')).toBeTruthy();
    }
  });

  it('"Run their checks again" asks main by the alarm id once, is busy while they run, and names who could not start', async () => {
    const real = invoke.getMockImplementation()!;
    let answer!: (v: unknown) => void;
    invoke.mockImplementation(async (command, input) => (command === 'verification.rerunLine' ? new Promise((r) => { answer = r; }) : real(command, input)));
    try {
      const held: AgentVerification = { state: 'failed', round: 0, maxRounds: 3, checks: 'failed', reviewer: 'off', startedAt: 1, line: { id: 'L1', agents: 2, files: ['src/a.test.ts'] } };
      const put = (id: string, verification: AgentVerification) => act(() => useAgents.getState().applySummary({ ...useAgents.getState().byId[id]!, status: 'ready-for-review', verification }));
      render(<WallScreen />);
      put('a-webhook', held);
      put('a-docs', held);
      const banner = () => screen.getByTestId('line-alarm');
      const button = () => within(banner()).getByRole('button', { name: /their checks/ }) as HTMLButtonElement;
      fireEvent.click(button());
      fireEvent.click(button());
      expect(invoke.mock.calls.filter(([c]) => c === 'verification.rerunLine')).toEqual([['verification.rerunLine', { lineId: 'L1' }]]);
      expect(button().disabled).toBe(true);
      // Main started one; the other's account is at its limit. The banner stays, busy, while the first one runs.
      put('a-webhook', { ...held, state: 'checking', checks: 'running' });
      await act(async () => answer({ started: ['a-webhook'], skipped: [{ agentId: 'a-docs', reason: 'limit' }] }));
      expect(button().disabled).toBe(true);
      const title = (id: string) => useAgents.getState().byId[id]!.title;
      expect(within(banner()).getByTestId('line-alarm-skipped').textContent).toBe(`Not started:${title('a-docs')}: its account is at its plan limit`);
      // Verified: it leaves the banner, and the button works again for the one still held.
      put('a-webhook', { ...held, state: 'verified', checks: 'passed', line: undefined });
      expect(within(banner()).queryByRole('button', { name: title('a-webhook') })).toBeNull();
      expect(within(banner()).getByRole('button', { name: title('a-docs') })).toBeTruthy();
      expect(button().disabled).toBe(false);
      put('a-docs', { ...held, state: 'verified', checks: 'passed', line: undefined });
      expect(screen.queryByTestId('line-alarm')).toBeNull();
    } finally {
      invoke.mockImplementation(real);
    }
  });

  it('a gate run waiting for room says "waiting for the machine"', () => {
    const a = useAgents.getState().byId['a-webhook']!;
    render(<WallScreen />);
    act(() =>
      useAgents.getState().applySummary({
        ...a,
        status: 'ready-for-review',
        verification: { state: 'checking', round: 0, maxRounds: 3, checks: 'running', reviewer: 'off', startedAt: 1 },
        checksRun: { ...a.checksRun!, state: 'queued', waiting: 'machine' },
      }),
    );
    expect(within(tile('a-webhook')).getByText('waiting for the machine')).toBeTruthy();
  });

  it('a tile of a gate batch says who it is checked with, that it waits for more, or that the culprit is looked for (ADR 0050)', () => {
    const a = useAgents.getState().byId['a-webhook']!;
    const { batch: _b, ...run } = a.checksRun!;
    const set = (checksRun: Partial<NonNullable<typeof a.checksRun>>) =>
      act(() => useAgents.getState().applySummary({ ...a, status: 'ready-for-review', verification: { state: 'checking', round: 0, maxRounds: 3, checks: 'running', reviewer: 'pending', startedAt: 1 }, checksRun: { ...run, ...checksRun } }));
    const line = () => within(tile('a-webhook')).getByTestId('verification-steps').textContent;
    render(<WallScreen />);
    set({ state: 'running', together: [a.id, 'b', 'c', 'd'] });
    expect(line()).toBe('Checks: together with 3 others · Review: waiting');
    set({ state: 'queued', waiting: 'batch', waitingUntil: Date.now() + 115_000 });
    expect(line()).toBe('Checks: waiting up to 2 min for more submissions · Review: waiting');
    // Bisecting: queued for a smaller group, or checked in one.
    const failedBatch = { id: 'b1', members: [a.id, 'b', 'c', 'd'], sha: 'abcdef0', culprits: [] };
    set({ state: 'queued', failedBatch });
    expect(line()).toBe('Checks: finding which change failed · Review: waiting');
    set({ state: 'running', together: [a.id, 'b'], failedBatch });
    expect(line()).toBe('Checks: finding which change failed · Review: waiting');
    set({ state: 'running' });
    expect(line()).toBe('Checks: running · Review: waiting');
  });

  it('shows rate-limited and error states', () => {
    const a = structuredClone(agents[0]!);
    useAgents.getState().applySummary({ ...a, id: 'a-rl', status: 'rate-limited', rateLimitResetAt: Date.now() + 3_600_000, createdAt: a.createdAt + 1 });
    useAgents.getState().applySummary({ ...a, id: 'a-err', status: 'error', exitCode: 3, error: 'boom', createdAt: a.createdAt + 2 });
    render(<WallScreen />);
    expect(within(tile('a-rl')).getByText('Paused by plan limit')).toBeTruthy();
    expect(within(tile('a-rl')).getByText(/does not retry on its own/)).toBeTruthy();
    expect(within(tile('a-err')).getByText('The claude process exited with code 3.')).toBeTruthy();
    expect(within(tile('a-err')).getByRole('button', { name: 'Resume' })).toBeTruthy();
  });

  it('updates only from the agents store', () => {
    render(<WallScreen />);
    act(() => useAgents.getState().applySummary({ ...useAgents.getState().byId['a-shell']!, status: 'ready-for-review' }));
    expect(within(tile('a-shell')).getByText('Ready for review')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review · 2' })).toBeTruthy();
  });

  it('shows a queued tile undimmed, with its label in ink-3 (readable), and the long mode name on the badge', () => {
    const a = structuredClone(agents[0]!);
    useAgents.getState().applySummary({ ...a, id: 'a-q', status: 'queued', mode: 'acceptEdits', pendingPermission: undefined, createdAt: a.createdAt + 1 });
    render(<WallScreen />);
    expect(tile('a-q').className).not.toMatch(/opacity-/);
    expect(within(tile('a-q')).getByText('Waiting for a free slot.')).toBeTruthy();
    expect(within(tile('a-q')).getByText('Edit automatically')).toBeTruthy();
    expect(within(tile('a-q')).queryByText(/across every account/)).toBeNull();
  });

  it('a queued tile says Max running is one limit across every account once there is a second Claude Code account', () => {
    useSettings.setState({ settings: { ...settings, accounts: { ...settings.accounts, list: [{ id: 'acc-work01', label: 'Work' }] } } });
    const a = structuredClone(agents[0]!);
    useAgents.getState().applySummary({ ...a, id: 'a-q', status: 'queued', pendingPermission: undefined, createdAt: a.createdAt + 1 });
    render(<WallScreen />);
    const text = within(tile('a-q')).getByText(/run at once on this computer, across every account/);
    expect(text.textContent).toMatch(/This one starts when another finishes\./);
    expect(text.textContent).not.toMatch(/on each Claude Code account|on its account/);
  });

  it('a queued tile links to the limit: Settings › Agents at Max running', () => {
    const a = structuredClone(agents[0]!);
    useAgents.getState().applySummary({ ...a, id: 'a-q', status: 'queued', pendingPermission: undefined, createdAt: a.createdAt + 1 });
    render(<WallScreen />);
    fireEvent.click(within(tile('a-q')).getByRole('button', { name: 'Settings › Agents' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents', anchor: 'max-running' } });
    expect(trackWallLimitOpened).toHaveBeenCalledExactlyOnceWith('tiles');
  });

  it('with no project open, offers the New project options and no Spawn agent (Spawn needs a project)', () => {
    useAgents.setState({ byId: {}, order: [] });
    useProjects.setState({ list: [], loaded: true });
    useNewProject.setState({ open: false, tab: 'open' });
    render(<WallScreen />);
    expect(screen.getByText('Start a project')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy(); // sidebar +
    expect(screen.queryByRole('button', { name: 'Spawn agent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clone repository' }));
    expect(useNewProject.getState()).toMatchObject({ open: true, tab: 'clone' });
    fireEvent.click(screen.getByRole('button', { name: 'New repository' }));
    expect(useNewProject.getState().tab).toBe('create');
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
    expect(useNewProject.getState().tab).toBe('open');
  });

  it('filters with the chips', () => {
    render(<WallScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Needs you · 2' }));
    expect([...document.querySelectorAll('article[data-agent-id]')].map((e) => e.getAttribute('data-agent-id')).sort()).toEqual(['a-bridge', 'a-invoice']);
  });
});

describe('Wall tile: paths that always need a person', () => {
  const flag = (id: string, over: Record<string, unknown> = {}) => {
    const a = useAgents.getState().byId[id]!;
    useAgents.setState({
      byId: { ...useAgents.getState().byId, [id]: { ...a, needsPerson: { count: 2, sample: [{ path: '.github/workflows/ci.yml', pattern: '.github/workflows/**', source: 'built-in' as const }], submittedAt: 1 }, ...over } },
    });
  };

  it('a review that touches such paths says "Needs a person" in amber with the file count, and counts under Needs you', () => {
    flag('a-webhook');
    render(<WallScreen />);
    const badge = within(tile('a-webhook')).getByText('Needs a person');
    expect(tipOf(badge)).toBe(`2 changed files always need a person's review. Paths: .github/workflows/ci.yml and 1 more. ${GATE_TIPS['needs-person'].body}`);
    expect(badge.hasAttribute('title')).toBe(false);
    expect(within(tile('a-webhook')).queryByText(/verified/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Needs you · 3' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Needs you · 3' }));
    expect([...document.querySelectorAll('article[data-agent-id]')].map((e) => e.getAttribute('data-agent-id')).sort()).toEqual(['a-bridge', 'a-invoice', 'a-webhook']);
  });

  it('Gate failed does not hide it: both badges show, the tip names the paths, and it counts once under Needs you', () => {
    const failed = { state: 'failed' as const, round: 0, maxRounds: 3, checks: 'pending' as const, reviewer: 'off' as const, reason: 'The checks were cancelled before they finished.', startedAt: 1, finishedAt: 2 };
    for (const status of ['ready-for-review', 'done'] as const) {
      cleanup();
      flag('a-webhook', { status, verification: failed });
      render(<WallScreen />);
      expect(within(tile('a-webhook')).getByTestId('verification-badge').textContent).toBe('Gate failed');
      const badge = within(tile('a-webhook')).getByText('Needs a person');
      expect(tipOf(badge)).toContain('Paths: .github/workflows/ci.yml and 1 more.');
      expect(screen.getByRole('button', { name: 'Needs you · 3' })).toBeTruthy();
    }
  });

  it('N reaches it', () => {
    flag('a-webhook');
    render(<WallScreen />);
    const seen = new Set<string | null>();
    for (let i = 0; i < 3; i++) {
      press('n');
      seen.add(useWall.getState().focusedId);
    }
    expect(seen).toContain('a-webhook');
  });

  it('a review with nothing flagged, and a flagged agent that is not in review, show no badge and do not count', () => {
    flag('a-shell');
    render(<WallScreen />);
    expect(screen.queryByText('Needs a person')).toBeNull();
    expect(screen.getByRole('button', { name: 'Needs you · 2' })).toBeTruthy();
  });

  it.each(['checking', 'reviewing'] as const)('shows no badge and does not count while the gate is %s; it does once the gate ends', (state) => {
    const v = { round: 0, maxRounds: 3, checks: state === 'checking' ? 'running' : 'passed', reviewer: state === 'reviewing' ? 'running' : 'off', startedAt: 1 } as const;
    flag('a-webhook', { verification: { ...v, state } });
    render(<WallScreen />);
    expect(within(tile('a-webhook')).queryByText('Needs a person')).toBeNull();
    expect(screen.getByRole('button', { name: 'Needs you · 2' })).toBeTruthy();
    act(() => flag('a-webhook', { verification: { ...v, checks: 'passed', state: 'needs-person', finishedAt: 2 } }));
    expect(within(tile('a-webhook')).getByText('Needs a person')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Needs you · 3' })).toBeTruthy();
  });

  it('uses the singular tooltip for one file', () => {
    flag('a-webhook', { needsPerson: { count: 1, sample: [{ path: '', pattern: 'unusual path', source: 'unreadable' }], submittedAt: 1 } });
    render(<WallScreen />);
    expect(tipOf(within(tile('a-webhook')).getByText('Needs a person'))).toMatch(/^1 changed file always needs a person's review\. /);
  });
});

describe('on a phone', () => {
  const media = (...queries: string[]) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: queries.includes(q), addEventListener: () => undefined, removeEventListener: () => undefined }));
  afterEach(() => vi.unstubAllGlobals());

  it.each(['line', 'active', 'archived'] as const)('%s: the Projects button names the scope in place of the title and the picker, and main has no minimum width', (view) => {
    media(PHONE_QUERY, TOUCH_QUERY);
    useWall.setState({ view });
    useScope.setState({ scope: 'oide' });
    render(<WallScreen />);
    const main = screen.getByRole('main', { name: 'Agents' });
    expect(within(main).getByRole('button', { name: 'Projects: oide' }).getAttribute('aria-haspopup')).toBe('dialog');
    expect(within(main).getByRole('heading', { level: 1 }).className).toBe('sr-only');
    expect(within(main).queryByRole('button', { name: 'Project: oide' })).toBeNull();
    const boxes = view === 'line' ? [main.parentElement!] : [main];
    for (const el of boxes) expect(el.className).toContain('phone:min-w-0');
  });

  it('with no project open there is no Projects button', () => {
    media(PHONE_QUERY, TOUCH_QUERY);
    useProjects.setState({ list: [], loaded: true });
    useAgents.setState({ byId: {}, order: [] });
    render(<WallScreen />);
    expect(screen.getByText('Start a project')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Projects: / })).toBeNull();
  });

  it('the buttons of a focused tile name a key only where the pointer is no finger', () => {
    const kbds = () => {
      useWall.setState({ focusedId: 'a-bridge' });
      render(<WallScreen />);
      const n = tile('a-bridge').querySelectorAll('kbd').length;
      cleanup();
      return n;
    };
    expect(kbds()).toBe(2);
    media(TOUCH_QUERY);
    expect(kbds()).toBe(0);
  });
});

describe('a request that is cut off on its tile', () => {
  const LONG = `${'pnpm test && '.repeat(40)}rm -rf ./tmp`;
  const t = () => within(tile('a-bridge'));
  const ask = (requestId: string, command = LONG, patch: object = {}) =>
    act(() => {
      const a = useAgents.getState().byId['a-bridge']!;
      useAgents.getState().applySummary({ ...a, pendingPermission: { ...a.pendingPermission!, requestId, input: { command }, ...patch } });
    });
  const answered = () => invoke.mock.calls.filter(([c]) => c === 'agents.answerPermission').map(([, i]) => i);
  const allow = (requestId: string) => ({ agentId: 'a-bridge', answer: { requestId, behavior: 'allow', always: false } });
  const buttons = () => ['Show all', 'Allow once', 'Always in oide', 'Deny'].filter((name) => t().queryByRole('button', { name: new RegExp(`^${name}`) }));
  const whole = () => t().queryByRole('region', { name: 'All of what it asks for' });
  let now = 10_000;

  beforeEach(() => {
    // jsdom has no layout: text longer than about four lines of a tile overflows.
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return (this.textContent?.length ?? 0) > 160 ? 300 : 0;
    });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => vi.restoreAllMocks());

  it('a short command is there in full, with Allow once beside it', () => {
    render(<WallScreen />);
    expect(t().getByText('npm install node-pty')).toBeTruthy();
    expect(buttons()).toEqual(['Allow once', 'Always in oide', 'Deny']);
  });

  it('offers Show all and Deny; after Show all the whole text has the focus and can be allowed', async () => {
    render(<WallScreen />);
    ask('perm-long');
    expect(buttons()).toEqual(['Show all', 'Deny']);
    fireEvent.click(t().getByRole('button', { name: 'Show all' }), { detail: 1 });
    expect(whole()!.textContent).toBe(LONG);
    expect(whole()!.tabIndex).toBe(0);
    await waitFor(() => expect(document.activeElement).toBe(whole()));
    expect(buttons()).toEqual(['Allow once', 'Always in oide', 'Deny']);
    // The second click of a double click lands on Allow once.
    fireEvent.click(t().getByRole('button', { name: /^Allow once/ }), { detail: 2 });
    expect(answered()).toEqual([]);
    now += 600;
    await act(async () => void fireEvent.click(t().getByRole('button', { name: /^Allow once/ }), { detail: 1 }));
    expect(answered()).toEqual([allow('perm-long')]);
    // Selecting text in it does not open the agent.
    fireEvent.click(whole()!);
    expect(useRouter.getState().route.screen).toBe('wall');
  });

  it("a planning agent's command on a server is there in full, line breaks included, before it can be allowed", () => {
    const ssh = (command: string) => {
      const input = { entry: 'Server key', host: 'web.example.com', port: 2222, user: 'deploy', command, reason: 'To look' };
      return { toolName: 'mcp__oide__vault_ssh', input, summary: summarizeTool('mcp__oide__vault_ssh', input), suggestedRule: undefined };
    };
    const shown = (text: string) => t().queryByText((_, el) => el?.textContent === text && el.className.includes('whitespace-pre-wrap'));
    render(<WallScreen />);
    ask('perm-lines', '', ssh('uptime #\nsudo rm -rf /srv/data'));
    expect(shown('deploy@web.example.com:2222\nuptime #\nsudo rm -rf /srv/data')).toBeTruthy();
    expect(buttons()).toContain('Allow once');

    const long = `${'journalctl -u nginx | tail; '.repeat(20)}sudo systemctl stop nginx`;
    ask('perm-end', '', ssh(long));
    expect(buttons()).toEqual(['Show all', 'Deny']);
    fireEvent.click(t().getByRole('button', { name: 'Show all' }), { detail: 1 });
    expect(whole()!.textContent).toBe(`deploy@web.example.com:2222\n${long}`);
    expect(buttons()).toContain('Allow once');
  });

  it('can be denied without showing all of it', async () => {
    render(<WallScreen />);
    ask('perm-long');
    await act(async () => void fireEvent.click(t().getByRole('button', { name: 'Deny' })));
    expect(answered()).toMatchObject([{ answer: { requestId: 'perm-long', behavior: 'deny' } }]);
  });

  it('the first Y shows all of it, a held Y does nothing more, and the next Y allows', async () => {
    render(<WallScreen />);
    ask('perm-long');
    act(() => tile('a-bridge').focus());
    press('y');
    expect(whole()!.textContent).toBe(LONG);
    act(() => void fireEvent.keyDown(document.activeElement!, { key: 'y', repeat: true }));
    expect(answered()).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(whole()));
    await act(async () => press('y'));
    expect(answered()).toEqual([allow('perm-long')]);
  });

  it('a new request starts unseen, and the keyboard stays on the tile', async () => {
    render(<WallScreen />);
    ask('perm-long');
    act(() => tile('a-bridge').focus());
    press('y');
    await waitFor(() => expect(document.activeElement).toBe(whole()));
    ask('perm-next', `${LONG} --force`);
    expect(whole()).toBeNull();
    expect(buttons()).toEqual(['Show all', 'Deny']);
    await waitFor(() => expect(document.activeElement).toBe(tile('a-bridge')));
    press('y');
    expect(answered()).toEqual([]);
  });

  it('Y does not allow for a tile the filter hides', () => {
    render(<WallScreen />);
    act(() => tile('a-bridge').focus());
    act(() => useWall.setState({ filter: 'review' }));
    press('y');
    expect(answered()).toEqual([]);
  });

  it('a tool without words of its own shows its whole input, not the short summary', () => {
    render(<WallScreen />);
    ask('perm-mcp', '', { toolName: 'mcp__db__drop', input: { table: 'users' }, summary: 'Use drop (db)' });
    expect(tile('a-bridge').textContent).toContain('"table": "users"');
    expect(buttons()).toContain('Allow once');
    ask('perm-mcp-2', '', { toolName: 'mcp__db__drop', input: { sql: LONG }, summary: 'Use drop (db)' });
    expect(buttons()).toEqual(['Show all', 'Deny']);
  });
});

describe('permission answers', () => {
  it.each([
    ['Allow once', { requestId: 'perm-1', behavior: 'allow', always: false }],
    ['Always in oide', { requestId: 'perm-1', behavior: 'allow', always: true }],
    ['Deny', { requestId: 'perm-1', behavior: 'deny', message: 'Denied by user' }],
  ])('%s quotes the exact request id', async (label, answer) => {
    render(<WallScreen />);
    await act(async () => {
      fireEvent.click(within(tile('a-bridge')).getByRole('button', { name: label }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.answerPermission', { agentId: 'a-bridge', answer });
  });

  it('a press on a prompt button never opens Focus, even when the click lands beside it', () => {
    render(<WallScreen />);
    const t = tile('a-bridge');
    const deny = within(t).getByRole('button', { name: 'Deny' });
    // Pressing does not move focus to the tile (its key hints would shift the buttons under the pointer).
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    deny.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    // The press started on the button, the click ended on the footer: not an open click.
    fireEvent.pointerDown(deny);
    fireEvent.click(deny.parentElement!);
    expect(useRouter.getState().route.screen).not.toBe('focus');
  });

  it('Y and D answer the focused tile only', async () => {
    render(<WallScreen />);
    act(() => tile('a-shell').focus());
    press('y');
    expect(invoke).not.toHaveBeenCalledWith('agents.answerPermission', expect.anything());
    act(() => tile('a-bridge').focus());
    await act(async () => press('y'));
    expect(invoke).toHaveBeenCalledWith('agents.answerPermission', { agentId: 'a-bridge', answer: { requestId: 'perm-1', behavior: 'allow', always: false } });
    invoke.mockClear();
    await act(async () => press('d'));
    expect(invoke).toHaveBeenCalledWith('agents.answerPermission', { agentId: 'a-bridge', answer: { requestId: 'perm-1', behavior: 'deny', message: 'Denied by user' } });
  });

  it('a press inside the Sketch dialog opened from a tile never opens Focus (the dialog sits inside the tile in the React tree)', async () => {
    render(<WallScreen />);
    fireEvent.click(within(tile('a-invoice')).getByRole('button', { name: 'Sketch' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sketch' });
    fireEvent.click(within(dialog).getByRole('heading', { name: 'Sketch' }));
    fireEvent.click(within(dialog).getByText('Draw something first.'));
    fireEvent.click(dialog);
    // A stroke on the canvas: pointer and mouse down and up, then a click on a target that is not a control.
    const canvas = within(dialog).getByTestId('sketch-canvas');
    fireEvent.pointerDown(canvas);
    fireEvent.mouseDown(canvas);
    fireEvent.pointerUp(canvas);
    fireEvent.mouseUp(canvas);
    fireEvent.click(canvas);
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(useRouter.getState().route.screen).toBe('wall');
    expect(screen.getByRole('dialog', { name: 'Sketch' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Sketch' })).toBeNull();
    expect(useRouter.getState().route.screen).toBe('wall');
  });

  it.each(['has-question', 'waiting-on-job', 'ready-for-review'] as const)('%s: what the agent wrote shows without its Markdown', async (status) => {
    const base = useAgents.getState().byId['a-invoice']!;
    useAgents.setState((s) => ({ byId: { ...s.byId, 'a-invoice': { ...base, status, review: undefined, lastMessage: 'The **checkout** reads `x-total` now:\n\n- one' } } }));
    render(<WallScreen />);
    expect(within(tile('a-invoice')).getByText('The checkout reads x-total now: • one')).toBeTruthy();
  });

  it('a turn that asked nothing: its last message and the reply box without amber; it can be answered and archived (ADR 0064)', async () => {
    const base = useAgents.getState().byId['a-invoice']!;
    useAgents.setState((s) => ({ byId: { ...s.byId, 'a-invoice': { ...base, status: 'turn-ended', lastMessage: 'All done.' } } }));
    render(<WallScreen />);
    const t = tile('a-invoice');
    expect(within(t).getByText('Turn ended')).toBeTruthy();
    expect(within(t).getByText('All done.')).toBeTruthy();
    expect(within(t).queryByText('Has a question')).toBeNull();
    const input = within(t).getByLabelText(/Reply to/);
    expect(t.className).not.toMatch(/warn/);
    expect(input.className).not.toMatch(/warn/);
    expect(within(t).getByRole('button', { name: 'Send' }).className).not.toMatch(/warn/);
    fireEvent.change(input, { target: { value: 'Now add a test' } });
    await act(async () => {
      fireEvent.click(within(t).getByRole('button', { name: 'Send' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.send', { agentId: 'a-invoice', message: { kind: 'text', text: 'Now add a test' } });

    fireEvent.contextMenu(tile('a-invoice'));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Archive' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.archive', { agentId: 'a-invoice' });
  });

  describe('an agent that waits on a job', () => {
    const command = (id: string, over: Partial<AgentSummary['backgroundCommands'][number]> = {}) => ({ id, agentId: 'a-invoice', toolUseId: `tu-${id}`, command: 'docker buildx build --push', status: 'running' as const, startedAt: Date.now() - 250_000, ...over });
    const waiting = (backgroundCommands: AgentSummary['backgroundCommands']) => {
      const base = useAgents.getState().byId['a-invoice']!;
      const a: AgentSummary = { ...base, status: 'waiting-on-job', lastMessage: 'I started the publish.', jobWaitSince: Date.now() - 65_000, backgroundCommands };
      useAgents.setState((s) => ({ byId: { ...s.byId, 'a-invoice': a } }));
      render(<WallScreen />);
      return tile('a-invoice');
    };

    it('names the running command and how long it has run, after its last message, with the reply box and Open', () => {
      const t = waiting([command('old', { description: 'Lint', status: 'done', startedAt: Date.now() - 900_000, endedAt: Date.now() - 800_000 }), command('pub', { description: 'Publish the emulator image' })]);
      expect(within(t).getByText('I started the publish.')).toBeTruthy();
      expect(within(t).getByRole('button', { name: /^Publish the emulator image · running 4m \d+s$/ })).toBeTruthy();
      expect(t.textContent).not.toMatch(/question/i);
      expect(t.textContent).not.toMatch(/more/);
      expect(within(t).getByLabelText(/Reply to/)).toBeTruthy();
      expect(within(t).getByRole('link', { name: /^Open / })).toBeTruthy();
    });

    it('with two running it names the first and says "and 1 more"', () => {
      const t = waiting([command('pub', { description: 'Publish the emulator image' }), command('dev', { description: 'Start the dev server' })]);
      expect(within(t).getByRole('button', { name: /^Publish the emulator image · running 4m \d+s · and 1 more$/ })).toBeTruthy();
      expect(t.textContent).not.toContain('Start the dev server');
    });

    it('with none listed it says "Waiting on a background job" and for how long', () => {
      const t = waiting([]);
      expect(within(t).getByText(/^Waiting on a background job · 1m \ds$/)).toBeTruthy();
    });

    it('a click on the job line opens that command in Focus', () => {
      const t = waiting([command('pub', { description: 'Publish the emulator image' })]);
      fireEvent.click(within(t).getByRole('button', { name: /Publish the emulator image/ }));
      expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'a-invoice', commandId: 'pub' } });
    });
  });

  it('sends the inline reply', async () => {
    render(<WallScreen />);
    const input = within(tile('a-invoice')).getByLabelText(/Reply to/);
    fireEvent.change(input, { target: { value: 'Always UTC' } });
    await act(async () => {
      fireEvent.click(within(tile('a-invoice')).getByRole('button', { name: 'Send' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.send', { agentId: 'a-invoice', message: { kind: 'text', text: 'Always UTC' } });
  });

  it('asks before sending /compact', async () => {
    render(<WallScreen />);
    fireEvent.click(within(tile('a-invoice')).getByRole('button', { name: /Context 92% full/ }));
    expect(invoke).not.toHaveBeenCalledWith('agents.compact', expect.anything());
    const dialog = screen.getByRole('dialog', { name: 'Compact this session?' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Compact' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.compact', { agentId: 'a-invoice' });
  });
});

/** An artifact agent (the Agent panel of the `art-site` design): its home is the artifact, never the Wall. */
function artifactAgent(over: Partial<(typeof agents)[number]> = {}) {
  const base = structuredClone(agents[0]!);
  return {
    ...base,
    id: 'a-art',
    title: 'Edit Site',
    status: 'needs-permission' as const,
    artifactId: 'art-site',
    workIn: 'artifact-folder' as const,
    branch: undefined,
    worktreePath: undefined,
    subagents: [],
    review: undefined,
    pr: undefined,
    diff: undefined,
    ...over,
  };
}

describe('Artifact agents are not on the Wall (ADR 0017, amendment 2026-12-07)', () => {
  const add = (...list: Array<ReturnType<typeof artifactAgent>>) =>
    useAgents.setState((s) => ({ byId: { ...s.byId, ...Object.fromEntries(list.map((a) => [a.id, a])) }, order: [...s.order, ...list.map((a) => a.id)] }));

  it('no tile, and the counts and filters leave it out (also while it waits for a permission)', () => {
    render(<WallScreen />);
    const all = agents.length;
    const needs = screen.getByRole('button', { name: /^Needs you · \d+$/ }).textContent;
    cleanup();
    add(artifactAgent(), artifactAgent({ id: 'a-art-2', title: 'Edit Site again', status: 'running', artifactId: 'art-docs' }));
    render(<WallScreen />);
    expect(tile('a-art')).toBeNull();
    expect(tile('a-art-2')).toBeNull();
    expect(screen.queryByText('Edit Site')).toBeNull();
    expect(screen.getByRole('button', { name: `All · ${all}` })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Needs you · \d+$/ }).textContent).toBe(needs);
    fireEvent.click(screen.getByRole('button', { name: /^Needs you · / }));
    expect(tile('a-art')).toBeNull();
  });

  it('J / K and N never land on it', () => {
    add(artifactAgent());
    render(<WallScreen />);
    const seen = new Set<string>();
    for (let i = 0; i < agents.length + 2; i++) {
      press('j');
      seen.add(useWall.getState().focusedId!);
    }
    expect(seen.has('a-art')).toBe(false);
    expect(seen.size).toBe(agents.length);
    useWall.getState().setFocused(null);
    for (let i = 0; i < 4; i++) {
      press('n');
      expect(useWall.getState().focusedId).not.toBe('a-art');
    }
  });

  it('a worktree agent an artifact agent started (agents_start from a board) stays on the Wall', () => {
    const started = { ...structuredClone(agents[0]!), id: 'a-started', title: 'Card: fix the footer', status: 'running' as const, startedBy: 'a-art', pendingPermission: undefined, subagents: [] };
    add(artifactAgent());
    useAgents.setState((s) => ({ byId: { ...s.byId, [started.id]: started }, order: [...s.order, started.id] }));
    render(<WallScreen />);
    expect(tile('a-started')).toBeTruthy();
    expect(tile('a-art')).toBeNull();
    expect(screen.getByRole('button', { name: `All · ${agents.length + 1}` })).toBeTruthy();
  });
});

/** A video export session of the `art-site` design (ADR 0052): it carries the design's id but is a Wall session. */
function videoAgent(over: Partial<(typeof agents)[number]> = {}) {
  return artifactAgent({
    id: 'a-video',
    title: 'Video of Site',
    status: 'ready-for-review',
    purpose: 'video-export',
    pendingPermission: undefined,
    lastMessage: 'Take 2 is saved: a tighter intro with the Heart voice.',
    videoExport: {
      artifactId: 'art-site',
      artifactTitle: 'Site',
      options: { goal: 'Show the sign-up flow', durationSec: 30, voice: { id: 'af_heart', speed: 1 }, aspect: '16:9' },
      picked: '/videos',
      folder: '/videos/Site video',
      takes: [
        { n: 1, path: '/videos/Site video/take-1', at: Date.now() - 600_000, note: 'First cut' },
        { n: 2, path: '/videos/Site video/take-2', at: Date.now() - 120_000, note: 'Tighter intro' },
      ],
    },
    ...over,
  });
}

describe('Video export agents are on the Wall (ADR 0052)', () => {
  const add = (...list: Array<ReturnType<typeof artifactAgent>>) =>
    useAgents.setState((s) => ({ byId: { ...s.byId, ...Object.fromEntries(list.map((a) => [a.id, a])) }, order: [...s.order, ...list.map((a) => a.id)] }));

  it('has a tile labelled video, counted in All; an ordinary artifact agent of the same design still has none', () => {
    add(videoAgent(), artifactAgent());
    render(<WallScreen />);
    expect(tile('a-video')).toBeTruthy();
    expect(tile('a-art')).toBeNull();
    expect(within(tile('a-video')).getByText(/· video$/)).toBeTruthy();
    expect(screen.getByRole('button', { name: `All · ${agents.length + 1}` })).toBeTruthy();
  });

  it('counts under Needs you while it waits for a permission, and N reaches it', () => {
    render(<WallScreen />);
    const needs = Number(/(\d+)$/.exec(screen.getByRole('button', { name: /^Needs you · \d+$/ }).textContent ?? '')![1]);
    cleanup();
    const asking = agents.find((a) => a.pendingPermission)!.pendingPermission!;
    add(videoAgent({ status: 'needs-permission', pendingPermission: { ...asking, agentId: 'a-video' } }));
    render(<WallScreen />);
    expect(screen.getByRole('button', { name: `Needs you · ${needs + 1}` })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Needs you · / }));
    expect(tile('a-video')).toBeTruthy();
    const seen = new Set<string>();
    for (let i = 0; i < needs + 2; i++) {
      press('n');
      seen.add(useWall.getState().focusedId!);
    }
    expect(seen.has('a-video')).toBe(true);
  });

  it('J / K reach it', () => {
    add(videoAgent());
    render(<WallScreen />);
    const seen = new Set<string>();
    for (let i = 0; i < agents.length + 1; i++) {
      press('j');
      seen.add(useWall.getState().focusedId!);
    }
    expect(seen.has('a-video')).toBe(true);
    press('k');
    expect(useWall.getState().focusedId).not.toBe('a-video');
    press('j');
    expect(useWall.getState().focusedId).toBe('a-video');
  });

  it('shows its takes, and no commit, PR or review buttons', () => {
    add(videoAgent());
    render(<WallScreen />);
    const t = within(tile('a-video'));
    expect(t.getByTestId('video-latest-take').textContent).toMatch(/^Take 2 · 2 min ago · Tighter intro$/);
    expect(t.getByRole('button', { name: 'Show take 2 in folder' })).toBeTruthy();
    expect(t.queryByRole('link', { name: 'Review diff' })).toBeNull();
    expect(t.queryByRole('button', { name: /Open PR|Commit|Push/ })).toBeNull();
    expect(t.queryByRole('link', { name: /View PR/ })).toBeNull();
  });

  it('opening its earlier takes on the tile stays on the Wall', () => {
    add(videoAgent());
    render(<WallScreen />);
    const t = within(tile('a-video'));
    const summary = t.getByText('1 earlier take');
    fireEvent.pointerDown(summary);
    fireEvent.click(summary);
    expect(useRouter.getState().route.screen).toBe('wall');
    expect((summary.closest('details') as HTMLDetailsElement).open).toBe(true);
    expect(t.getByRole('list', { name: 'Earlier takes' }).textContent).toContain('Take 1');
  });

  it('a reply from the tile reaches the agent as a follow-up turn', async () => {
    add(videoAgent());
    render(<WallScreen />);
    const input = within(tile('a-video')).getByLabelText('Reply to Video of Site');
    expect(input.getAttribute('placeholder')).toBe('Ask for changes to the video…');
    fireEvent.change(input, { target: { value: 'Use a warmer voice' } });
    await act(async () => {
      fireEvent.click(within(tile('a-video')).getByRole('button', { name: 'Send' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.send', { agentId: 'a-video', message: { kind: 'text', text: 'Use a warmer voice' } });
  });

  it('Archive asks first and names the folder its takes stay in; Cancel keeps it', async () => {
    add(videoAgent());
    render(<WallScreen />);
    fireEvent.click(within(tile('a-video')).getByRole('button', { name: 'Archive Video of Site' }));
    let dialog = screen.getByRole('dialog', { name: 'Archive Video of Site?' });
    expect(dialog.textContent).toContain('Your takes stay in /videos/Site video.');
    expect(invoke).not.toHaveBeenCalledWith('agents.archive', expect.anything());
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    });
    expect(invoke).not.toHaveBeenCalledWith('agents.archive', expect.anything());
    fireEvent.click(within(tile('a-video')).getByRole('button', { name: 'Archive Video of Site' }));
    dialog = screen.getByRole('dialog', { name: 'Archive Video of Site?' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    });
    expect(invoke).toHaveBeenCalledWith('agents.archive', { agentId: 'a-video' });
  });
});

describe('Wall keys', () => {
  const order = () => useAgents.getState().order;

  it('J / K move focus between tiles, wrapping', () => {
    render(<WallScreen />);
    press('j');
    expect(useWall.getState().focusedId).toBe(order()[0]);
    expect(document.activeElement).toBe(tile(order()[0]!));
    press('j');
    expect(useWall.getState().focusedId).toBe(order()[1]);
    press('k');
    press('k');
    expect(useWall.getState().focusedId).toBe(order()[order().length - 1]);
  });

  it('N jumps to the next agent that needs you, cycling', () => {
    render(<WallScreen />);
    press('n');
    const first = useWall.getState().focusedId;
    expect(['a-bridge', 'a-invoice']).toContain(first);
    press('n');
    const second = useWall.getState().focusedId;
    expect(['a-bridge', 'a-invoice']).toContain(second);
    expect(second).not.toBe(first);
  });

  it('Enter opens Focus, Esc clears the selection', () => {
    render(<WallScreen />);
    press('j');
    press('Escape');
    expect(useWall.getState().focusedId).toBeNull();
    act(() => tile('a-bridge').focus());
    fireEvent.keyDown(tile('a-bridge'), { key: 'Enter' });
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'a-bridge' } });
  });
});

describe('Reviewer agents on the Wall', () => {
  const verdict = (over: Record<string, unknown> = {}) => ({
    result: 'fail' as const,
    summary: 'Needs work.',
    findings: 3,
    severities: { blocker: 1, major: 1, minor: 1 },
    reviewerId: 'a-rev',
    provider: 'claude' as const,
    fingerprint: 'fp',
    trigger: 'manual' as const,
    at: 1,
    ...over,
  });
  function addReviewer(status: 'running' | 'ready-for-review' = 'running') {
    const builder = useAgents.getState().byId['a-webhook']!;
    const reviewer = { ...structuredClone(builder), id: 'a-rev', title: 'Review: webhooks', status, reviewOf: builder.id, reviewVerdict: undefined, review: undefined, pr: undefined };
    useAgents.setState((s) => ({ byId: { ...s.byId, 'a-rev': reviewer }, order: [...s.order, 'a-rev'] }));
  }

  it('a reviewer tile has a Reviewer badge naming the builder, and no Review or merge actions', async () => {
    addReviewer('ready-for-review');
    render(<WallScreen />);
    const t = tile('a-rev');
    const reviewer = within(t).getByTestId('reviewer-badge');
    expect(reviewer.textContent).toBe('Reviewer · Claude Code');
    expect(tipOf(reviewer)).toBe(`A read-only Claude Code reviewer for Retry failed Stripe webhooks. ${REVIEWER_TIP}`);
    expect(within(t).getByText('Reviewing Retry failed Stripe webhooks')).toBeTruthy();
    expect(within(t).queryByRole('link', { name: 'Review diff' })).toBeNull();
    expect(within(t).queryByRole('button', { name: /pull request/i })).toBeNull();
    expect(within(t).getByRole('link', { name: 'Open Review: webhooks' })).toBeTruthy();
  });

  it('falls back to the builder id when the builder is not on the Wall', async () => {
    addReviewer();
    useAgents.setState((s) => {
      const { 'a-webhook': _gone, ...byId } = s.byId;
      return { byId, order: s.order.filter((id) => id !== 'a-webhook') };
    });
    render(<WallScreen />);
    expect(within(tile('a-rev')).getByText('Reviewing a-webhook')).toBeTruthy();
  });

  it('the builder tile shows the verdict: "Review: fail · 3 findings", "1 finding", "Review: pass"', async () => {
    const set = (v: unknown) => {
      const a = useAgents.getState().byId['a-webhook']!;
      useAgents.setState({ byId: { ...useAgents.getState().byId, 'a-webhook': { ...a, reviewVerdict: v as never } } });
    };
    set(verdict());
    const { unmount } = render(<WallScreen />);
    expect(within(tile('a-webhook')).getByText('Review: fail · 3 findings')).toBeTruthy();
    act(() => set(verdict({ findings: 1 })));
    expect(within(tile('a-webhook')).getByText('Review: fail · 1 finding')).toBeTruthy();
    act(() => set(verdict({ result: 'pass', findings: 0, severities: { blocker: 0, major: 0, minor: 0 } })));
    expect(within(tile('a-webhook')).getByText('Review: pass')).toBeTruthy();
    // With acceptance criteria, an unmet one is what the tile says.
    const criteria = [{ text: 'a', met: true }, { text: 'b', met: false }, { text: 'c', met: true }, { text: 'd', met: true }];
    act(() => set(verdict({ findings: 0, severities: { blocker: 0, major: 0, minor: 0 }, criteria })));
    expect(within(tile('a-webhook')).getByText('Review: fail · 1 of 4 criteria unmet')).toBeTruthy();
    unmount();
  });
});

describe('Verification gate on the Wall (ADR 0036)', () => {
  const gate = (state: AgentVerification['state'], extra: Partial<AgentVerification> = {}): AgentVerification => ({
    state,
    round: 0,
    maxRounds: 3,
    checks: 'pending',
    reviewer: 'off',
    startedAt: 1,
    ...extra,
  });
  function setGate(v: AgentVerification | undefined, status?: 'running' | 'ready-for-review') {
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, 'a-webhook': { ...a, verification: v, ...(status ? { status } : {}) } } });
  }
  const badge = () => within(tile('a-webhook')).queryByTestId('verification-badge');

  it('badges each state with its round (and reason) in the tooltip', () => {
    render(<WallScreen />);
    expect(badge()).toBeNull();
    const cases: Array<[AgentVerification, string, string, ('running' | 'ready-for-review')?]> = [
      [gate('checking', { checks: 'running' }), 'Checking', 'First pass'],
      [gate('reviewing', { round: 1, checks: 'passed', reviewer: 'running' }), 'In review', 'Round 1 of 3'],
      [gate('fixing', { round: 2, checks: 'failed', fixing: 'checks' }), 'Fixing checks', 'Round 2 of 3', 'running'],
      [gate('fixing', { round: 1, checks: 'passed', reviewer: 'fail', fixing: 'review' }), 'Fixing review findings', 'Round 1 of 3', 'running'],
      [gate('verified', { checks: 'passed', fingerprint: 'fp', finishedAt: 2 }), 'Verified', 'First pass', 'ready-for-review'],
      [
        gate('failed', { round: 3, checks: 'failed', reason: 'The checks still fail after 3 rounds of fixes.', finishedAt: 2 }),
        'Gate failed',
        'Round 3 of 3. The checks still fail after 3 rounds of fixes.',
        'ready-for-review',
      ],
    ];
    for (const [v, label, title, status] of cases) {
      act(() => setGate(v, status));
      expect(badge()?.textContent).toBe(label);
      expect(tipOf(badge()!)).toBe(`${title}${title.endsWith('.') ? '' : '.'} ${GATE_TIPS[v.state].body}`);
      expect(badge()!.hasAttribute('title')).toBe(false);
    }
    // The badge is a tab stop: keyboard focus opens the same tooltip as hover.
    const bubble = document.getElementById(badge()!.getAttribute('aria-describedby')!)!;
    expect(bubble.getAttribute('role')).toBe('tooltip');
    expect(bubble.className).toContain('hidden');
    act(() => badge()!.focus());
    expect(document.activeElement).toBe(badge());
    expect(bubble.className).not.toContain('hidden');
    act(() => badge()!.blur());
    expect(bubble.className).toContain('hidden');
    fireEvent.pointerEnter(badge()!.parentElement!);
    expect(bubble.className).not.toContain('hidden');
    fireEvent.pointerLeave(badge()!.parentElement!);
    // Verified is green, a failed gate amber (Badge tones).
    act(() => setGate(gate('verified', { checks: 'passed' })));
    expect(badge()!.className).toContain('text-ok');
    act(() => setGate(gate('failed', { checks: 'failed' })));
    expect(badge()!.className).toContain('text-warn');
  });

  it('says Verifying and lists the steps while the gate checks or reviews; counts it under Running', () => {
    setGate(gate('reviewing', { checks: 'passed', reviewer: 'running' }));
    render(<WallScreen />);
    const t = tile('a-webhook');
    expect(within(t).getByText('Verifying')).toBeTruthy();
    expect(within(t).queryByText('Ready for review')).toBeNull();
    expect(within(t).getByTestId('verification-steps').textContent).toBe('Checks: passed · Review: running');
    expect(screen.getByRole('button', { name: 'Running · 4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review · 0' })).toBeTruthy();

    act(() => setGate(gate('verified', { checks: 'passed', fingerprint: 'fp', finishedAt: 2 })));
    expect(within(t).getByText('Ready for review')).toBeTruthy();
    expect(within(t).queryByTestId('verification-steps')).toBeNull();
    expect(screen.getByRole('button', { name: 'Review · 1' })).toBeTruthy();
  });

  it('a failed gate counts under Needs you, and N goes to it', () => {
    setGate(gate('failed', { round: 3, checks: 'failed', reason: 'The checks still fail after 3 rounds of fixes.' }));
    render(<WallScreen />);
    expect(screen.getByRole('button', { name: 'Needs you · 3' })).toBeTruthy();
    const seen = new Set<string | null>();
    for (let i = 0; i < 3; i++) {
      press('n');
      seen.add(useWall.getState().focusedId);
    }
    expect([...seen].sort()).toEqual(['a-bridge', 'a-invoice', 'a-webhook']);
  });
});

describe('Wall review tile: Push to an open PR', () => {
  const pr = { state: 'open' as const, number: 21, url: 'https://github.com/you/billing-api/pull/21' };
  const base = invoke.getMockImplementation()!;
  afterEach(() => {
    invoke.mockImplementation(base);
  });
  function withPushState(push: { unpushed?: number; uncommitted?: number }) {
    useGit.setState({ byProject: {} });
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, 'a-webhook': { ...a, pr: { ...pr, updatedAt: 0 } as never } } });
    invoke.mockImplementation(async (command: string) => {
      if (command === 'git.worktrees') return [{ agentId: 'a-webhook', projectId: 'billing-api', path: '/w', branch: 'billing-api/webhook-retry', baseRef: 'main', ahead: 2, behind: 0, changedFiles: [], orphaned: false, ...push }];
      throw new Error(`[not_implemented] ${command}`);
    });
  }

  it('shows Push when the worktree has commits the PR lacks', async () => {
    withPushState({ unpushed: 1, uncommitted: 0 });
    render(<WallScreen />);
    expect(await within(tile('a-webhook')).findByRole('button', { name: 'Push new changes to pull request #21' })).toBeTruthy();
  });

  it('hides Push when the PR already has everything', async () => {
    withPushState({ unpushed: 0, uncommitted: 0 });
    render(<WallScreen />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('git.worktrees', { projectId: 'billing-api' }));
    await act(async () => {});
    expect(within(tile('a-webhook')).queryByRole('button', { name: /Push new changes/ })).toBeNull();
  });
});

describe('Wall search', () => {
  const shown = () => [...document.querySelectorAll('article[data-agent-id]')].map((e) => e.getAttribute('data-agent-id'));
  const box = () => screen.getByRole('searchbox', { name: 'Search agents' }) as HTMLInputElement;
  const type = (value: string) => fireEvent.change(box(), { target: { value } });

  it('filters tiles by title, branch, project name and latest activity (all words, any case)', () => {
    render(<WallScreen />);
    type('WEBHOOK');
    expect(shown()).toEqual(['a-webhook']);
    type('cli-bridge');
    expect(shown()).toEqual(['a-bridge']);
    type('docs-site');
    expect(shown()).toEqual(['a-docs']);
    type('link checker');
    expect(shown()).toEqual(['a-docs']);
    type('billing shell');
    expect(shown()).toEqual([]);
    type('billing stripe');
    expect(shown()).toEqual(['a-webhook']);
  });

  it('combines with the filter chips and leaves their counts alone', () => {
    render(<WallScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Needs you · 2' }));
    type('invoice');
    expect(shown()).toEqual(['a-invoice']);
    expect(screen.getByRole('button', { name: 'Needs you · 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All · 6' })).toBeTruthy();
    type('webhook');
    expect(shown()).toEqual([]);
  });

  it('says nothing matches and Clear search brings the tiles back', () => {
    render(<WallScreen />);
    type('zzz');
    expect(screen.getByText('No agents match \u201czzz\u201d')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(shown()).toHaveLength(6);
    expect(useWall.getState().query).toBe('');
  });

  it('the x button clears the text and keeps focus in the box', () => {
    render(<WallScreen />);
    type('bridge');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search text' }));
    expect(box().value).toBe('');
    expect(document.activeElement).toBe(box());
  });

  it('/ focuses the box and Esc clears it and leaves it', () => {
    render(<WallScreen />);
    press('/');
    expect(document.activeElement).toBe(box());
    type('bridge');
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(box().value).toBe('');
    expect(document.activeElement).not.toBe(box());
    expect(shown()).toHaveLength(6);
  });

  it('typing / inside the box is just text', () => {
    render(<WallScreen />);
    box().focus();
    fireEvent.keyDown(box(), { key: '/' });
    expect(document.activeElement).toBe(box());
  });

  it('J / K and N move only among the tiles that match', () => {
    render(<WallScreen />);
    type('billing');
    act(() => box().blur());
    press('j');
    expect(useWall.getState().focusedId).toBe('a-webhook');
    press('j');
    expect(useWall.getState().focusedId).toBe('a-invoice');
    press('j');
    expect(useWall.getState().focusedId).toBe('a-webhook');
    press('k');
    expect(useWall.getState().focusedId).toBe('a-invoice');
    press('n');
    expect(useWall.getState().focusedId).toBe('a-invoice');
  });

  it('Enter in the box moves to the first match', () => {
    render(<WallScreen />);
    type('billing');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(useWall.getState().focusedId).toBe('a-webhook');
  });

  it('focuses the box after the Search agents command asked for it', () => {
    useWall.getState().requestSearchFocus();
    render(<WallScreen />);
    expect(document.activeElement).toBe(box());
    expect(useWall.getState().searchFocusPending).toBe(false);
  });

  it('counts a search once, after typing stops, without the text', () => {
    vi.useFakeTimers();
    try {
      vi.mocked(trackWallSearch).mockClear();
      render(<WallScreen />);
      type('b');
      type('bi');
      type('billing');
      vi.advanceTimersByTime(1000);
      expect(trackWallSearch).not.toHaveBeenCalled();
      vi.advanceTimersByTime(600);
      expect(trackWallSearch).toHaveBeenCalledTimes(1);
      expect(trackWallSearch).toHaveBeenCalledWith(2, 6);
      type('');
      vi.advanceTimersByTime(5000);
      expect(trackWallSearch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a distinct query once per visit, and never one restored from before', () => {
    vi.useFakeTimers();
    try {
      vi.mocked(trackWallSearch).mockClear();
      useWall.setState({ query: 'billing' });
      render(<WallScreen />);
      vi.advanceTimersByTime(5000);
      expect(trackWallSearch).not.toHaveBeenCalled();
      type('webhook');
      vi.advanceTimersByTime(2000);
      expect(trackWallSearch).toHaveBeenCalledTimes(1);
      type('');
      type('Webhook ');
      vi.advanceTimersByTime(2000);
      expect(trackWallSearch).toHaveBeenCalledTimes(1);
      type('billing');
      vi.advanceTimersByTime(2000);
      expect(trackWallSearch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has no search box in the Archived view (it has its own)', () => {
    useWall.setState({ view: 'archived' });
    render(<WallScreen />);
    expect(screen.queryByRole('searchbox', { name: 'Search agents' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Search archived agents' })).toBeTruthy();
    useWall.setState({ view: 'active' });
  });
});

describe('Autopilot tip on the Wall (ADR 0039)', () => {
  function setAgent(patch: Partial<(typeof agents)[number]>) {
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, 'a-webhook': { ...a, ...patch } } });
  }
  beforeEach(() => {
    resetTips();
    useSettings.setState({ settings: { ...settings, ui: { ...settings.ui, tipsSeen: TIP_IDS.filter((t) => t !== 'wall.started-by-autopilot') } } });
  });

  it('wall.started-by-autopilot points at the "Started by Autopilot" badge', async () => {
    setAgent({ autopilot: { boardId: 'art-b', cardId: 'c_1', cardTitle: 'Fix login' } });
    render(<WallScreen />);
    const tip = await screen.findByRole('dialog', { name: 'Started for a card you approved' }, { timeout: 3000 });
    expect(tip.textContent).toContain("It never runs in Bypass and can't start other agents.");
  });

  it('stays away while no tile was started by Autopilot', async () => {
    render(<WallScreen />);
    await new Promise((r) => setTimeout(r, 900));
    expect(screen.queryByText('Started by Autopilot')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Started for a card you approved' })).toBeNull();
  });
});

describe('Budget per card on the Wall (ADR 0039)', () => {
  const budget = { tokens: 2_140_000, workingMs: 2.4 * 3_600_000, maxTokens: 2_000_000, maxMs: 3 * 3_600_000, budgets: 1 };
  function setAgent(patch: Partial<(typeof agents)[number]>) {
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, 'a-webhook': { ...a, ...patch } } });
  }

  it('a card paused over its budget says why on its tile, counts under Needs you, and Continue resumes it', async () => {
    setAgent({ status: 'paused', autopilot: { boardId: 'art-b', cardId: 'c_1', cardTitle: 'Fix login' }, budget: { ...budget, over: { kind: 'tokens', at: 1 } } });
    render(<WallScreen />);
    const t = within(tile('a-webhook'));
    expect(t.getByRole('note', { name: 'Over its budget' }).textContent).toContain('Over its budget: 2.1M tokens / 2.4 h');
    expect(t.getByRole('note', { name: 'Over its budget' }).textContent).toContain('past its token cap (2M tokens · 3 h)');
    fireEvent.click(screen.getByRole('button', { name: /Needs you/ }));
    expect(tile('a-webhook')).toBeTruthy();
    fireEvent.click(within(tile('a-webhook')).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('agents.resume', { agentId: 'a-webhook' }));
  });

  it('a hand-started agent with a budget shows its spend in a Budget badge; without a budget there is none', async () => {
    render(<WallScreen />);
    expect(screen.queryByTestId('budget-badge')).toBeNull();
    cleanup();
    setAgent({ budget });
    render(<WallScreen />);
    fireEvent.focus(screen.getByTestId('budget-badge'));
    expect((await screen.findByText(/Spent so far: 2.1M of 2M tokens/)).textContent).toContain('2.4 h of 3 h');
  });
});

describe('Verification gate tips on the Wall (ADR 0036)', () => {
  const GATE_TIPS: TipId[] = ['wall.verifying', 'wall.gate-fixing', 'wall.verified', 'wall.gate-failed', 'wall.needs-person'];
  const TITLES = ['oIDE is checking this work', 'Fixing what failed', 'Verified', 'Over to you', 'Needs your review'];
  const gate = (state: AgentVerification['state'], extra: Partial<AgentVerification> = {}): AgentVerification => ({
    state,
    round: 0,
    maxRounds: 3,
    checks: 'pending',
    reviewer: 'off',
    startedAt: 1,
    ...extra,
  });
  function setAgent(patch: Partial<(typeof agents)[number]>) {
    const a = useAgents.getState().byId['a-webhook']!;
    useAgents.setState({ byId: { ...useAgents.getState().byId, 'a-webhook': { ...a, ...patch } } });
  }
  /** Only `unseen` is still to be shown. */
  function only(unseen: TipId[]) {
    useSettings.setState({ settings: { ...settings, ui: { ...settings.ui, tipsSeen: TIP_IDS.filter((t) => !unseen.includes(t)) } } });
  }
  const tipTitled = (title: string) => screen.queryByRole('dialog', { name: title });

  beforeEach(() => resetTips());
  afterEach(() => keymap.resetBinding('agent.nextNeedsYou'));

  const cases: Array<[TipId, AgentVerification, string, 'running' | 'ready-for-review', RegExp]> = [
    ['wall.verifying', gate('checking', { checks: 'running' }), 'oIDE is checking this work', 'ready-for-review', /runs the project's checks/],
    ['wall.verifying', gate('reviewing', { checks: 'passed', reviewer: 'running' }), 'oIDE is checking this work', 'ready-for-review', /then the reviewer/],
    ['wall.gate-fixing', gate('fixing', { round: 1, checks: 'failed', fixing: 'checks' }), 'Fixing what failed', 'running', /fixing them/],
    ['wall.verified', gate('verified', { checks: 'passed', fingerprint: 'fp', finishedAt: 2 }), 'Verified', 'ready-for-review', /evidence, not proof/],
    ['wall.gate-failed', gate('failed', { round: 3, checks: 'failed', finishedAt: 2 }), 'Over to you', 'ready-for-review', /Press N to jump/],
    ['wall.needs-person', gate('needs-person', { checks: 'passed', finishedAt: 2 }), 'Needs your review', 'ready-for-review', /always needing a person/],
  ];
  for (const [id, v, title, status, body] of cases) {
    it(`shows ${id} on the gate badge when the gate is ${v.state}`, async () => {
      only([id]);
      setAgent({ verification: v, status });
      render(<WallScreen />);
      const tip = await screen.findByRole('dialog', { name: title });
      expect(tip.textContent).toMatch(body);
    });
  }

  it('waits for its moment: the Verified tip does not show while the gate checks', async () => {
    only(['wall.verified']);
    setAgent({ verification: gate('checking', { checks: 'running' }), status: 'ready-for-review' });
    render(<WallScreen />);
    await new Promise((r) => setTimeout(r, 700));
    expect(tipTitled('Verified')).toBeNull();
    act(() => setAgent({ verification: gate('verified', { checks: 'passed', fingerprint: 'fp', finishedAt: 2 }) }));
    expect(await screen.findByRole('dialog', { name: 'Verified' })).toBeTruthy();
  });

  it("the failed gate's tip names the user's own Needs you shortcut", async () => {
    keymap.rebind('agent.nextNeedsYou', ['G']);
    only(['wall.gate-failed']);
    setAgent({ verification: gate('failed', { round: 3, checks: 'failed', finishedAt: 2 }), status: 'ready-for-review' });
    render(<WallScreen />);
    const tip = await screen.findByRole('dialog', { name: 'Over to you' });
    expect(tip.textContent).toMatch(/Press G to jump/);
  });

  it('shows none of them with the gate off, even on work that needs a person', async () => {
    only(GATE_TIPS);
    setAgent({
      verification: undefined,
      status: 'ready-for-review',
      needsPerson: { count: 1, sample: [{ path: 'infra/main.tf', pattern: 'infra/**', source: 'project' }], submittedAt: 1 },
    } as Partial<(typeof agents)[number]>);
    render(<WallScreen />);
    expect(within(tile('a-webhook')).getByText('Needs a person')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 800));
    for (const t of TITLES) expect(tipTitled(t)).toBeNull();
  });
});

describe('Wall tile: right-click menu', () => {
  const writeText = vi.fn(async (_text: string) => {});
  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    useUi.setState({ toasts: [] });
  });
  const items = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((b) => b.textContent);
  const pick = async (label: string) => {
    await act(async () => {
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: label }));
    });
  };
  const setStatus = (id: string, status: AgentSummary['status']) => act(() => useAgents.setState((s) => ({ byId: { ...s.byId, [id]: { ...s.byId[id]!, status } } })));

  it('opens "Actions for <title>" on a right-click and from the keyboard; items follow the status', () => {
    render(<WallScreen />);
    fireEvent.contextMenu(tile('a-shell'));
    expect(screen.getByRole('menu').getAttribute('aria-label')).toBe('Actions for Build the window shell layout');
    expect(items()).toEqual(expect.arrayContaining(['Pause', 'Stop']));
    expect(items()).not.toContain('Archive');
    fireEvent.keyDown(screen.getAllByRole('menuitem')[0]!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();

    setStatus('a-shell', 'stopped');
    tile('a-shell').focus();
    fireEvent.keyDown(tile('a-shell'), { key: 'F10', shiftKey: true });
    expect(items()).toEqual(expect.arrayContaining(['Resume', 'Run again', 'Archive']));
    expect(items()).not.toContain('Stop');
    fireEvent.keyDown(screen.getAllByRole('menuitem')[0]!, { key: 'Escape' });
    fireEvent.keyDown(tile('a-shell'), { key: 'ContextMenu' });
    expect(screen.getByRole('menu', { name: 'Actions for Build the window shell layout' })).toBeTruthy();
  });

  it('a right-click on a control inside the tile keeps the default behaviour', () => {
    render(<WallScreen />);
    const open = within(tile('a-webhook')).getByRole('link', { name: 'Review diff' });
    expect(fireEvent.contextMenu(open)).toBe(true); // not prevented
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Stop stops the agent, like the Focus header', async () => {
    render(<WallScreen />);
    fireEvent.contextMenu(tile('a-shell'));
    await pick('Stop');
    expect(invoke).toHaveBeenCalledWith('agents.stop', { agentId: 'a-shell' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Archive archives with an Undo toast', async () => {
    render(<WallScreen />);
    fireEvent.contextMenu(tile('a-webhook'));
    await pick('Archive');
    expect(invoke).toHaveBeenCalledWith('agents.archive', { agentId: 'a-webhook' });
    const toast = useUi.getState().toasts.at(-1)!;
    expect(toast.message).toBe('Archived "Retry failed Stripe webhooks"');
    expect(toast.action?.label).toBe('Undo');
  });

  it('Copy branch name copies the branch', async () => {
    render(<WallScreen />);
    fireEvent.contextMenu(tile('a-shell'));
    await pick('Copy branch name');
    expect(writeText).toHaveBeenCalledWith('oide/shell-layout');
    expect(useUi.getState().toasts.at(-1)?.message).toBe('Branch name copied');
  });
});

describe('Wall subagent chip: right-click menu', () => {
  const writeText = vi.fn(async (_text: string) => {});
  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    useUi.setState({ toasts: [] });
  });
  const chip = (name: string) => within(tile('a-shell')).getByRole('button', { name: new RegExp(`^Subagent ${name} · `) });
  const items = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((b) => b.textContent);
  const pick = async (label: string) => {
    await act(async () => {
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: label }));
    });
  };

  it("a running subagent's chip offers Open and Stop subagent; only its menu opens, not the tile's", () => {
    render(<WallScreen />);
    fireEvent.contextMenu(chip('Grid tests'));
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(screen.getByRole('menu').getAttribute('aria-label')).toBe('Actions for subagent Grid tests');
    expect(items()).toEqual(['Open subagent', 'Stop subagent', 'Copy name']);
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Stop subagent' }).getAttribute('title')).toMatch(/next tool call/);
    expect(screen.queryByRole('menu', { name: 'Actions for Build the window shell layout' })).toBeNull();
  });

  it('a finished subagent shows no Stop item', () => {
    render(<WallScreen />);
    fireEvent.contextMenu(chip('Explore layout'));
    expect(items()).toEqual(['Open subagent', 'Copy name']);
  });

  it('opens from the keyboard on the chip, without the tile menu', () => {
    render(<WallScreen />);
    chip('Grid tests').focus();
    fireEvent.keyDown(chip('Grid tests'), { key: 'F10', shiftKey: true });
    expect(screen.getAllByRole('menu').map((m) => m.getAttribute('aria-label'))).toEqual(['Actions for subagent Grid tests']);
  });

  it('Stop subagent sends agents.stopSubagent with the agent and subagent ids, and says when it takes effect', async () => {
    render(<WallScreen />);
    fireEvent.contextMenu(chip('Grid tests'));
    await pick('Stop subagent');
    expect(invoke).toHaveBeenCalledWith('agents.stopSubagent', { agentId: 'a-shell', subagentId: 'sa-grid' });
    expect(screen.queryByRole('menu')).toBeNull();
    await waitFor(() => expect(useUi.getState().toasts.at(-1)?.message).toBe('Grid tests stops at its next tool call and reports back to the lead agent.'));
  });

  it('remembers a stop it sent: the menu then offers "Stopping at next tool call…", disabled, and sends nothing more', async () => {
    render(<WallScreen />);
    fireEvent.contextMenu(chip('Grid tests'));
    await pick('Stop subagent');
    await waitFor(() => expect(useUi.getState().toasts.at(-1)?.message).toMatch(/^Grid tests stops/));
    fireEvent.contextMenu(chip('Grid tests'));
    expect(items()).toEqual(['Open subagent', 'Stopping at next tool call…', 'Copy name']);
    const stopping = within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Stopping at next tool call…' }) as HTMLButtonElement;
    expect(stopping.disabled || stopping.getAttribute('aria-disabled') === 'true').toBe(true);
    fireEvent.click(stopping);
    expect(invoke.mock.calls.filter(([c]) => c === 'agents.stopSubagent')).toHaveLength(1);
  });

  it('offers Stop again when the stop failed', async () => {
    const impl = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, input) => {
      if (command === 'agents.stopSubagent') throw new Error('[not_found] Unknown or finished subagent sa-grid');
      return impl(command, input);
    });
    try {
      render(<WallScreen />);
      fireEvent.contextMenu(chip('Grid tests'));
      await pick('Stop subagent');
      await waitFor(() => expect(useUi.getState().toasts.at(-1)?.level).toBe('error'));
      fireEvent.contextMenu(chip('Grid tests'));
      expect(items()).toContain('Stop subagent');
    } finally {
      invoke.mockImplementation(impl);
    }
  });

  it('Open subagent opens it in Focus', async () => {
    render(<WallScreen />);
    fireEvent.contextMenu(chip('Grid tests'));
    await pick('Open subagent');
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'a-shell', subagentId: 'sa-grid' } });
  });

  it('Copy name copies its name', async () => {
    render(<WallScreen />);
    fireEvent.contextMenu(chip('Explore layout'));
    await pick('Copy name');
    expect(writeText).toHaveBeenCalledWith('Explore layout');
    expect(useUi.getState().toasts.at(-1)?.message).toBe('Subagent name copied');
  });
});

describe('Wall and the orchestrator', () => {
  it('never lists the orchestrator agent, nor counts it under Running (it lives in the top bar button)', () => {
    render(<WallScreen />);
    const running = screen.getByRole('button', { name: /^Running · \d+$/ }).getAttribute('aria-label') ?? screen.getByRole('button', { name: /^Running · \d+$/ }).textContent;
    cleanup();

    const orchestrator: AgentSummary = { ...structuredClone(agents[0]!), id: 'orch-1', title: 'Orchestrator', kind: 'orchestrator', status: 'running' };
    useAgents.setState((s) => ({ byId: { ...s.byId, [orchestrator.id]: orchestrator }, order: [orchestrator.id, ...s.order] }));
    render(<WallScreen />);
    expect(tile('orch-1')).toBeNull();
    expect(screen.queryByText('Orchestrator')).toBeNull();
    const again = screen.getByRole('button', { name: /^Running · \d+$/ });
    expect(again.getAttribute('aria-label') ?? again.textContent).toBe(running);
  });
});

describe('The empty Agents screen while no CLI can run', () => {
  const none: CliInfo = { found: false, inTestedRange: false, signedIn: 'unknown', features: {} };
  const works: CliInfo = { found: true, version: '1.0.0', inTestedRange: true, signedIn: 'yes', features: {} };
  const clis = (claude: CliInfo | null, codex: CliInfo | null = none, agy: CliInfo | null = none) =>
    act(() => {
      useCli.setState({ info: claude, detected: claude !== null, checking: false });
      useCodex.setState({ info: codex, detected: codex !== null, checking: false });
      useAgy.setState({ info: agy, detected: agy !== null, checking: false });
    });
  const notice = (name = 'Claude Code is not installed') => screen.queryByRole('group', { name });
  beforeEach(() => {
    useAgents.setState({ byId: {}, order: [] });
    useTerminals.setState({ sessions: {}, groups: {} });
  });
  afterEach(() => clis(null, null, null));

  it.each(['active', 'line'] as const)('says that Claude Code is not installed, with the way to fix it, until a CLI works (%s)', (view) => {
    useWall.setState({ view });
    clis(none);
    render(<WallScreen />);
    expect(screen.getByText('No agents yet')).toBeTruthy();
    fireEvent.click(within(notice()!).getByRole('button', { name: 'Set path' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'cli' } });
    clis(works);
    expect(notice()).toBeNull();
  });

  it('signed out: offers Sign in', () => {
    clis({ ...works, signedIn: 'no' });
    render(<WallScreen />);
    fireEvent.click(within(notice('You are signed out of Claude Code')!).getByRole('button', { name: 'Sign in' }));
    expect(Object.values(useTerminals.getState().sessions)[0]).toMatchObject({ kind: 'signin', title: 'Claude Code' });
  });

  it('shows nothing while another CLI works, a sign-in is not known or a CLI is still being looked for', () => {
    clis(none, works);
    render(<WallScreen />);
    expect(notice()).toBeNull();
    clis({ ...works, signedIn: 'unknown' });
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    clis(none, null);
    expect(notice()).toBeNull();
  });

  it('names the CLI that only needs a sign-in before one that is not installed', () => {
    clis(none, { ...works, signedIn: 'no' });
    render(<WallScreen />);
    expect(notice()).toBeNull();
    expect(notice('You are signed out of Codex')).toBeTruthy();
  });

  it('shows nothing once there are agents', () => {
    seed();
    clis(none);
    render(<WallScreen />);
    expect(notice()).toBeNull();
  });
});
