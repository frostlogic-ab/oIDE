// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BUILTIN_HUMAN_PATHS, CustomModel, Settings, type CliInfo, type OideBridge } from '@oide/protocol';
import { PHONE_QUERY } from '@oide/ui';
import { installFallbackBridge } from '../../lib/bridge';
import { builtInPresets, builtInTechniques, seedLibrarySettings } from '../../lib/mock/library';
import { useRouter, type Route, type ScreenParams, type SettingsFrom } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useVault } from '../../stores/vault';
import { useProjects } from '../../stores/projects';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useTerminals } from '../../stores/terminals';
import { useUi } from '../../stores/ui';
import SettingsScreen from './index';
import { useProjectPanels } from './ProjectPanels';

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object') return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) out[k] = v === null ? undefined : deepMerge(out[k], v);
  return out;
}

let current: Settings;
let keyPlaces: { place: 'keychain' | 'vault'; inVault: string[] } = { place: 'keychain', inVault: [] };
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'settings.update':
      if (failSettingsUpdate) throw new Error('disk full');
      current = Settings.parse(deepMerge(current, (input as { patch: unknown }).patch));
      return current;
    case 'settings.builtIns':
      return { presets: builtInPresets, techniques: builtInTechniques };
    case 'settings.loadErrors':
      return [];
    case 'settings.techniques':
      return builtInTechniques;
    case 'accounts.add': {
      const account = { id: 'acc-new001', label: (input as { label: string }).label };
      current = Settings.parse({ ...current, accounts: { ...current.accounts, list: [...current.accounts.list, account] } });
      useSettings.getState().apply(current);
      return account;
    }
    case 'settings.saveCustomModel': {
      const { model, apiKey } = input as { model: CustomModel; apiKey?: string };
      const saved = CustomModel.parse({ ...model, hasKey: Boolean(apiKey) });
      current = { ...current, models: { ...current.models, custom: [...current.models.custom, saved] } };
      // Main broadcasts settings.changed after a save.
      useSettings.getState().apply(current);
      return saved;
    }
    case 'settings.modelKeys':
      return keyPlaces;
    case 'settings.humanPaths': {
      const { projectId } = input as { projectId?: string };
      const project = useProjects.getState().list.find((p) => p.id === projectId);
      return {
        builtIn: [...BUILTIN_HUMAN_PATHS],
        global: current.permissions.humanPaths,
        ...(project ? { project: projectHumanPaths, projectTrusted: project.trusted } : {}),
      };
    }
    case 'cli.detect':
    case 'providers.detect':
      return claudeInfo;
    case 'shell.openExternal':
      return { ok: true };
    case 'git.prAvailable':
      return ghAvailable;
    case 'settings.saveProjectConfig':
      projectHumanPaths = (input as { humanPaths: string[] }).humanPaths;
      return { ok: true };
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
const claudeInfo: CliInfo = { provider: 'claude', found: true, path: '/home/me/.local/bin/claude', version: '2.1.325', inTestedRange: true, signedIn: 'yes', features: {} };
let projectHumanPaths: string[] = [];
let failSettingsUpdate = false;
let ghAvailable: { available: boolean; reason?: string } = { available: true };

const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };

function open(section: string) {
  act(() => useRouter.setState({ route: { screen: 'settings', params: { section } }, back: [], forward: [] }));
  return render(<SettingsScreen />);
}

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  projectHumanPaths = [];
  failSettingsUpdate = false;
  ghAvailable = { available: true };
  useProjects.setState({ list: [], loaded: true });
  current = seedLibrarySettings(Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} }));
  useSettings.setState({ settings: current });
});

afterEach(() => cleanup());

const updates = () => invoke.mock.calls.filter(([c]) => c === 'settings.update').map(([, i]) => (i as { patch: unknown }).patch);

describe('Settings › Claude Code, CLI not found', () => {
  const missing: CliInfo = { provider: 'claude', found: false, inTestedRange: false, signedIn: 'unknown', features: {} };
  afterEach(() => useCli.setState({ info: null, detected: false }));

  it.each([
    ['win32', 'irm https://claude.ai/install.ps1 | iex'],
    ['darwin', 'curl -fsSL https://claude.ai/install.sh | bash'],
    ['linux', 'curl -fsSL https://claude.ai/install.sh | bash'],
  ])('shows the install command for %s and copies it', async (platform, command) => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }));
    try {
      installFallbackBridge({ ...bridge, platform });
      useCli.setState({ info: missing, detected: true });
      open('cli');
      expect(screen.getByText(command)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Copy the Claude Code install command' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens the vendor’s page, and Check again finds a CLI installed meanwhile and drops the help', async () => {
    useCli.setState({ info: missing, detected: true });
    open('cli');
    fireEvent.click(screen.getByRole('link', { name: 'Claude Code install instructions' }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: 'https://code.claude.com/docs/en/setup' });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.getByText('/home/me/.local/bin/claude · 2.1.325')).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'Claude Code install instructions' })).toBeNull();
  });

  it('says that a CLI path set below is the only place it looks', () => {
    useCli.setState({ info: missing, detected: true });
    useSettings.setState({ settings: { ...current, claude: { ...current.claude, cliPath: '/old/claude' } } });
    open('cli');
    expect(screen.getByText('/old/claude')).toBeTruthy();
    expect(screen.getByText(/Clear it to find a new install/)).toBeTruthy();
  });
});

