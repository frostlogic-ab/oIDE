// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CliInfo, SetupState, applySetupUpdate, type AccountUsage, type AgentProvider, type DiagnosticCheck, type OideBridge, type SetupAnswers, type SetupUpdateInput } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { settings as fxSettings } from '../../../lib/mock/fixtures';
import { SignInDialog } from '../../../components/terminal/SignInDialog';
import { useAccounts } from '../../../stores/accounts';
import { useAgy } from '../../../stores/agy';
import { useCli } from '../../../stores/cli';
import { useCodex } from '../../../stores/codex';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useSetup } from '../../../stores/setup';
import { useTerminals } from '../../../stores/terminals';
import SetupScreen from '../index';

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../../lib/web/bridge')>()), isWebMode: () => web.on }));
// xterm does not run in jsdom.
vi.mock('../../../components/terminal/TerminalView', () => ({ default: ({ label }: { label: string }) => <div aria-label={label} /> }));

const cli = (provider: AgentProvider, over: Partial<CliInfo> = {}) => CliInfo.parse({ provider, found: true, path: `/bin/${provider}`, version: '2.1.325', inTestedRange: true, signedIn: 'unknown', ...over });
const notFound = (provider: AgentProvider) => CliInfo.parse({ provider, found: false });
const GIT_OK: Partial<DiagnosticCheck> = { status: 'ok', value: '2.47.1 · /usr/bin/git' };
const NOT_FOUND = { status: 'error', value: 'Not found' } as const;
const GH_OK: Partial<DiagnosticCheck> = { status: 'ok', value: '2.60.0 · /usr/bin/gh' };

/** What main finds on the computer when it looks; a test changes it while the page is open. */
let computer: { clis: Record<AgentProvider, CliInfo>; git: Partial<DiagnosticCheck>; gh: Partial<DiagnosticCheck>; ghSignedIn: boolean };
let failing: string | null = null;

const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (command === failing) throw new Error('main did not answer');
  switch (command) {
    case 'cli.detect':
      return computer.clis.claude;
    case 'providers.detect':
      return computer.clis[(input as { provider: AgentProvider }).provider];
    case 'app.diagnostics':
      return { generatedAt: '', report: '', checks: [{ id: 'git', label: 'git', ...computer.git }, { id: 'gh', label: 'gh', ...computer.gh }] };
    case 'git.prAvailable':
      return computer.ghSignedIn ? { available: true } : { available: false, missing: 'gh' };
    case 'setup.update':
      return applySetupUpdate(useSetup.getState().state!, input as SetupUpdateInput);
    case 'accounts.usage':
      return [];
    default:
      return null;
  }
});
const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, input]) => input);

beforeEach(() => {
  web.on = false;
  failing = null;
  computer = { clis: { claude: cli('claude'), codex: notFound('codex'), antigravity: notFound('antigravity') }, git: GIT_OK, gh: NOT_FOUND, ghSignedIn: false };
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' });
  invoke.mockClear();
  useSettings.setState({ settings: { ...structuredClone(fxSettings), accounts: { defaultLabel: 'Default', list: [] } } });
  useAccounts.setState({ usage: [] });
  useTerminals.setState({ sessions: {}, groups: {} });
});
afterEach(cleanup);

/** The Agents step with the computer as it is now, as after oIDE started on it. */
async function show(answers: SetupAnswers = { subs: ['claude'] }) {
  useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, answers }) });
  useCli.setState({ info: computer.clis.claude, detected: true, checking: false });
  useCodex.setState({ info: computer.clis.codex, detected: true, checking: false });
  useAgy.setState({ info: computer.clis.antigravity, detected: true, checking: false });
  useRouter.setState({ route: { screen: 'setup', params: { step: 'agents' } }, back: [], forward: [] });
  await act(async () => void render(<><SetupScreen /><SignInDialog /></>));
}
const card = (name: string) => within(screen.getByRole('region', { name }));
const press = (el: HTMLElement) => act(async () => void fireEvent.click(el));
const row = (title: string) => {
  const el = screen.getByText(title).closest<HTMLElement>('[data-settings-row]')!;
  return { text: () => el.textContent, ...within(el) };
};
const git = () => row('git');
const gh = () => row('GitHub CLI (gh)');
const signIn = () => {
  const { groups, sessions } = useTerminals.getState();
  return sessions[groups.signin?.active ?? ''];
};

