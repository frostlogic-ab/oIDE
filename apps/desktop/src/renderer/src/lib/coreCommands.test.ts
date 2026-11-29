// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OideBridge } from '@oide/protocol';
import { installFallbackBridge } from './bridge';
import { commands } from './commands';
import { registerCoreCommands } from './coreCommands';
import { settings as fxSettings } from './mock/fixtures';
import { useWall } from '../screens/Wall/wallState';
import { useRouter } from '../stores/router';
import { useSettings } from '../stores/settings';
import { useShortcutsOverlay } from '../stores/shortcutsOverlay';

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command !== 'settings.update') return null;
  const patch = (input as { patch: { agents: { notifications: { snoozedUntil: number } } } }).patch;
  const cur = useSettings.getState().settings!;
  return { ...cur, agents: { ...cur.agents, notifications: { ...cur.agents.notifications, ...patch.agents.notifications } } };
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

let off: () => void;
beforeEach(() => {
  off = registerCoreCommands();
  useSettings.setState({ settings: structuredClone(fxSettings) });
  useWall.setState({ view: 'archived', searchFocusPending: false });
  useRouter.setState({ route: { screen: 'files', params: {} }, back: [], forward: [] });
  useShortcutsOverlay.setState({ open: false });
  invoke.mockClear();
});
afterEach(() => off());

describe('core commands for search, shortcuts and Do not disturb', () => {
  it('"Search agents" goes to the Active Wall and asks for the search box', async () => {
    expect(commands.get('oide.wall.search')?.title).toBe('Search agents');
    await commands.run('oide.wall.search');
    expect(useRouter.getState().route.screen).toBe('wall');
    expect(useWall.getState()).toMatchObject({ view: 'active', searchFocusPending: true });
  });

  it('"Keyboard shortcuts" opens the overlay', async () => {
    expect(commands.get('oide.shortcuts')?.title).toBe('Keyboard shortcuts');
    await commands.run('oide.shortcuts');
    expect(useShortcutsOverlay.getState().open).toBe(true);
  });

  it('the pause command pauses for an hour, then reads "Resume notifications" and resumes', async () => {
    const c = commands.get('oide.notifications.snooze')!;
    expect(c.title).toBe('Pause notifications for 1 hour');
    await commands.run(c.id);
    await vi.waitFor(() => expect(useSettings.getState().settings!.agents.notifications.snoozedUntil).toBeGreaterThan(Date.now()));
    expect(commands.get(c.id)!.title).toBe('Resume notifications');
    await commands.run(c.id);
    await vi.waitFor(() => expect(useSettings.getState().settings!.agents.notifications.snoozedUntil).toBe(0));
    expect(commands.get(c.id)!.title).toBe('Pause notifications for 1 hour');
  });
});
