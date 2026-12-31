// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, SetupState, applySetupUpdate, type CliInfo, type OideBridge, type OrchestratorStatus, type Project, type SetupUpdateInput, type VaultStatus, type VoiceSetupStatus } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { stubMedia } from '../../lib/mediaTestHelper';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { useAccounts } from '../../stores/accounts';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useOrchestrator } from '../../stores/orchestrator';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { usePrivacyQuestion } from '../../stores/privacyQuestion';
import { useSettings } from '../../stores/settings';
import { connectSetup, useSetup } from '../../stores/setup';
import { TIP_GAP_MS, resetTips } from '../../stores/tips';
import { useUi } from '../../stores/ui';
import { useVault } from '../../stores/vault';
import SetupScreen from '../../screens/Setup';
import { PhoneNav } from './PhoneNav';
import { Rail } from './Rail';
import { SETTINGS_TIP_DELAY_MS, SetupTab } from './SetupTab';
import { SetupHeader } from './SetupHeader';

/** Unfinished setup as a tab in the status bar, from what the stores and main say (wiki setup.md › The tab in the status bar). */

let updates: SetupUpdateInput[];
let opened: unknown[];
let failUpdate: boolean;
/** Main's event, as another window's change sends it. */
let changed: (state: SetupState) => void;

async function invoke(command: string, input: unknown): Promise<unknown> {
  switch (command) {
    case 'setup.update':
      if (failUpdate) throw new Error('disk full');
      updates.push(input as SetupUpdateInput);
      return applySetupUpdate(useSetup.getState().state!, input as SetupUpdateInput);
    case 'settings.update': {
      const cur = useSettings.getState().settings!;
      return { ...cur, ui: { ...cur.ui, ...(input as { patch: { ui: object } }).patch.ui } };
    }
    case 'telemetry.track':
      if ((input as { name: string }).name === 'setup_opened') opened.push((input as { props: unknown }).props);
      return null;
    default:
      return null;
  }
}

const missing = { info: { found: false, signedIn: 'unknown', inTestedRange: true, features: {} } as unknown as CliInfo, detected: true };
const voice = (installed: boolean) => ({ available: true, offer: false, stt: { installed }, tts: { installed }, bytes: 0, ready: false }) as unknown as VoiceSetupStatus;
const seedSetup = (p: Partial<SetupState> = {}) => useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, left: true, ...p }) });
const seedSettings = (tipsSeen: string[] = [], enabled = false) =>
  useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, permissions: {}, ui: { tipsSeen }, orchestrator: { enabled }, agents: { notifications: {} }, privacy: { usageAnalytics: true } }) });

