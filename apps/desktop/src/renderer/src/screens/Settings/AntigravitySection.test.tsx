// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Settings, type CliInfo, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { builtInPresets, builtInTechniques, seedLibrarySettings } from '../../lib/mock/library';
import { useAgy } from '../../stores/agy';
import { agyHealth } from '../../stores/cli';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useTerminals } from '../../stores/terminals';
import { agyModelGroups } from './AntigravitySection';
import SettingsScreen from './index';

/** Settings grouped by agent CLI and the Antigravity section (ADR 0030). */

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object') return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) out[k] = v === null ? undefined : deepMerge(out[k], v);
  return out;
}

let current: Settings;
const agyInfo: CliInfo = {
  provider: 'antigravity',
  found: true,
  path: 'C:\\agy\\agy.exe',
  version: '1.5.20',
  inTestedRange: true,
  signedIn: 'unknown',
  features: {},
  models: [
    { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' },
  ],
};
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'settings.update':
      current = Settings.parse(deepMerge(current, (input as { patch: unknown }).patch));
      return current;
    case 'settings.builtIns':
      return { presets: builtInPresets, techniques: builtInTechniques };
    case 'settings.loadErrors':
      return [];
    case 'providers.detect':
      return agyInfo;
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
const updates = () => invoke.mock.calls.filter(([c]) => c === 'settings.update').map(([, i]) => (i as { patch: unknown }).patch);

function open(section: string) {
  act(() => useRouter.setState({ route: { screen: 'settings', params: { section } }, back: [], forward: [] }));
  return render(<SettingsScreen />);
}

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  current = seedLibrarySettings(Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} }));
  useSettings.setState({ settings: current });
  useAgy.setState({ info: agyInfo, detected: true });
});
afterEach(() => cleanup());

describe('Settings nav grouped by agent CLI', () => {
  it('lists Claude Code, Antigravity and Codex under Agent CLIs, and the rest under Work and App', () => {
    open('cli');
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    const clis = within(nav).getByRole('group', { name: 'Agent CLIs' });
    expect(within(clis).getAllByRole('button').map((b) => b.textContent)).toEqual(['Claude Code', 'Antigravity', 'Codex']);
    expect(within(within(nav).getByRole('group', { name: 'Work' })).getByRole('button', { name: 'Agents' })).toBeTruthy();
    expect(within(within(nav).getByRole('group', { name: 'App' })).getByRole('button', { name: 'Privacy' })).toBeTruthy();
    // Models is a tab of Claude Code now, not its own nav entry.
    expect(within(nav).queryByRole('button', { name: 'Models' })).toBeNull();
  });

  it('opens Claude Code › Models for the old `models` route, with Claude Code current in the nav', () => {
    open('models');
    expect(screen.getByRole('tab', { name: 'Models' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Claude Code' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Default focus')).toBeTruthy();
  });

  it('switches Claude Code tabs through the route', () => {
    open('cli');
    fireEvent.click(screen.getByRole('tab', { name: 'Models' }));
    const r = useRouter.getState().route;
    expect(r.screen === 'settings' && r.params.section).toBe('models');
  });

  it('finds the Antigravity section and the Models tab from search', () => {
    open('cli');
    fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: 'gemini' } });
    expect(screen.getByRole('button', { name: 'Antigravity' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: 'presets' } });
    expect(screen.getByRole('button', { name: 'Claude Code › Models' })).toBeTruthy();
  });
});