describe('Settings screen', () => {
  it('opens on a block named by the route (the Autopilot readiness actions), focuses it, then drops the anchor', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'agents', anchor: 'verify' } }, back: [], forward: [] }));
    render(<SettingsScreen />);
    await waitFor(() => expect(scrolled).toEqual(['settings-verify']));
    expect(document.activeElement?.id).toBe('settings-verify');
    expect(document.activeElement?.textContent).toBe('Verify work before review');
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'agents' } });
  });

  it('leaves the focus in a dialog opened before it has found its block', async () => {
    const dialog = document.createElement('div');
    dialog.innerHTML = '<div aria-modal="true"><input /></div>';
    document.body.append(dialog);
    onTestFinished(() => dialog.remove());
    const field = dialog.querySelector('input')!;
    act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'agents', anchor: 'verify' } }, back: [], forward: [] }));
    render(<SettingsScreen />);
    field.focus();
    await waitFor(() => expect(useRouter.getState().route.params).toEqual({ section: 'agents' }));
    expect(document.activeElement).toBe(field);
  });

  it('opens on the "Max agents running at once" row (Change the limit, on the Line and on a queued tile)', async () => {
    Element.prototype.scrollIntoView = () => undefined;
    act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'agents', anchor: 'max-running' } }, back: [], forward: [] }));
    render(<SettingsScreen />);
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-max-running'));
    expect(within(document.activeElement as HTMLElement).getByRole('spinbutton', { name: 'Max agents running at once' })).toBeTruthy();
  });

  it.each([
    ['usage-ceiling', 'Hold starts at plan usage'],
    ['starts-per-day', 'Starts per board per day'],
    ['review-wip', 'Hold starts when agents wait for you'],
    ['gate-reserve', 'Keep running slots free for work being verified'],
  ] as const)('opens on the limit Autopilot holds on (%s)', async (anchor, name) => {
    Element.prototype.scrollIntoView = () => undefined;
    act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'agents', anchor } }, back: [], forward: [] }));
    render(<SettingsScreen />);
    await waitFor(() => expect(document.activeElement?.id).toBe(`settings-${anchor}`));
    expect(within(document.activeElement as HTMLElement).getByRole('spinbutton', { name })).toBeTruthy();
  });

  it('Permissions opens on the project the route names (Human paths, Edit)', async () => {
    Element.prototype.scrollIntoView = () => undefined;
    useProjects.setState({
      list: [
        { id: 'a', name: 'Alpha', path: '/p/a', trusted: true, createdAt: 1 },
        { id: 'b', name: 'Beta', path: '/p/b', trusted: true, createdAt: 1 },
      ],
      loaded: true,
    });
    act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'perms', anchor: 'human-paths', projectId: 'b' } }, back: [], forward: [] }));
    render(<SettingsScreen />);
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-human-paths'));
    expect(invoke.mock.calls.some(([c, i]) => c === 'settings.projectPermissions' && (i as { projectId: string }).projectId === 'b')).toBe(true);
  });

  it('Techniques opens with the first technique expanded (as on the canvas)', async () => {
    open('tech');
    const first = builtInTechniques[0]!;
    await waitFor(() => expect(screen.getByRole('button', { name: new RegExp(first.name) }).getAttribute('aria-expanded')).toBe('true'));
    const others = builtInTechniques.slice(1).map((t) => screen.getByRole('button', { name: new RegExp(t.name) }).getAttribute('aria-expanded'));
    expect(others.every((x) => x === 'false')).toBe(true);
  });

  it('Claude Code says "signed in" only once the CLI has reported it', () => {
    const cli = (signedIn: 'yes' | 'no' | 'unknown') =>
      act(() => useCli.setState({ detected: true, info: { found: true, path: '/bin/claude', version: '2.1.325', inTestedRange: true, signedIn, features: {} } }));
    cli('unknown');
    open('cli');
    const title = screen.getByText('CLI found, sign-in not checked');
    expect(screen.getByText(/Signed-in state is known once an agent starts/)).toBeTruthy();
    // Neutral: neither the green of a confirmed sign-in nor a warning.
    expect(title.closest('[role="status"]')!.className).not.toMatch(/border-(ok|warn|bad)-line/);
    expect(screen.queryByText('CLI found and signed in')).toBeNull();
    act(() => useCli.setState({ checking: true }));
    expect(screen.getByText('CLI found, checking sign-in…')).toBeTruthy();
    act(() => useCli.setState({ checking: false }));
    cli('yes');
    expect(screen.getByText('CLI found and signed in')).toBeTruthy();
  });

  it('Check again after a sign-in shows "not checked" instead of "not signed in"', async () => {
    act(() => useCli.setState({ detected: true, info: { ...claudeInfo, signedIn: 'no' } }));
    open('cli');
    expect(screen.getByText('CLI found, not signed in')).toBeTruthy();
    invoke.mockClear();
    invoke.mockImplementationOnce(async () => ({ ...claudeInfo, signedIn: 'unknown' }));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Check again' })));
    expect(invoke.mock.calls[0]).toEqual(['providers.detect', { provider: 'claude', refresh: true }]);
    expect(screen.getByText('CLI found, sign-in not checked')).toBeTruthy();
  });

  it('Allow Bypass toggle saves { claude: { allowBypass } }', async () => {
    open('cli');
    const box = screen.getByRole('checkbox', { name: 'Allowed' });
    expect((box as HTMLInputElement).checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(updates()).toContainEqual({ claude: { allowBypass: false } }));
    await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Allowed' }) as HTMLInputElement).checked).toBe(false));
  });

  it('max running saves { agents: { maxRunning } } and refuses out-of-range values', async () => {
    open('agents');
    const input = screen.getByRole('spinbutton', { name: 'Max agents running at once' });
    fireEvent.change(input, { target: { value: '5' } });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { maxRunning: 5 } }));

    invoke.mockClear();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Max agents running at once' }), { target: { value: '99' } });
    expect(screen.getByRole('spinbutton', { name: 'Max agents running at once' })).toHaveProperty('ariaInvalid', 'true');
    expect(screen.getByText('Choose between 1 and 32')).toBeTruthy();
    expect(updates()).toEqual([]);
  });

  it('Autopilot limits save under agents.autopilot (usage ceiling as a fraction) and refuse out-of-range values', async () => {
    open('agents');
    const ceiling = screen.getByRole('spinbutton', { name: 'Hold starts at plan usage' });
    expect((ceiling as HTMLInputElement).value).toBe('80');
    fireEvent.change(ceiling, { target: { value: '70' } });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { usageCeiling: 0.7 } } }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Starts per board per day' }), { target: { value: '10' } });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { startsPerDay: 10 } } }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Hold starts when agents wait for you' }), { target: { value: '3' } });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { reviewWip: 3 } } }));
    // Keep slots free for work being verified: 1 by default, 0 turns it off, at most 4.
    const reserve = screen.getByRole('spinbutton', { name: 'Keep running slots free for work being verified' });
    expect((reserve as HTMLInputElement).value).toBe('1');
    fireEvent.change(reserve, { target: { value: '0' } });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { gateReserve: 0 } } }));
    invoke.mockClear();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Starts per board per day' }), { target: { value: '0' } });
    expect(screen.getByText('Choose between 1 and 200')).toBeTruthy();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Keep running slots free for work being verified' }), { target: { value: '5' } });
    expect(screen.getByText('Choose between 0 and 4')).toBeTruthy();
    expect(updates()).toEqual([]);
  });

  it('Accounts Autopilot uses: the same pool picker as readiness, saved under agents.autopilot, live both ways', async () => {
    current = Settings.parse({ ...current, accounts: { defaultLabel: 'Default', list: [{ id: 'acc-work01', label: 'Work' }] } });
    useSettings.setState({ settings: current });
    useCodex.setState({ info: { provider: 'codex', found: true, signedIn: 'yes', inTestedRange: true, features: {} }, detected: true });
    try {
      open('agents');
      const pool = within(screen.getByTestId('autopilot-pool'));
      const box = (name: RegExp) => pool.getByRole('checkbox', { name }) as HTMLInputElement;
      const radio = (name: RegExp) => pool.getByRole('radio', { name }) as HTMLInputElement;
      expect(pool.getAllByRole('checkbox')).toHaveLength(3);
      expect(box(/^Default/).checked).toBe(true);
      expect(radio(/^Spawn's default/).checked).toBe(true);
      // One member: the strategies wait for a second, and the only member stays.
      expect(radio(/^Round robin/).disabled).toBe(true);
      expect(box(/^Default/).disabled).toBe(true);

      fireEvent.click(box(/^Codex/));
      await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { pool: [{ provider: 'claude', account: 'default' }, { provider: 'codex' }], pick: 'spawn_default' } } }));
      await waitFor(() => expect(radio(/^Round robin/).disabled).toBe(false));
      fireEvent.click(radio(/^Round robin/));
      await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { pool: [{ provider: 'claude', account: 'default' }, { provider: 'codex' }], pick: 'round_robin' } } }));
      expect(current.agents.autopilot).toMatchObject({ pick: 'round_robin', pool: [{ provider: 'claude', account: 'default' }, { provider: 'codex' }] });

      // Saved elsewhere (the readiness panel): shows here without reopening.
      act(() => useSettings.setState({ settings: { ...current, agents: { ...current.agents, autopilot: { ...current.agents.autopilot, pool: [{ provider: 'claude', account: 'acc-work01' }, { provider: 'codex' }], pick: 'least_usage' } } } }));
      expect(box(/^Work/).checked).toBe(true);
      expect(box(/^Default/).checked).toBe(false);
      expect(radio(/^Least usage/).checked).toBe(true);
    } finally {
      useCodex.setState({ info: null, detected: false });
    }
  });

  it("Accounts Autopilot uses: a pool reduced to one sign-in on its own shows its saved strategy, as the station does, and Use Spawn's default saves", async () => {
    // Round robin over Work and Codex; Codex is no longer found.
    current = Settings.parse({ ...current, accounts: { defaultLabel: 'Default', list: [{ id: 'acc-work01', label: 'Work' }] }, agents: { ...current.agents, autopilot: { ...current.agents.autopilot, pick: 'round_robin', pool: [{ provider: 'claude', account: 'acc-work01' }, { provider: 'codex' }] } } });
    useSettings.setState({ settings: current });
    open('agents');
    const pool = within(screen.getByTestId('autopilot-pool'));
    const rr = pool.getByRole('radio', { name: /^Round robin/ }) as HTMLInputElement;
    expect(rr.checked).toBe(true);
    expect(rr.disabled).toBe(true);
    expect((pool.getByRole('checkbox', { name: /^Work/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(pool.getByRole('button', { name: "Use Spawn's default" }));
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { pool: [{ provider: 'claude', account: 'acc-work01' }], pick: 'spawn_default' } } }));
    await waitFor(() => expect((pool.getByRole('radio', { name: /^Spawn's default/ }) as HTMLInputElement).checked).toBe(true));
    expect(pool.queryByRole('button', { name: "Use Spawn's default" })).toBeNull();
  });

  it('Budget per card: tokens in thousands, whole hours, and the hand-started switch save under agents.autopilot; out of range is refused', async () => {
    open('agents');
    const tokens = screen.getByRole('spinbutton', { name: 'Tokens per card' });
    expect((tokens as HTMLInputElement).value).toBe('2000');
    fireEvent.change(tokens, { target: { value: '1500' } });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { maxTokens: 1_500_000 } } }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Working time per card' }), { target: { value: '5' } });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { maxHours: 5 } } }));
    const sw = screen.getByRole('switch', { name: 'Budget agents you start by hand too' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { budgetHandStarted: true } } }));
    invoke.mockClear();
    fireEvent.change(tokens, { target: { value: '50' } });
    expect(screen.getByText('Choose between 100 and 1,000,000')).toBeTruthy();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Working time per card' }), { target: { value: '0' } });
    expect(screen.getByText('Choose between 1 and 72')).toBeTruthy();
    expect(updates()).toEqual([]);
  });

  it('Triage approved cards saves agents.autopilot.triage, on by default, with one line of help', async () => {
    open('agents');
    const sw = screen.getByRole('switch', { name: 'Triage approved cards before an agent starts them' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(document.getElementById(sw.getAttribute('aria-describedby')!.split(' ')[0]!)!.textContent).toMatch(/^The board's triage agent checks each approved card/);
    fireEvent.click(sw);
    await waitFor(() => expect(updates()).toContainEqual({ agents: { autopilot: { triage: false } } }));
  });

  it('How work lands is chosen per project: Agents has no global switch, only a way to Projects', async () => {
    open('agents');
    expect(screen.queryByRole('switch', { name: 'Open pull requests on their own' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Projects' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'projects' } });
  });

  it('Verify work before review says when its switches check nothing yet, and links to trusting a project', async () => {
    // No project open at all.
    open('agents');
    expect(screen.getByText('No project is open, so these steps check nothing yet: open a project and trust it.')).toBeTruthy();
    cleanup();
    // Open, but none trusted: the note is part of each switch's description, and its button opens Projects.
    useProjects.setState({ list: [{ id: 'prj-one0001', name: 'Shop', path: '/p/shop', trusted: false, createdAt: 1 }], loaded: true });
    open('agents');
    const note = 'No open project is trusted, so these steps check nothing yet: trust a project to use them.';
    expect(screen.getByText(note)).toBeTruthy();
    for (const name of ["Run the project's checks when an agent submits", 'Ask an independent reviewer']) {
      const sw = screen.getByRole('switch', { name });
      const described = sw.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent);
      expect(described).toContain(note);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Trust a project…' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'projects' } });
    cleanup();
    // A trusted project: nothing to explain.
    useProjects.setState({ list: [{ id: 'prj-one0001', name: 'Shop', path: '/p/shop', trusted: true, createdAt: 1 }], loaded: true });
    open('agents');
    expect(screen.queryByText(note)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Trust a project…' })).toBeNull();
  });

  it('a custom model key goes to saveCustomModel and is never rendered afterwards', async () => {
    open('models');
    fireEvent.click(screen.getByRole('button', { name: '+ Add model' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Compatible API' }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'gateway' } });
    fireEvent.change(screen.getByLabelText('Model ID'), { target: { value: 'my-model' } });
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://gw.example.com' } });
    fireEvent.change(screen.getByLabelText(/API key or token/), { target: { value: 'sk-secret-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add model' }));

    await waitFor(() => expect(invoke.mock.calls.some(([c]) => c === 'settings.saveCustomModel')).toBe(true));
    const [, input] = invoke.mock.calls.find(([c]) => c === 'settings.saveCustomModel')!;
    expect(input).toMatchObject({ apiKey: 'sk-secret-123', model: { name: 'gateway', provider: 'compatible-api', model: 'my-model' } });

    await waitFor(() => expect(screen.getByText('Key stored')).toBeTruthy());
    expect(screen.queryByLabelText(/API key or token/)).toBeNull(); // form closed
    expect(document.body.innerHTML).not.toContain('sk-secret-123');
    expect(screen.getByText('•••• from keychain')).toBeTruthy();
  });

  describe('once the model keys are in the vault', () => {
    const moved = CustomModel.parse({ id: 'gw', name: 'gateway', provider: 'compatible-api', baseUrl: 'https://gw.example.com', model: 'my-model', hasKey: true });
    const show = async (state: 'locked' | 'unlocked') => {
      keyPlaces = { place: 'vault', inVault: ['gw'] };
      current = { ...current, models: { ...current.models, custom: [moved] } };
      useSettings.getState().apply(current);
      useVault.setState({ status: state === 'locked' ? { state, runningSince: 1 } : { state, unlockedSince: 1, runningSince: 1 } });
      open('models');
      await screen.findByText('•••• from the vault');
    };
    afterEach(() => {
      keyPlaces = { place: 'keychain', inVault: [] };
      useVault.setState({ status: null, dialog: null });
    });

    it('a locked vault: the model still has its key, and the form says to unlock first', async () => {
      await show('locked');
      expect(screen.getByText('Key stored in the locked vault')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '+ Add model' }));
      const key = screen.getByLabelText(/API key or token/) as HTMLInputElement;
      expect(key.disabled).toBe(true);
      expect(document.getElementById(key.getAttribute('aria-describedby')!)!.textContent).toBe('Model keys are kept in the vault, which is locked. Unlock it to save a key.');
      fireEvent.click(screen.getByRole('button', { name: 'Unlock the vault' }));
      expect(useVault.getState().dialog).toBe('unlock');
      act(() => useVault.setState({ status: { state: 'unlocked', unlockedSince: 1, runningSince: 1 } }));
      expect(key.disabled).toBe(false);
      expect(screen.queryByRole('button', { name: 'Unlock the vault' })).toBeNull();
    });

    it('an unlocked one: the form says where the key goes and what that means', async () => {
      await show('unlocked');
      expect(screen.getByText('Key stored')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '+ Add model' }));
      expect(screen.getByText(/^Saved to the vault and never shown again\. After a restart of oIDE, agents on this model wait/)).toBeTruthy();
    });
  });

  it('shows validation errors instead of saving an incomplete model', async () => {
    open('models');
    fireEvent.click(screen.getByRole('button', { name: '+ Add model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
    expect(screen.getByLabelText('Display name').getAttribute('aria-invalid')).toBe('true');
    expect(invoke.mock.calls.some(([c]) => c === 'settings.saveCustomModel')).toBe(false);
  });

  it('Appearance resets every sidebar width to its default', async () => {
    current = { ...current, ui: { ...current.ui, panelWidths: { 'wall.projects': 320, 'files.tree': 400 } } };
    useSettings.setState({ settings: current });
    open('look');
    expect(screen.getByText(/2 sidebars have a custom width/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reset sidebar widths' }));
    });
    expect(updates()).toContainEqual({ ui: { panelWidths: null } });
    expect(current.ui.panelWidths).toEqual({});
    await waitFor(() => expect((screen.getByRole('button', { name: 'Reset sidebar widths' }) as HTMLButtonElement).disabled).toBe(true));
  });
});

describe('Settings › Projects, the way back', () => {
  const project = { id: 'p1', name: 'shop', path: '/code/shop', trusted: false, createdAt: 0 };
  const route = () => useRouter.getState().route;
  const nav = (name: string) => within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name });
  /** Opens the project's setup list, and waits until the route has dropped its anchor. */
  const arrive = async (from: SettingsFrom | undefined, back: Route[] = []) => {
    Element.prototype.scrollIntoView = () => undefined;
    useProjects.setState({ list: [project], loaded: true });
    act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'projects', anchor: 'project-setup', projectId: 'p1', ...(from ? { from } : {}) } }, back, forward: [] }));
    render(<SettingsScreen />);
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-project-setup-p1'));
    expect(route()).toEqual({ screen: 'settings', params: { section: 'projects', ...(from ? { from } : {}) } });
  };

  it('Go on with setup is still there once the anchor is gone, and opens Ready', async () => {
    await arrive('setup');
    expect(screen.queryByRole('button', { name: 'Back to the board' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go on with setup' }));
    expect(route()).toEqual({ screen: 'setup', params: { step: 'finish' } });
  });

  it('Back to the board is still there once the anchor is gone, and returns to that board', async () => {
    const board: Route = { screen: 'artifacts', params: { artifactId: 'b1', open: true } };
    await arrive({ boardId: 'b1' }, [board]);
    expect(screen.queryByRole('button', { name: 'Go on with setup' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the board' }));
    expect(route()).toEqual(board);
  });

  it('another section drops it; Projects itself keeps it', async () => {
    await arrive('setup');
    fireEvent.click(nav('Projects'));
    expect(screen.getByRole('button', { name: 'Go on with setup' })).toBeTruthy();
    fireEvent.click(nav('Privacy'));
    expect(route()).toEqual({ screen: 'settings', params: { section: 'privacy' } });
    fireEvent.click(nav('Projects'));
    expect(screen.queryByRole('button', { name: 'Go on with setup' })).toBeNull();
  });

  it('without it there is no button', async () => {
    await arrive(undefined);
    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Go on with setup|Back to the board/ })).toBeNull();
  });
});

describe('Settings / Search settings', () => {
  const navLabels = () => [...screen.getByRole('navigation', { name: 'Settings' }).querySelectorAll('button')].map((b) => b.textContent);
  const search = (q: string) => fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: q } });
  const frames = (n: number) =>
    act(async () => {
      for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    });

  it('matches every word in any order, with "-" read as a space', () => {
    open('cli');
    search('reviewer rounds');
    expect(navLabels()).toEqual(['Agents']);
    search('rounds reviewer');
    expect(navLabels()).toEqual(['Agents']);
    search('auto merge');
    expect(navLabels()).toEqual(['Projects']);
    search('reviewer billing');
    expect(navLabels()).toEqual([]);
    expect(screen.getByText('No settings match "reviewer billing".')).toBeTruthy();
  });

  it.each(['wizard', 'get started', 'onboarding'])('"%s" leads to Setup alone', (words) => {
    open('cli');
    search(words);
    expect(navLabels()).toEqual(['Setup']);
    fireEvent.keyDown(screen.getByLabelText('Search settings'), { key: 'Enter' });
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'first-run' } });
    expect(screen.getByRole('heading', { level: 1, name: 'Setup' })).toBeTruthy();
  });

  it('Setup stands first, above the groups, and Settings still opens on Claude Code', () => {
    act(() => useRouter.setState({ route: { screen: 'settings', params: {} }, back: [], forward: [] }));
    render(<SettingsScreen />);
    expect(navLabels().slice(0, 2)).toEqual(['Setup', 'Claude Code']);
    expect(screen.getByRole('button', { name: 'Setup' }).closest('[role="group"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Claude Code' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { level: 1, name: 'Claude Code' })).toBeTruthy();
  });

  it('Enter opens the section, opens the collapsed Projects panel holding the matching row, scrolls to it and focuses it', async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    useProjects.setState({
      list: [
        { id: 'a', name: 'Alpha', path: '/p/a', trusted: true, createdAt: 1 },
        { id: 'b', name: 'Beta', path: '/p/b', trusted: true, createdAt: 1 },
      ],
      loaded: true,
    });
    current = Settings.parse({ ...current, agents: { ...current.agents, landing: { ...current.agents.landing, mode: { b: 'merge_main' } } } });
    useSettings.setState({ settings: current });
    act(() => useProjectPanels.setState({ expanded: {} }));
    open('cli');
    search('main push');
    expect(navLabels()).toEqual(['Projects']);
    fireEvent.keyDown(screen.getByLabelText('Search settings'), { key: 'Enter' });
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'projects' } });

    await waitFor(() => expect(document.activeElement?.hasAttribute('data-settings-row')).toBe(true));
    const row = document.activeElement as HTMLElement;
    expect(row.textContent).toContain('And push main');
    expect(scrolled).toEqual([row]);
    expect(row.closest('[hidden]')).toBeNull();
    expect(row.closest('[data-project-panel]')?.getAttribute('data-project-panel')).toBe('b');
    expect(row.hasAttribute('data-found')).toBe(true);
    // Two projects start collapsed: the search opened Beta's panel, and only Beta's.
    expect(useProjectPanels.getState().expanded).toEqual({ b: true });
  });

  it('a click on a section found by a search lands on its first matching row; with no matching row it stays at the top', async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    open('cli');
    search('tips teaching');
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await waitFor(() => expect(document.activeElement?.hasAttribute('data-settings-row')).toBe(true));
    expect(document.activeElement?.textContent).toContain('Teaching tips');

    // "hints" finds Appearance by its keywords, but no row there says it.
    (document.activeElement as HTMLElement).blur();
    scrolled.length = 0;
    search('hints');
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await frames(70);
    expect(scrolled).toEqual([]);
    expect(document.activeElement?.hasAttribute('data-settings-row')).toBe(false);
  });
});

