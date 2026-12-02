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
      const patch = (input as { patch: { editor?: Partial<Settings['editor']> } }).patch;
      current = { ...current, editor: { ...current.editor, ...patch.editor } };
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

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  current = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} });
  useSettings.setState({ settings: current });
});
afterEach(() => cleanup());

describe('Settings › Editor', () => {
  it('Auto save is on by default and turns off with its switch', async () => {
    expect(current.editor.autoSave).toBe(true);
    // Settings saved before Auto save existed parse with it on.
    expect(Settings.parse({ ...current, editor: { npmVersions: false } }).editor).toEqual({ npmVersions: false, autoSave: true });

    act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'editor' } }, back: [], forward: [] }));
    render(<SettingsScreen />);
    expect(screen.getByRole('heading', { name: 'Editor' })).toBeTruthy();
    const toggle = screen.getByRole('switch', { name: 'Auto save' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.update', { patch: { editor: { autoSave: false } } }));
    await waitFor(() => expect(useSettings.getState().settings?.editor.autoSave).toBe(false));
  });
});
