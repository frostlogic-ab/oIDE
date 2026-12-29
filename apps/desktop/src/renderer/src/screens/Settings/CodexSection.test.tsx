// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Settings, type CliInfo, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { builtInPresets, builtInTechniques, seedLibrarySettings } from '../../lib/mock/library';
import { codexHealth } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useTerminals } from '../../stores/terminals';
import { codexWindowLabel } from './CodexSection';
import SettingsScreen from './index';

/** Settings › Agent CLIs › Codex (ADR 0040). The CLI facts below are those of codex 0.172.0 (tools/codex-fixtures). */

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object') return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) out[k] = v === null ? undefined : deepMerge(out[k], v);
  return out;
}

let current: Settings;
const codexInfo: CliInfo = {
  provider: 'codex',
  found: true,
  path: 'C:\\Codex\\bin\\codex.exe',
  version: '0.172.0',
  inTestedRange: true,
  signedIn: 'yes',
  features: {},
  models: [
    { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
    { id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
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
      return codexInfo;
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
const updates = () => invoke.mock.calls.filter(([c]) => c === 'settings.update').map(([, i]) => (i as { patch: unknown }).patch);

function open() {
  act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'codex' } }, back: [], forward: [] }));
  return render(<SettingsScreen />);
}

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  current = seedLibrarySettings(Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} }));
  useSettings.setState({ settings: current });
  useCodex.setState({ info: codexInfo, detected: true });
});
afterEach(() => cleanup());

describe('Settings › Codex', () => {
  it('shows codex’s path, version and sign-in, and Sign in opens a terminal running codex login', () => {
    open();
    expect(screen.getByText('Codex CLI found and signed in')).toBeTruthy();
    expect(screen.getByText('C:\\Codex\\bin\\codex.exe · 0.172.0')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const s = Object.values(useTerminals.getState().sessions).find((x) => x.kind === 'signin');
    expect(s).toMatchObject({ provider: 'codex', title: 'Codex' });
  });

  it('says when Codex is signed out or not found', () => {
    act(() => useCodex.setState({ info: { ...codexInfo, signedIn: 'no' }, detected: true }));
    open();
    expect(screen.getByText('Codex CLI found, not signed in')).toBeTruthy();
    cleanup();
    act(() => useCodex.setState({ info: { provider: 'codex', found: false, inTestedRange: false, signedIn: 'unknown', features: {} }, detected: true }));
    open();
    expect(screen.getByText('Codex CLI not found')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });

  it('shows how to install a missing Codex, and Check again finds it once installed', async () => {
    const missing: CliInfo = { provider: 'codex', found: false, inTestedRange: false, signedIn: 'unknown', features: {} };
    act(() => useCodex.setState({ info: missing, detected: true }));
    open();
    expect(screen.getByText('powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"')).toBeTruthy();
    expect(screen.getByText(/run this in PowerShell/)).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Codex install instructions' }));
    expect(invoke).toHaveBeenCalledWith('shell.openExternal', { url: 'https://github.com/openai/codex' });

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(invoke).toHaveBeenCalledWith('providers.detect', { provider: 'codex', refresh: true });
    await waitFor(() => expect(screen.getByText('Codex CLI found and signed in')).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'Codex install instructions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy the Codex install command' })).toBeNull();
  });

  it('shows the macOS and Linux command there', () => {
    installFallbackBridge({ ...bridge, platform: 'linux' });
    act(() => useCodex.setState({ info: { ...codexInfo, found: false }, detected: true }));
    open();
    expect(screen.getByText('curl -fsSL https://chatgpt.com/codex/install.sh | sh')).toBeTruthy();
    expect(screen.getByText(/run this in a terminal/)).toBeTruthy();
  });

  it('shows the plan, its usage window and a reached limit with its reset', () => {
    act(() => useCodex.setState({ info: { ...codexInfo, planName: 'free', usage: [{ usedPercent: 12, windowMinutes: 43200, resetsAt: Date.now() + 86_400_000 }], rateLimitedUntil: Date.now() + 2 * 3_600_000 }, detected: true }));
    open();
    expect(screen.getByText(/Plan: free/)).toBeTruthy();
    expect(screen.getByText(/^30 days: 12% used/)).toBeTruthy();
    expect(screen.getByText(/^Usage limit reached · resets in 2 h/)).toBeTruthy();
  });

  it('saves the default model and mode; Bypass is off by default and offered only once allowed', () => {
    open();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'gpt-5.6-terra' } });
    expect(updates().at(-1)).toEqual({ codex: { defaultModel: 'gpt-5.6-terra' } });
    const mode = screen.getByRole('combobox', { name: 'Default mode' }) as HTMLSelectElement;
    expect([...mode.options].some((o) => o.value === 'bypassPermissions')).toBe(false);
    const allow = screen.getByRole('checkbox', { name: 'Allowed' }) as HTMLInputElement;
    expect(allow.checked).toBe(false);
    fireEvent.click(allow);
    expect(updates().at(-1)).toEqual({ codex: { allowBypass: true } });
  });

  it('explains how Codex agents differ', () => {
    open();
    expect(screen.getByText('How Codex agents differ')).toBeTruthy();
    expect(screen.getByText(/A Codex reviewer .* runs in Codex.s read-only sandbox/)).toBeTruthy();
  });
});

describe('codexHealth and codexWindowLabel', () => {
  it('reads the CLI state', () => {
    expect(codexHealth(null, false)).toBe('checking');
    expect(codexHealth(null, true)).toBe('missing');
    expect(codexHealth({ ...codexInfo, inTestedRange: false }, true)).toBe('untested');
    expect(codexHealth(codexInfo, true)).toBe('connected');
    expect(codexHealth({ ...codexInfo, signedIn: 'unknown' }, true)).toBe('sign-in-unknown');
    expect(codexHealth({ ...codexInfo, signedIn: 'unknown' }, true, true)).toBe('sign-in-checking');
  });
  it('names usage windows as people say them', () => {
    expect(codexWindowLabel(43200)).toBe('30 days');
    expect(codexWindowLabel(300)).toBe('5 hours');
    expect(codexWindowLabel(10080)).toBe('7 days');
    expect(codexWindowLabel(90)).toBe('90 minutes');
  });
});
