// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import SettingsScreen from './index';
import { testText } from './NotificationsSection';

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../lib/web/bridge')>()), isWebMode: () => web.on }));

const asked: string[] = [];
const bridge: OideBridge = {
  invoke: (async (command: string) => {
    asked.push(command);
    if (command === 'push.status') return { publicKey: 'B'.repeat(87), devices: [{ id: 'push-1', name: 'My phone', createdAt: 1, vaultAlerts: false }] };
    if (command === 'settings.builtIns') return { presets: [], techniques: [] };
    if (command === 'settings.loadErrors') return [];
    throw new Error(`[not_implemented] ${command}`);
  }) as unknown as OideBridge['invoke'],
  on: () => () => {},
  platform: 'linux',
};

beforeEach(() => {
  asked.length = 0;
  installFallbackBridge(bridge);
  useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} }) });
  act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'notify' } }, back: [], forward: [] }));
});
afterEach(() => cleanup());

// The section itself is covered in a real browser: e2e/phone-push.spec.ts.
describe('Settings › Notifications', () => {
  it('is not in the desktop app: its route opens Agents, where the notification switches are', async () => {
    web.on = false;
    render(<SettingsScreen />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Agents' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Notifications' })).toBeNull();
    expect(asked).not.toContain('push.status');
  });

  it('in web mode lists the devices, also in a browser that cannot be one itself', async () => {
    web.on = true;
    render(<SettingsScreen />);
    expect(screen.getByRole('button', { name: 'Notifications' }).getAttribute('aria-current')).toBe('page');
    expect((await screen.findByRole('listitem')).textContent).toMatch(/^My phone.*Vault alerts are off\./);
    expect(screen.getByRole('note').textContent).toContain('Notifications need HTTPS');
  });

  it('says how a test ended', () => {
    expect(testText('My phone', { outcome: 'sent' })).toEqual({ text: 'Sent to My phone. It should arrive in a few seconds.', bad: false });
    expect(testText('My phone', { outcome: 'limited', until: 1 }).text).toMatch(/^Not sent: too many tests in the last hour\. Try again after /);
    expect(testText('My phone', { outcome: 'gone' }).text).toContain('was removed');
  });
});
