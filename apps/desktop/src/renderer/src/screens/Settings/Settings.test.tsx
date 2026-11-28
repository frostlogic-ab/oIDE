// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomModel, Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { builtInPresets, builtInTechniques, seedLibrarySettings } from '../../lib/mock/library';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useCli } from '../../stores/cli';
import { useTerminals } from '../../stores/terminals';
import SettingsScreen from './index';

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object') return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) out[k] = v === null ? undefined : deepMerge(out[k], v);
  return out;
}

let current: Settings;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'settings.update':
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
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});

const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };

function open(section: string) {
  act(() => useRouter.setState({ route: { screen: 'settings', params: { section } }, back: [], forward: [] }));
  return render(<SettingsScreen />);
}

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  current = seedLibrarySettings(Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} }));
  useSettings.setState({ settings: current });
});

afterEach(() => cleanup());

const updates = () => invoke.mock.calls.filter(([c]) => c === 'settings.update').map(([, i]) => (i as { patch: unknown }).patch);

describe('Settings screen', () => {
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
    expect(screen.getByText('CLI found')).toBeTruthy();
    expect(screen.queryByText('CLI found and signed in')).toBeNull();
    cli('yes');
    expect(screen.getByText('CLI found and signed in')).toBeTruthy();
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