describe('Settings on a phone', () => {
  let phone = true;
  const listeners = new Set<() => void>();
  const turn = (to: boolean) =>
    act(() => {
      phone = to;
      listeners.forEach((fn) => fn());
    });
  beforeEach(() => {
    phone = true;
    Element.prototype.scrollIntoView = () => undefined;
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query === PHONE_QUERY && phone;
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }));
  });
  afterEach(async () => {
    cleanup();
    await steps(0);
    vi.unstubAllGlobals();
  });

  const show = (params: ScreenParams['settings']) => {
    act(() => useRouter.setState({ route: { screen: 'settings', params }, back: [], forward: [] }));
    return render(<SettingsScreen />);
  };
  const steps = (n: number) => waitFor(() => expect((window.history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0).toBe(n));
  const params = () => useRouter.getState().route.params;
  const list = () => screen.getByRole('complementary', { name: 'Settings sections' });
  const item = (name: string) => within(list()).getByRole('button', { name });
  const back = () => screen.getByRole('button', { name: 'Back to all settings' });
  const title = () => screen.getAllByRole('heading', { level: 1 })[0]!;

  it('opens on the list alone, with nothing marked current; a section opens in its place and Back returns to it', async () => {
    show({});
    expect(screen.queryByRole('main')).toBeNull();
    expect(list().className.split(' ')).not.toContain('hidden');
    expect(list().querySelector('[aria-current]')).toBeNull();
    expect(list().querySelector('nav button')).toBe(item('Setup'));

    fireEvent.click(item('Appearance'));
    expect(params()).toEqual({ section: 'look' });
    expect(list().className.split(' ')).toContain('hidden');
    expect(title().textContent).toBe('Appearance');
    expect(document.activeElement).toBe(title());
    await steps(1);

    fireEvent.click(back());
    expect(params()).toEqual({});
    expect(screen.queryByRole('main')).toBeNull();
    expect(document.activeElement).toBe(item('Appearance'));
    await steps(0);
  });

  it("the browser's Back returns to the list, from a linked section too", async () => {
    show({ section: 'models' });
    // A tab of Claude Code: named after it, and its button gets the focus.
    expect(title().textContent).toBe('Claude Code');
    await steps(1);
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('main')).toBeNull());
    expect(params()).toEqual({});
    expect(document.activeElement).toBe(item('Claude Code'));
    await steps(0);
  });

  it('a link to one setting opens its section and focuses it', async () => {
    show({ section: 'orchestrator', anchor: 'orchestrator-approvals' });
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-orchestrator-approvals'));
    expect(params()).toEqual({ section: 'orchestrator' });
    expect(title().textContent).toBe('Orchestrator');
  });

  it('a search result opens its section on the row it found, and the search is still there after Back', async () => {
    show({});
    const search = () => screen.getByLabelText<HTMLInputElement>('Search settings');
    // Claude Code is what the desktop shows without a section: found from the list it opens too.
    fireEvent.change(search(), { target: { value: 'bypass' } });
    fireEvent.click(item('Claude Code'));
    await waitFor(() => expect(document.activeElement?.hasAttribute('data-found')).toBe(true));
    expect(document.activeElement?.textContent).toMatch(/Bypass/);
    fireEvent.click(back());
    expect(search().value).toBe('bypass');
  });

  it('saves a setting as the desktop does', async () => {
    show({ section: 'agents' });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Max agents running at once' }), { target: { value: '5' } });
    await waitFor(() => expect(updates()).toContainEqual({ agents: { maxRunning: 5 } }));
  });

  it.each([
    ["the browser's Back", () => window.history.back()],
    ['the Back button, which takes no focus on an iPhone', () => fireEvent.click(back())],
    ['a tap on another screen', () => act(() => useRouter.getState().navigate('wall'))],
  ])('saves a field that saves when it loses the focus, left with %s', async (_, leave) => {
    show({ section: 'orchestrator' });
    await steps(1);
    const field = screen.getByRole('spinbutton', { name: 'Countdown' });
    field.focus();
    fireEvent.change(field, { target: { value: '9' } });
    expect(updates()).toEqual([]);
    leave();
    await waitFor(() => expect(updates()).toEqual([{ orchestrator: { confirmSeconds: 9 } }]));
  });

  it('turned to portrait with no section in the route, it keeps the section shown and what is being typed', async () => {
    phone = false;
    show({});
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Extra CLI flags' });
    field.focus();
    fireEvent.change(field, { target: { value: '--verbose' } });
    turn(true);
    expect(screen.getByRole('textbox', { name: 'Extra CLI flags' })).toBe(field);
    expect(field.value).toBe('--verbose');
    expect(document.activeElement).toBe(field);
    expect(title().textContent).toBe('Claude Code');
    expect(params()).toEqual({ section: 'cli' });
    await steps(1);
    fireEvent.click(back());
    expect(screen.queryByRole('main')).toBeNull();
    await waitFor(() => expect(updates()).toHaveLength(1));
  });

  it('turned to landscape it shows both, and keeps the section and the field in use', async () => {
    show({ section: 'agents' });
    const field = screen.getByRole('spinbutton', { name: 'Max agents running at once' });
    field.focus();
    turn(false);
    expect(list().className.split(' ')).not.toContain('hidden');
    expect(screen.queryByRole('button', { name: 'Back to all settings' })).toBeNull();
    await steps(0);
    turn(true);
    expect(screen.getByRole('spinbutton', { name: 'Max agents running at once' })).toBe(field);
    expect(document.activeElement).toBe(field);
    await steps(1);
  });
});