describe('Settings › Antigravity', () => {
  it('shows agy’s path and version, and Sign in opens a terminal running agy', () => {
    open('antigravity');
    expect(screen.getByText('Antigravity CLI found, sign-in not checked')).toBeTruthy();
    expect(screen.getByText('C:\\agy\\agy.exe · 1.5.20')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const s = Object.values(useTerminals.getState().sessions).find((x) => x.kind === 'signin');
    expect(s).toMatchObject({ provider: 'antigravity', title: 'Antigravity' });
    expect(s?.account).toBeUndefined();
  });

  it('shows the plan agy reported and a used-up quota with its reset', () => {
    act(() => useAgy.setState({ info: { ...agyInfo, signedIn: 'yes', planName: 'Antigravity Starter Quota', rateLimitedUntil: Date.now() + 3 * 3_600_000 }, detected: true }));
    open('antigravity');
    expect(screen.getByText(/Plan: Antigravity Starter Quota/)).toBeTruthy();
    expect(screen.getByText(/^Quota used up · resets in 3 h/)).toBeTruthy();
  });

  it('says when agy is missing and offers no sign-in', () => {
    act(() => useAgy.setState({ info: { ...agyInfo, found: false, path: undefined, version: undefined, models: undefined }, detected: true }));
    open('antigravity');
    expect(screen.getByText('Antigravity CLI not found')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });

  it('shows how to install a missing agy, and Check again finds it once installed', async () => {
    act(() => useAgy.setState({ info: { ...agyInfo, found: false, path: undefined, version: undefined, models: undefined }, detected: true }));
    open('antigravity');
    expect(screen.getByText('irm https://antigravity.google/cli/install.ps1 | iex')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Antigravity install instructions' }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: 'https://antigravity.google/docs/cli' });

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(invoke).toHaveBeenCalledWith('providers.detect', { provider: 'antigravity', refresh: true });
    await waitFor(() => expect(screen.getByText('C:\\agy\\agy.exe · 1.5.20')).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'Antigravity install instructions' })).toBeNull();
  });

  it('shows agy’s macOS and Linux command there', () => {
    installFallbackBridge({ ...bridge, platform: 'darwin' });
    act(() => useAgy.setState({ info: { ...agyInfo, found: false }, detected: true }));
    open('antigravity');
    expect(screen.getByText('curl -fsSL https://antigravity.google/cli/install.sh | bash')).toBeTruthy();
  });

  it('saves the default model (agy’s default clears it), mode, Bypass and flags under antigravity', async () => {
    open('antigravity');
    const model = screen.getByRole('combobox', { name: 'Model' });
    fireEvent.change(model, { target: { value: 'gemini-3.8-flash-low' } });
    fireEvent.change(model, { target: { value: 'default' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Default mode' }), { target: { value: 'plan' } });
    fireEvent.click(screen.getByRole('checkbox'));
    const flags = screen.getByRole('textbox', { name: 'Extra CLI flags' });
    fireEvent.change(flags, { target: { value: '--sandbox' } });
    fireEvent.blur(flags);
    await waitFor(() =>
      expect(updates()).toEqual([
        { antigravity: { defaultModel: 'gemini-3.8-flash-low' } },
        { antigravity: { defaultModel: null } },
        { antigravity: { defaultMode: 'plan' } },
        { antigravity: { allowBypass: true } },
        { antigravity: { extraFlags: '--sandbox' } },
      ]),
    );
  });

  it('keeps a saved model agy no longer lists selectable', () => {
    useSettings.setState({ settings: { ...current, antigravity: { ...current.antigravity, defaultModel: 'gemini-old' } } });
    open('antigravity');
    expect((screen.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('gemini-old');
    expect(screen.getByRole('option', { name: 'gemini-old (not listed by agy)' })).toBeTruthy();
  });

  it('turning Bypass off moves a Bypass default mode back to Auto', async () => {
    useSettings.setState({ settings: { ...current, antigravity: { ...current.antigravity, allowBypass: true, defaultMode: 'bypassPermissions' } } });
    open('antigravity');
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(updates()).toEqual([{ antigravity: { allowBypass: false, defaultMode: 'auto' } }]));
  });
});

describe('Antigravity helpers', () => {
  it('reports health like the Claude Code card', () => {
    expect(agyHealth(null, false)).toBe('checking');
    expect(agyHealth(null, true)).toBe('missing');
    expect(agyHealth({ ...agyInfo, signedIn: 'no' }, true)).toBe('sign-in');
    expect(agyHealth({ ...agyInfo, inTestedRange: false }, true)).toBe('untested');
    expect(agyHealth(agyInfo, true)).toBe('sign-in-unknown');
    expect(agyHealth(agyInfo, true, true)).toBe('sign-in-checking');
    expect(agyHealth({ ...agyInfo, signedIn: 'yes' }, true, true)).toBe('connected');
  });

  it('groups agy models by family', () => {
    expect(agyModelGroups(agyInfo.models!).map((g) => g.family)).toEqual(['Gemini 4 Hydrogen', 'Gemini 3.8 Flash']);
  });
});

describe('Settings › Agents', () => {
  it('saves the agent CLI for new agents', async () => {
    open('agents');
    fireEvent.click(screen.getByRole('radio', { name: 'Antigravity' }));
    await waitFor(() => expect(updates()).toContainEqual({ spawn: { defaultProvider: 'antigravity' } }));
  });
});
