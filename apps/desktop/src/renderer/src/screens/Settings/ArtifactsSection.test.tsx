// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import SettingsScreen from './index';

let current: Settings;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'settings.update': {
      const patch = (input as { patch: { artifacts?: Partial<Settings['artifacts']> } }).patch;
      current = Settings.parse({ ...current, artifacts: { ...current.artifacts, ...patch.artifacts } });
      return current;
    }
    case 'settings.builtIns':
      return { presets: [], techniques: [] };
    case 'settings.loadErrors':
      return [];
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };

const updates = () => invoke.mock.calls.filter(([c]) => c === 'settings.update');

function open() {
  act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'artifacts' } }, back: [], forward: [] }));
  render(<SettingsScreen />);
  return screen.getByRole('spinbutton', { name: 'Versions kept per artifact' }) as HTMLInputElement;
}

function enter(field: HTMLInputElement, value: string) {
  fireEvent.change(field, { target: { value } });
  fireEvent.keyDown(field, { key: 'Enter' });
}

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  current = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} });
  useSettings.setState({ settings: current });
});
afterEach(() => cleanup());

describe('Settings › Artifacts & claude.ai › Versions kept per artifact', () => {
  it('shows 50 by default, with Keep all off', () => {
    const field = open();
    expect(screen.getByRole('heading', { name: 'Artifacts & claude.ai' })).toBeTruthy();
    expect(field.value).toBe('50');
    expect(screen.getByRole('switch', { name: 'Keep all' }).getAttribute('aria-checked')).toBe('false');
  });

  it('saves a higher number without asking', async () => {
    const field = open();
    enter(field, '120');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { artifacts: { keepVersions: 120 } } }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before a lower number; Cancel leaves the setting unchanged', async () => {
    const field = open();
    enter(field, '10');
    const dialog = await screen.findByRole('dialog', { name: 'Keep only 10 versions?' });
    expect(dialog.textContent).toContain('for good');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(updates()).toEqual([]);
    expect(useSettings.getState().settings?.artifacts.keepVersions).toBe(50);
    expect(field.value).toBe('50');
  });

  it('saves the lower number once confirmed', async () => {
    const field = open();
    enter(field, '10');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep 10 versions' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { artifacts: { keepVersions: 10 } } }));
    await waitFor(() => expect(useSettings.getState().settings?.artifacts.keepVersions).toBe(10));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refuses a number outside 5 to 1000 without saving', () => {
    const field = open();
    enter(field, '4');
    expect(screen.getByText('Enter a number from 5 to 1000')).toBeTruthy();
    enter(field, '1001');
    expect(screen.getByText('Enter a number from 5 to 1000')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(updates()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Keep all saves "all" at once; turning it off asks, since that lowers what is kept', async () => {
    const field = open();
    fireEvent.click(screen.getByRole('switch', { name: 'Keep all' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { artifacts: { keepVersions: 'all' } } }));
    await waitFor(() => expect(field.disabled).toBe(true));
    invoke.mockClear();
    fireEvent.click(screen.getByRole('switch', { name: 'Keep all' }));
    await screen.findByRole('dialog', { name: 'Keep only 50 versions?' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(updates()).toEqual([]);
    expect(useSettings.getState().settings?.artifacts.keepVersions).toBe('all');
  });

  it('a search for "versions" finds the section', () => {
    open();
    fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: 'versions' } });
    const nav = [...screen.getByRole('navigation', { name: 'Settings' }).querySelectorAll('button')].map((b) => b.textContent);
    expect(nav).toContain('Artifacts & claude.ai');
  });
});