describe('Settings / Appearance / Teaching tips', () => {
  it('Show tips again clears tipsSeen and says so', async () => {
    current = { ...current, ui: { ...current.ui, tipsSeen: ['commandbar.intro', 'settings.intro'] } };
    useSettings.setState({ settings: current });
    open('look');
    expect(screen.getByText(/2 of \d+ seen/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show tips again' }));
    });
    expect(updates()).toContainEqual({ ui: { tipsSeen: [] } });
    expect(current.ui.tipsSeen).toEqual([]);
    expect(useUi.getState().toasts.some((t) => t.message === 'Tips will show again as you use oIDE')).toBe(true);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Show tips again' }) as HTMLButtonElement).disabled).toBe(true));
  });

  it('keeps ids from a newer oIDE, and is off when no known tip was seen', async () => {
    current = { ...current, ui: { ...current.ui, tipsSeen: ['future.tip', 'wall.review'] } };
    useSettings.setState({ settings: current });
    open('look');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show tips again' }));
    });
    expect(current.ui.tipsSeen).toEqual(['future.tip']);
    await waitFor(() => expect(screen.getByText(/No tips seen yet/)).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Show tips again' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('when saving fails, says so and puts the list back', async () => {
    current = { ...current, ui: { ...current.ui, tipsSeen: ['commandbar.intro'] } };
    useSettings.setState({ settings: current });
    useUi.setState({ toasts: [] });
    failSettingsUpdate = true;
    open('look');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show tips again' }));
    });
    const toasts = useUi.getState().toasts;
    expect(toasts.some((t) => t.level === 'error' && t.message.startsWith('Could not save'))).toBe(true);
    expect(toasts.some((t) => t.message === 'Tips will show again as you use oIDE')).toBe(false);
    expect(useSettings.getState().settings?.ui.tipsSeen).toEqual(['commandbar.intro']);
    expect((screen.getByRole('button', { name: 'Show tips again' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Settings › Claude Code › Accounts', () => {
  it("lists the CLI's own account, adds one and opens its sign-in terminal", async () => {
    open('cli');
    const list = screen.getByRole('list', { name: 'Claude Code accounts' });
    expect(list.querySelectorAll('li')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '+ Add account' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Work' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add and sign in' }));
    });
    expect(invoke).toHaveBeenCalledWith('accounts.add', { label: 'Work' });
    // The sign-in dialog (mounted in the app frame) shows a terminal running claude for the new account.
    const signin = useTerminals.getState().groups.signin;
    expect(useTerminals.getState().sessions[signin!.active!]).toMatchObject({ kind: 'signin', account: 'acc-new001', title: 'Work' });
    expect(screen.getByRole('list', { name: 'Claude Code accounts' }).querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Remove Work' })).toBeTruthy();
    // The default account cannot be removed.
    expect(screen.queryByRole('button', { name: 'Remove Default' })).toBeNull();
  });

  it('saves the default account for new agents', () => {
    current = Settings.parse({ ...current, accounts: { defaultLabel: 'Personal', list: [{ id: 'acc-work01', label: 'Work' }] } });
    useSettings.setState({ settings: current });
    open('cli');
    const radios = screen.getAllByRole('radio', { name: 'Default for new agents' });
    expect((radios[0] as HTMLInputElement).checked).toBe(true);
    fireEvent.click(radios[1]!);
    expect(updates()).toContainEqual({ accounts: { spawnDefault: 'acc-work01' } });
  });
});

