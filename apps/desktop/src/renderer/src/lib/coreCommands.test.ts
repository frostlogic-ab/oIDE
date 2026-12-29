// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_COMMAND_IDS, ExtensionManifest, InstalledExtension, SetupState, type OideBridge, type Settings } from '@oide/protocol';
import { installFallbackBridge } from './bridge';
import { commands } from './commands';
import { registerCoreCommands, registerExtensionCommands } from './coreCommands';
import { settings as fxSettings } from './mock/fixtures';
import { useWall } from '../screens/Wall/wallState';
import { useRenameRequest } from '../screens/Focus/actions';
import { useRouter } from '../stores/router';
import { useSettings } from '../stores/settings';
import { useSetup } from '../stores/setup';
import { useShortcutsOverlay } from '../stores/shortcutsOverlay';
import { flushAfterCommandBar, useUi } from '../stores/ui';

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command !== 'settings.update') return null;
  const { patch } = input as { patch: { agents?: { notifications: { snoozedUntil: number } }; ui?: Partial<Settings['ui']> } };
  const cur = useSettings.getState().settings!;
  if (!patch.agents) return { ...cur, ui: { ...cur.ui, ...patch.ui } };
  return { ...cur, agents: { ...cur.agents, notifications: { ...cur.agents.notifications, ...patch.agents.notifications } } };
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

let off: () => void;
beforeEach(() => {
  off = registerCoreCommands();
  useSettings.setState({ settings: structuredClone(fxSettings) });
  useWall.setState({ view: 'archived', lastLive: 'line', searchFocusPending: false });
  useRouter.setState({ route: { screen: 'files', params: {} }, back: [], forward: [] });
  useShortcutsOverlay.setState({ open: false });
  invoke.mockClear();
});
afterEach(() => off());

describe('Extension commands', () => {
  it("are in the command bar, except those on a project's menu for some states only", () => {
    const manifest = ExtensionManifest.parse({
      name: '@acme/spanner',
      version: '1.0.0',
      oide: {
        engine: '^1.1.0',
        displayName: 'Spanner',
        contributes: {
          commands: [
            { id: 'spanner.docs', title: 'Open the docs' },
            { id: 'spanner.setup', title: 'Set up spanner' },
            { id: 'spanner.sync', title: 'Sync spanner' },
          ],
          menus: [
            { command: 'spanner.setup', context: 'project' },
            { command: 'spanner.sync', context: 'project', when: ['ready'] },
          ],
        },
      },
    });
    registerExtensionCommands([InstalledExtension.parse({ id: 'spanner', name: '@acme/spanner', version: '1.0.0', displayName: 'Spanner', source: 'folder', path: '/x', enabledGlobally: true, manifest })]);
    expect(['spanner.docs', 'spanner.setup', 'spanner.sync'].map((id) => commands.get(id) !== undefined)).toEqual([true, true, false]);
    registerExtensionCommands([]);
  });
});

describe('Set up oIDE', () => {
  it('opens setup at the first step that is not done, and says it came from the command bar', async () => {
    const settings = structuredClone(fxSettings);
    useSettings.setState({ settings: { ...settings, privacy: { ...settings.privacy, usageAnalytics: true } } });
    useSetup.setState({ state: SetupState.parse({ origin: 'existing', tabShown: false, answers: { work: 'one', subs: ['claude'] } }) });
    expect(commands.get('oide.setup')?.title).toBe('Set up oIDE');
    expect(BUILTIN_COMMAND_IDS).toContain('oide.setup');
    await commands.run('oide.setup');
    expect(useRouter.getState().route).toEqual({ screen: 'setup', params: { step: 'agents' } });
    expect(invoke).toHaveBeenCalledWith('telemetry.track', { type: 'event', name: 'setup_opened', props: { from: 'command_bar' } });
    useSetup.setState({ state: null });
  });
});

describe('Rename agent', () => {
  const focusRoute = () => useRouter.setState({ route: { screen: 'focus', params: { agentId: 'a-1' } }, back: [], forward: [] });

  it('asks the header to edit the title at once when the command bar is closed', async () => {
    focusRoute();
    useUi.getState().closeCommandBar();
    const nonce = useRenameRequest.getState().nonce;
    await commands.run('oide.agent.rename');
    expect(useRenameRequest.getState()).toMatchObject({ agentId: 'a-1', nonce: nonce + 1 });
  });

  it('waits for the command bar to close and give focus back when it was run from there', async () => {
    focusRoute();
    useUi.getState().openCommandBar('commands');
    const nonce = useRenameRequest.getState().nonce;
    await commands.run('oide.agent.rename');
    expect(useRenameRequest.getState().nonce).toBe(nonce);
    useUi.getState().closeCommandBar();
    flushAfterCommandBar(); // what the bar does as it unmounts, after restoring focus
    expect(useRenameRequest.getState()).toMatchObject({ agentId: 'a-1', nonce: nonce + 1 });
  });
});

describe('core commands for search, shortcuts and Do not disturb', () => {
  it('"Search agents" goes to the live view and asks for the search box', async () => {
    expect(commands.get('oide.wall.search')?.title).toBe('Search agents');
    await commands.run('oide.wall.search');
    expect(useRouter.getState().route.screen).toBe('wall');
    expect(useWall.getState()).toMatchObject({ view: 'line', searchFocusPending: true });
  });

  it('one command switches between the line and the tiles, and its title says to which', async () => {
    useWall.setState({ view: 'line' });
    const c = commands.get('oide.wall.switchView')!;
    expect(c.title).toBe('Show agents as tiles');
    await commands.run(c.id);
    expect(useRouter.getState().route.screen).toBe('wall');
    expect(useWall.getState().view).toBe('active');
    expect(c.title).toBe('Show agents on the line');
    await commands.run(c.id);
    expect(useWall.getState().view).toBe('line');
    expect(invoke.mock.calls.filter(([name]) => name === 'settings.update').map(([, i]) => i)).toEqual([{ patch: { ui: { agentsView: 'tiles' } } }, { patch: { ui: { agentsView: 'line' } } }]);
  });

  it('"Keyboard shortcuts" opens the overlay', async () => {
    expect(commands.get('oide.shortcuts')?.title).toBe('Keyboard shortcuts');
    await commands.run('oide.shortcuts');
    expect(useShortcutsOverlay.getState().open).toBe(true);
  });

  it('the pause command pauses for an hour, then reads "Resume notifications" and resumes', async () => {
    const c = commands.get('oide.notifications.snooze')!;
    expect(c.title).toBe('Pause notifications for 1 hour');
    expect(c.keywords).toEqual(expect.arrayContaining(['voice', 'orchestrator', 'speech']));
    await commands.run(c.id);
    await vi.waitFor(() => expect(useSettings.getState().settings!.agents.notifications.snoozedUntil).toBeGreaterThan(Date.now()));
    expect(commands.get(c.id)!.title).toBe('Resume notifications');
    await commands.run(c.id);
    await vi.waitFor(() => expect(useSettings.getState().settings!.agents.notifications.snoozedUntil).toBe(0));
    expect(commands.get(c.id)!.title).toBe('Pause notifications for 1 hour');
  });
});