describe('the states of the design', () => {
  it('nothing installed: how to install it, Set path, and Skip this step', async () => {
    computer.clis.claude = notFound('claude');
    await show();
    const claude = card('Claude Code');
    expect(claude.getByText('Claude Code CLI not found')).toBeTruthy();
    expect(claude.getByText('curl -fsSL https://claude.ai/install.sh | bash')).toBeTruthy();
    expect(claude.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Skip this step' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    await press(claude.getByRole('button', { name: 'Set path' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'cli' } });
  });

  it('installed and not checked: says what that means, and goes on with Continue', async () => {
    await show();
    const claude = card('Claude Code');
    expect(claude.getByText('Claude Code CLI found, sign-in not checked')).toBeTruthy();
    expect(claude.getByRole('status').textContent).toContain('If claude already works in your terminal, you are signed in and can go on. oIDE knows for sure once an agent starts.');
    expect(claude.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(claude.queryByRole('list', { name: 'Claude Code accounts' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip this step' })).toBeNull();
    await press(screen.getByRole('button', { name: 'Continue' }));
    expect(useRouter.getState().route).toEqual({ screen: 'setup', params: { step: 'voice' } });
  });

  it('signed out: a card for each subscription, each with its own Sign in, and Skip this step', async () => {
    computer.clis = { ...computer.clis, claude: cli('claude', { signedIn: 'no' }), codex: cli('codex', { signedIn: 'no' }) };
    await show({ subs: ['claude', 'codex'] });
    expect(card('Claude Code').getByText('Claude Code CLI found, not signed in')).toBeTruthy();
    expect(card('Codex').getByText('Codex CLI found, not signed in')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Antigravity' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Skip this step' })).toBeTruthy();
    await press(card('Codex').getByRole('button', { name: 'Sign in' }));
    expect(signIn()).toMatchObject({ kind: 'signin', provider: 'codex' });
  });

  it('signing in: the sign-in dialog, and closing it checks again', async () => {
    computer.clis.claude = cli('claude', { signedIn: 'no' });
    await show();
    await press(card('Claude Code').getByRole('button', { name: 'Sign in' }));
    const dialog = screen.getByRole('dialog', { name: 'Sign in to Claude Code' });
    expect(within(dialog).getByText(/oIDE never sees your credentials/)).toBeTruthy();
    computer.clis.claude = cli('claude', { signedIn: 'yes' });
    await press(within(dialog).getByRole('button', { name: 'Close' }));
    expect(calls('providers.detect')).toEqual([{ provider: 'claude', refresh: true }]);
    expect(card('Claude Code').getByText('Claude Code CLI found and signed in')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  });

  it('signed in with two accounts: the account list in the card, with a Sign in for each account only', async () => {
    computer.clis = { ...computer.clis, claude: cli('claude', { signedIn: 'yes' }), codex: cli('codex', { signedIn: 'yes' }) };
    useSettings.setState((s) => ({ settings: { ...s.settings!, accounts: { defaultLabel: 'Default', list: [{ id: 'acc-work0001', label: 'Work' }] } } }));
    useAccounts.setState({ usage: [{ accountId: 'acc-work0001', label: 'Work', signedIn: 'unknown', windows: [], tokensToday: 0 } as AccountUsage] });
    // The accounts show without the answer too.
    await show({ subs: ['claude', 'codex'] });
    const claude = card('Claude Code');
    expect(claude.getByText('Claude Code CLI found and signed in')).toBeTruthy();
    expect(within(claude.getByRole('list', { name: 'Claude Code accounts' })).getAllByRole('listitem')).toHaveLength(2);
    expect(claude.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(claude.queryByLabelText('Name')).toBeNull();
    expect(card('Codex').queryByRole('list')).toBeNull();
    await press(claude.getByRole('button', { name: 'Sign in to Work' }));
    expect(signIn()).toMatchObject({ account: 'acc-work0001', title: 'Work' });
  });
});

describe('CLIs and accounts', () => {
  it('several accounts in step 1, and one so far: the Add account form is open, without taking the focus', async () => {
    await show({ subs: ['claude'], multi: true });
    const name = card('Claude Code').getByLabelText('Name');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(card('Claude Code').queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(card('Claude Code').getByText(/already works in your terminal, you are signed in and can go on/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    fireEvent.change(name, { target: { value: 'Work' } });
    expect((card('Claude Code').getByRole('button', { name: 'Add and sign in' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('several accounts, but Claude unticked since: no account list on the card shown for want of an answer', async () => {
    await show({ subs: [], multi: true });
    expect(card('Claude Code').getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Claude Code accounts' })).toBeNull();
  });

  it('has no account list while Claude Code is not installed', async () => {
    computer.clis.claude = notFound('claude');
    await show({ subs: ['claude'], multi: true });
    expect(screen.queryByRole('list', { name: 'Claude Code accounts' })).toBeNull();
  });

  it('without an answer shows Claude Code; Also works with adds the others to the answer and goes to their card', async () => {
    await show({ subs: [] });
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Claude Code']);
    await press(screen.getByRole('button', { name: 'Codex' }));
    expect(calls('setup.update')).toEqual([{ answers: { subs: ['claude', 'codex'] } }]);
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Codex' }));
    await press(screen.getByRole('button', { name: 'Antigravity' }));
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Claude Code', 'Codex', 'Antigravity']);
    expect(screen.queryByText('Also works with')).toBeNull();
  });

  it('shows no Claude Code card to a person who has another subscription', async () => {
    await show({ subs: ['codex'] });
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Codex']);
    expect(screen.getByRole('button', { name: 'Claude Code' })).toBeTruthy();
  });

  it('a CLI installed while the page is open shows after Check again', async () => {
    computer.clis.claude = notFound('claude');
    await show();
    computer.clis.claude = cli('claude');
    await press(card('Claude Code').getByRole('button', { name: 'Check again' }));
    expect(card('Claude Code').getByText('Claude Code CLI found, sign-in not checked')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  });
});

describe('git and the GitHub CLI', () => {
  it('git found: its version, and nothing to do', async () => {
    await show();
    expect(git().text()).toContain('Version 2.47.1. Every agent works in its own git worktree.');
    expect(git().queryByRole('button')).toBeNull();
  });

  it('git missing: the download page, and Check again finds it', async () => {
    computer.git = NOT_FOUND;
    await show();
    expect(git().text()).toContain('oIDE needs git, and it is not installed on this computer.');
    await press(git().getByRole('button', { name: 'Download git' }));
    expect(calls('shell.openExternal')).toEqual([{ url: 'https://git-scm.com/downloads' }]);
    computer.git = GIT_OK;
    await press(git().getByRole('button', { name: 'Check again (git)' }));
    expect(git().text()).toContain('Version 2.47.1.');
  });

  it('git too old: the version found and the one it needs', async () => {
    computer.git = { status: 'error', value: '2.30.2 · /usr/bin/git' };
    await show();
    expect(git().text()).toContain('Version 2.30.2 is too old: oIDE needs 2.38 or newer.');
    expect(git().getByRole('button', { name: 'Download git' })).toBeTruthy();
  });

  it('gh not found: optional, unless they chose pull requests', async () => {
    await show();
    expect(gh().text()).toContain('Not found. Optional: opening pull requests needs it. Install gh and run gh auth login in a terminal.');
    cleanup();
    await show({ subs: ['claude'], land: 'pull_request' });
    expect(gh().text()).toContain('Not found. You chose pull requests, and oIDE opens them with it.');
  });

  it('gh found and not signed in, then ready after Check again', async () => {
    computer.gh = GH_OK;
    await show();
    expect(gh().text()).toContain('Found, but not signed in.');
    expect(gh().text()).toContain('gh auth login');
    computer.ghSignedIn = true;
    await press(gh().getByRole('button', { name: 'Check again (gh)' }));
    expect(gh().text()).toContain('Signed in. oIDE opens pull requests with it.');
    expect(gh().queryByRole('button')).toBeNull();
    // Main finds a gh installed since oIDE started while it looks for it, so its sign-in is asked after that.
    expect(invoke.mock.calls.map(([c]) => c).filter((c) => c === 'app.diagnostics' || c === 'git.prAvailable')).toEqual(['app.diagnostics', 'git.prAvailable', 'app.diagnostics', 'git.prAvailable']);
    // Main keeps a no for a while: only `refresh` asks gh itself.
    expect(calls('git.prAvailable').every((i) => (i as { refresh?: boolean }).refresh)).toBe(true);
  });

  it('gh found, its sign-in unknown: does not call it signed out', async () => {
    computer.gh = GH_OK;
    failing = 'git.prAvailable';
    await show();
    expect(gh().text()).toContain('could not ask it whether you are signed in');
    expect(gh().text()).not.toContain('not signed in.');
  });

  it('says when the check failed, and Check again repeats it', async () => {
    failing = 'app.diagnostics';
    await show();
    expect(git().text()).toContain('Could not check: main did not answer');
    expect(git().queryByRole('button', { name: 'Download git' })).toBeNull();
    failing = null;
    await press(git().getByRole('button', { name: 'Check again (git)' }));
    await waitFor(() => expect(git().text()).toContain('Version 2.47.1.'));
  });
});

describe('in web mode', () => {
  beforeEach(() => {
    web.on = true;
  });

  it('says that the CLIs, git and gh are on the computer the server runs on', async () => {
    computer.git = NOT_FOUND;
    await show();
    expect(screen.getByText(/oIDE runs the agent CLIs on the computer its server runs on/)).toBeTruthy();
    expect(card('Claude Code').getByRole('status').textContent).toContain('If claude already works in a terminal on the computer oIDE’s server runs on');
    expect(screen.getByRole('heading', { name: 'Also on the server’s computer' })).toBeTruthy();
    expect(git().text()).toContain('not installed on the computer oIDE’s server runs on');
    expect(gh().text()).toContain('gh auth login in a terminal on the computer oIDE’s server runs on.');
    expect(document.body.textContent).not.toMatch(/this computer|your terminal/);
  });

  it('with several accounts: the card, and removing one, name the server’s computer', async () => {
    useSettings.setState((s) => ({ settings: { ...s.settings!, accounts: { defaultLabel: 'Default', list: [{ id: 'acc-work0001', label: 'Work' }] } } }));
    await show({ subs: ['claude'], multi: true });
    const claude = card('Claude Code');
    expect(claude.getByText(/already works in a terminal on the computer oIDE’s server runs on, you are signed in and can go on/)).toBeTruthy();
    await press(claude.getByRole('button', { name: 'Remove Work' }));
    expect(within(screen.getByRole('dialog', { name: 'Remove Work?' })).getByText(/sign-in folder stays on the computer oIDE’s server runs on/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/this computer|your terminal/);
  });

  it('the install command is for the server’s computer too', async () => {
    computer.clis.claude = notFound('claude');
    await show();
    expect(card('Claude Code').getByText(/run this in a terminal on the computer oIDE’s server runs on/)).toBeTruthy();
  });
});