describe('Settings › Permissions › Paths that always need a person', () => {
  const project = (trusted: boolean) => ({ id: 'prj-one0001', name: 'Shop', path: '/p/shop', trusted, createdAt: 1 });
  const saved = () => invoke.mock.calls.filter(([c]) => c === 'settings.saveProjectConfig').map(([, i]) => i);

  it('lists the built-ins read-only, with no remove button', async () => {
    open('perms');
    const list = screen.getByRole('list', { name: 'Built in' });
    expect(Array.from(list.querySelectorAll('li')).map((li) => li.textContent)).toEqual(BUILTIN_HUMAN_PATHS.map((p) => `${p}Built in`));
    expect(screen.queryByRole('button', { name: /^Remove \.oide/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to Built in' })).toBeNull();
  });

  it('adds and removes a global pattern through settings.update', async () => {
    open('perms');
    fireEvent.change(screen.getByLabelText('Add a path pattern to Your list (all projects)'), { target: { value: ' src/billing/** ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Your list (all projects)' }));
    await waitFor(() => expect(updates()).toContainEqual({ permissions: { humanPaths: ['src/billing/**'] } }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove src/billing/**' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Remove src/billing/**' }));
    await waitFor(() => expect(updates()).toContainEqual({ permissions: { humanPaths: [] } }));
  });

  it('refuses a "!x" pattern with a message and saves nothing', () => {
    open('perms');
    fireEvent.change(screen.getByLabelText('Add a path pattern to Your list (all projects)'), { target: { value: '!x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Your list (all projects)' }));
    expect(screen.getByText(/Patterns can only add paths/)).toBeTruthy();
    expect(screen.getByLabelText('Add a path pattern to Your list (all projects)').getAttribute('aria-invalid')).toBe('true');
    expect(updates()).toEqual([]);
  });

  it("saves a trusted project's list with settings.saveProjectConfig", async () => {
    useProjects.setState({ list: [project(true)] });
    open('perms');
    const input = await screen.findByLabelText('Add a path pattern to In Shop');
    fireEvent.change(input, { target: { value: 'db/migrations/**' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to In Shop' }));
    await waitFor(() => expect(saved()).toEqual([{ projectId: 'prj-one0001', humanPaths: ['db/migrations/**'] }]));
    expect(screen.getByRole('button', { name: 'Remove db/migrations/**' })).toBeTruthy();
  });

  it("shows an untrusted project's list read-only with a note and no add input", async () => {
    projectHumanPaths = ['auth/**'];
    useProjects.setState({ list: [project(false)] });
    open('perms');
    await screen.findByRole('list', { name: 'In Shop' });
    expect(screen.getByText('auth/**')).toBeTruthy();
    expect(screen.getByText(/Trust this project to change its list/)).toBeTruthy();
    expect(screen.queryByLabelText('Add a path pattern to In Shop')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove auth/**' })).toBeNull();
    // The global list is still editable.
    expect(screen.getByLabelText('Add a path pattern to Your list (all projects)')).toBeTruthy();
  });
});