let disconnect: () => void;
beforeEach(() => {
  updates = [];
  opened = [];
  failUpdate = false;
  changed = () => undefined;
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((name: string, listener: (state: SetupState) => void) => {
      if (name === 'setup.changed') changed = listener;
      return () => undefined;
    }) as unknown as OideBridge['on'],
    platform: 'linux',
  });
  disconnect = connectSetup();
  resetTips();
  usePrivacyQuestion.setState({ over: true });
  seedSettings();
  // Left on the second step: only How you work is done.
  seedSetup({ answers: { work: 'auto', subs: ['claude'] }, visited: ['how', 'agents'] });
  for (const store of [useCli, useCodex, useAgy]) store.setState(missing);
  useAccounts.setState({ usage: [] });
  useVoiceSetup.setState({ status: voice(false) });
  useVault.setState({ status: { state: 'none', runningSince: 1 } as VaultStatus });
  useProjects.setState({ list: [], loaded: true });
  useOrchestrator.setState({ status: { state: 'idle', voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } } as OrchestratorStatus });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  useUi.setState({ toasts: [] });
});
afterEach(() => {
  disconnect();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tab = () => screen.queryByRole('group', { name: 'Setup, not finished' });
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const toasts = () => useUi.getState().toasts.map((t) => `${t.level}: ${t.message}`);
const route = () => useRouter.getState().route;

describe('the Setup tab', () => {
  it('shows after leaving a fresh setup, with how many steps are done', async () => {
    seedSetup({ left: false });
    useRouter.setState({ route: { screen: 'setup', params: { step: 'how' } } });
    function Window() {
      return useRouter((s) => s.route.screen === 'setup') ? (
        <>
          <SetupHeader title="Set up oIDE" />
          <SetupScreen />
        </>
      ) : (
        <SetupTab />
      );
    }
    render(<Window />);
    expect(tab()).toBeNull();
    await press('Skip setup');
    expect(tab()!.textContent).toBe('Setup0 of 6 done');
    expect(screen.getByRole('button', { name: 'Setup, 0 of 6 done' }).title).toBe('Go on with setup');
  });

  describe('when Skip setup is pressed without setup\'s screen, which has not loaded or failed', () => {
    function Window() {
      return useRouter((s) => s.route.screen === 'setup') ? <SetupHeader title="Set up oIDE" /> : <SetupTab />;
    }
    beforeEach(() => {
      seedSetup({ left: false });
      useRouter.setState({ route: { screen: 'setup', params: { step: 'how' } } });
    });

    it('is saved and shows all the same', async () => {
      render(<Window />);
      await press('Skip setup');
      expect(updates).toEqual([{ visited: ['how'], left: true }]);
      expect(useSetup.getState().state).toMatchObject({ visited: ['how'], left: true });
      expect(tab()!.textContent).toBe('Setup0 of 6 done');
    });

    it('is saved once when the screen was drawn and then failed', async () => {
      const setup = render(<SetupScreen />);
      setup.unmount();
      expect(updates).toEqual([]);
      render(<Window />);
      await press('Skip setup');
      expect(updates).toEqual([{ visited: ['how'], left: true }]);
    });

    it('leaves setup also when that cannot be saved', async () => {
      failUpdate = true;
      render(<Window />);
      await press('Skip setup');
      expect(route().screen).toBe('wall');
      expect(toasts()).toEqual([]);
    });
  });

  it('is not there before setup was left once', () => {
    seedSetup({ left: false });
    render(<SetupTab />);
    expect(tab()).toBeNull();
  });

  it('an existing profile has none, also after a visit to setup, until the person switches it on', () => {
    seedSetup({ origin: 'existing', tabShown: false, left: true });
    render(<SetupTab />);
    expect(tab()).toBeNull();
    // Settings › Setup, by someone who never opened setup.
    act(() => seedSetup({ origin: 'existing', tabShown: true, left: false }));
    expect(tab()).toBeTruthy();
  });

  it('a click goes on at the first step not done', async () => {
    render(<SetupTab />);
    await press('Setup, 1 of 6 done');
    expect(route()).toEqual({ screen: 'setup', params: { step: 'agents' } });
    expect(opened).toEqual([{ from: 'status_bar' }]);
  });

  it('× hides it, and says where setup stays', async () => {
    render(<SetupTab />);
    await press('Hide setup from the status bar');
    expect(updates).toEqual([{ tabShown: false }]);
    expect(tab()).toBeNull();
    expect(toasts()).toEqual(['info: Setup stays in Settings › Setup']);
    expect(route().screen).toBe('wall');
  });

  it('stays, with the reason, when hiding it cannot be saved', async () => {
    failUpdate = true;
    render(<SetupTab />);
    await press('Hide setup from the status bar');
    expect(tab()).toBeTruthy();
    expect(toasts()).toEqual(['error: Could not hide setup: disk full']);
  });

  it('goes when another window hid it', () => {
    render(<SetupTab />);
    expect(tab()).toBeTruthy();
    act(() => changed({ ...useSetup.getState().state!, tabShown: false }));
    expect(tab()).toBeNull();
    expect(toasts()).toEqual([]);
  });

  it('counts what is set up elsewhere, and goes by itself once all six are done', () => {
    seedSetup({ answers: { work: 'auto', subs: ['claude'] }, visited: ['agents', 'suggested'] });
    seedSettings([], true);
    useCli.setState({ info: { ...missing.info, found: true, signedIn: 'yes' }, detected: true });
    useVoiceSetup.setState({ status: voice(true) });
    useVault.setState({ status: { state: 'locked', runningSince: 1 } as VaultStatus });
    render(<SetupTab />);
    expect(tab()!.textContent).toBe('Setup5 of 6 done');
    act(() => useProjects.setState({ list: [{ id: 'shop', name: 'acme-shop', path: '/code/acme-shop', trusted: true, createdAt: 1 } satisfies Project] }));
    expect(tab()).toBeNull();
  });

  it('waits until main has answered for every step: the count and the first open step would be wrong', () => {
    useVault.setState({ status: null });
    render(<SetupTab />);
    expect(tab()).toBeNull();
    act(() => useVault.setState({ status: { state: 'none', runningSince: 1 } as VaultStatus }));
    expect(tab()).toBeTruthy();
  });

  it('on a phone it is a chip above the bar, gone from a phone whose person hid it', async () => {
    stubMedia({ phone: true, touch: true });
    render(<PhoneNav active="agents" />);
    expect(within(tab()!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Setup, 1 of 6 done', 'Hide setup']);
    await press('Hide setup');
    expect(tab()).toBeNull();
  });
});

describe('the first tip', () => {
  const tips = () => screen.queryAllByRole('dialog').map((d) => d.getAttribute('aria-label') ?? document.getElementById(d.getAttribute('aria-labelledby')!)?.textContent);
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  const seen = () => useSettings.getState().settings!.ui.tipsSeen;
  const frame = () =>
    render(
      <>
        <Rail active="agents" />
        <SetupTab />
      </>,
    );
  beforeEach(() => void vi.useFakeTimers());

  it('with the tab: Finish setup any time, once, and not Make oIDE yours, also after ×', async () => {
    frame();
    await wait(SETTINGS_TIP_DELAY_MS);
    expect(tips()).toEqual(['Finish setup any time']);
    expect(screen.getByRole('dialog').textContent).toContain('It waits here and in Settings › Setup.');
    expect(seen()).toEqual(['setup.resume']);
    await press('Hide setup from the status bar');
    expect(tips()).toEqual([]);
    await wait(TIP_GAP_MS + SETTINGS_TIP_DELAY_MS * 3);
    expect(tips()).toEqual([]);
  });

  it('without the tab: Make oIDE yours, and no second one when the tab is switched on later', async () => {
    seedSetup({ origin: 'existing', tabShown: false, left: false });
    frame();
    await wait(SETTINGS_TIP_DELAY_MS);
    expect(tips()).toEqual(['Make oIDE yours']);
    await press('Got it');
    act(() => seedSetup({ origin: 'existing', tabShown: true, left: false }));
    expect(tab()).toBeTruthy();
    await wait(TIP_GAP_MS + SETTINGS_TIP_DELAY_MS * 3);
    expect(tips()).toEqual([]);
    expect(seen()).toEqual(['settings.intro']);
  });

  it('on the tab it comes after the privacy question, however long that takes', async () => {
    usePrivacyQuestion.setState({ over: false });
    frame();
    await wait(SETTINGS_TIP_DELAY_MS * 3);
    expect(tips()).toEqual([]);
    act(() => usePrivacyQuestion.setState({ over: true }));
    await wait(SETTINGS_TIP_DELAY_MS);
    expect(tips()).toEqual(['Finish setup any time']);
  });

  it('on a phone, the same choice', async () => {
    stubMedia({ phone: true, touch: true });
    render(<PhoneNav active="agents" />);
    await wait(SETTINGS_TIP_DELAY_MS);
    expect(tips()).toEqual(['Finish setup any time']);
  });

  it('says nothing before it knows whether there is a tab', async () => {
    useVault.setState({ status: null });
    frame();
    await wait(SETTINGS_TIP_DELAY_MS * 3);
    expect(tips()).toEqual([]);
  });
});
