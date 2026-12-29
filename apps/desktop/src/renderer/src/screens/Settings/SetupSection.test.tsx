// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Settings, SetupState, applySetupUpdate, defaultBoard, type CliInfo, type OideBridge, type OrchestratorStatus, type Project, type SetupUpdateInput, type VaultStatus, type VoiceSetupStatus } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { useAccounts } from '../../stores/accounts';
import { useAgy } from '../../stores/agy';
import { useCli } from '../../stores/cli';
import { useCodex } from '../../stores/codex';
import { useOrchestrator } from '../../stores/orchestrator';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { useSetup } from '../../stores/setup';
import { useUi } from '../../stores/ui';
import { useVault } from '../../stores/vault';
import SettingsScreen from './index';

/** Settings › Setup inside the Settings screen, from what the stores and main say (wiki setup.md › Settings › Setup). */

type Tree = Record<string, unknown>;
const SHOP: Project = { id: 'shop', name: 'acme-shop', path: '/code/acme-shop', trusted: true, createdAt: 1 };
const DOCS: Project = { id: 'docs', name: 'acme-docs', path: '/code/acme-docs', trusted: false, createdAt: 2 };
const CHECK = { id: 'test', name: 'Test', command: 'pnpm test', timeoutSec: 900 };

/** The shop's board and checks in main. */
let ready: boolean;
let updates: SetupUpdateInput[];
let failUpdate: boolean;

async function invoke(command: string, input: unknown): Promise<unknown> {
  switch (command) {
    case 'setup.update':
      if (failUpdate) throw new Error('disk full');
      updates.push(input as SetupUpdateInput);
      return applySetupUpdate(useSetup.getState().state!, input as SetupUpdateInput);
    case 'checks.forProject': {
      const { projectId } = input as { projectId: string };
      return { checks: ready ? [CHECK] : [], trusted: projectId === 'shop', accepted: true, hash: '0'.repeat(64), exists: ready, errors: [], setup: { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install' } };
    }
    case 'artifacts.list':
      return ready ? [{ id: 'art-shop', title: 'Shop board', kind: 'board', projectId: 'shop' }] : [];
    case 'settings.loadErrors':
      return [];
    case 'artifacts.get':
      return { meta: { id: 'art-shop' }, content: JSON.stringify(defaultBoard()) };
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
}

const cli = (p: Partial<CliInfo> = {}) => ({ info: { found: true, signedIn: 'yes', inTestedRange: true, features: {}, ...p } as CliInfo, detected: true });
const missing = cli({ found: false, signedIn: 'unknown' });
const voice = (installed: boolean) => ({ available: true, offer: false, stt: { installed }, tts: { installed }, bytes: 0, ready: false }) as unknown as VoiceSetupStatus;
const seedSettings = (patch: { orchestrator?: Tree; agents?: Tree } = {}) =>
  useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, permissions: {}, ui: {}, orchestrator: patch.orchestrator ?? {}, agents: { notifications: {}, ...patch.agents } }) });
const seedSetup = (p: Partial<SetupState> = {}) => useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, ...p }) });

/** The design's three states. */
function nothingDone() {
  ready = false;
  seedSettings();
  seedSetup();
  for (const store of [useCli, useCodex, useAgy]) store.setState(missing);
  useVoiceSetup.setState({ status: voice(false) });
  useVault.setState({ status: { state: 'none', runningSince: 1 } as VaultStatus });
  useProjects.setState({ list: [], loaded: true });
}
function partlyDone() {
  nothingDone();
  seedSetup({ answers: { work: 'auto', subs: ['claude'] }, visited: ['how', 'agents', 'voice'] });
  useCli.setState(cli());
  useProjects.setState({ list: [SHOP], loaded: true });
}
function allDone() {
  partlyDone();
  ready = true;
  seedSettings({ orchestrator: { enabled: true }, agents: { landing: { mode: { shop: 'manual' } } } });
  seedSetup({ answers: { work: 'auto', subs: ['claude'] }, visited: ['how', 'agents', 'voice', 'suggested', 'vault', 'project'] });
  useVoiceSetup.setState({ status: voice(true) });
  useVault.setState({ status: { state: 'locked', runningSince: 1 } as VaultStatus });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
  updates = [];
  failUpdate = false;
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' });
  useAccounts.setState({ usage: [] });
  useOrchestrator.setState({ status: { state: 'idle', voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } } as OrchestratorStatus });
  useRouter.setState({ route: { screen: 'settings', params: { section: 'first-run' } }, back: [], forward: [] });
  useUi.setState({ toasts: [] });
  nothingDone();
});
afterEach(cleanup);

async function show() {
  render(<SettingsScreen />);
  await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
}
const under = () => screen.getByRole('heading', { level: 1, name: 'Setup' }).nextElementSibling!.textContent;
const steps = () => screen.getAllByRole('listitem').map((li) => `${li.querySelector('div > span')!.textContent} [${li.querySelector('button')?.textContent ?? ''}]`);
const nav = () => screen.getByRole('button', { name: 'Setup' });
const count = () => {
  const id = nav().getAttribute('aria-describedby');
  return id ? document.getElementById(id)!.textContent : null;
};
const goOn = () => screen.queryByRole('button', { name: 'Go on with setup' });
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const route = () => useRouter.getState().route;
const reminder = () => screen.getByRole<HTMLButtonElement>('switch', { name: 'Show unfinished setup in the status bar' });
const projectLine = (name: string) => screen.getByText(name).closest('[data-settings-row]')!.textContent;
/** The project's setup list, scrolled to and focused in Settings › Projects. */
const onSetupList = () => waitFor(() => expect(document.activeElement?.id).toBe('settings-project-setup-shop'));

describe("Settings › Setup: the design's three states", () => {
  it('partly done: done, skipped and not done, and how far the project is', async () => {
    partlyDone();
    await show();
    expect(under()).toBe('Go on where you left off. What you set elsewhere in Settings counts too.');
    expect(steps()).toEqual([
      'How you work: done [Change]',
      'Agents: done [Change]',
      'Voice: skipped [Set up]',
      'Suggested settings: not done [Set up]',
      'Vault: not done [Set up]',
      'First project: done [Change]',
    ]);
    expect(screen.getByText('The orchestrator, speech recognition and its voice.')).toBeTruthy();
    expect(count()).toBe('3 of 6');
    expect(projectLine('acme-shop')).toBe('acme-shop2 of 5 parts set upGo on');
    await press('Go on setting up acme-shop');
    await onSetupList();
  });

  it('nothing done: every step has Set up, and there is no list of projects', async () => {
    await show();
    expect(steps()).toEqual(['How you work', 'Agents', 'Voice', 'Suggested settings', 'Vault', 'First project'].map((s) => `${s}: not done [Set up]`));
    expect(count()).toBe('0 of 6');
    expect(goOn()).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Projects' })).toBeNull();
  });

  it('all done: every step has Change, nothing to go on with, and Open leads to the setup list', async () => {
    allDone();
    await show();
    expect(under()).toBe('Everything is set up. Open a step to change it.');
    expect(steps()).toEqual(['How you work', 'Agents', 'Voice', 'Suggested settings', 'Vault', 'First project'].map((s) => `${s}: done [Change]`));
    expect(count()).toBe('6 of 6');
    expect(goOn()).toBeNull();
    expect(projectLine('acme-shop')).toBe('acme-shop5 of 5 parts set upOpen');
    await press('Open the setup list of acme-shop');
    await onSetupList();
  });
});

describe('Settings › Setup: the ways in', () => {
  it('Go on with setup opens the first step not done; Set up and Change open their own', async () => {
    partlyDone();
    await show();
    await press('Go on with setup');
    expect(route()).toEqual({ screen: 'setup', params: { step: 'voice' } });
    for (const [name, step] of [['Set up: Vault', 'vault'], ['Change: How you work', 'how']] as const) {
      act(() => useRouter.getState().navigate('settings', { section: 'first-run' }));
      await press(name);
      expect(route()).toEqual({ screen: 'setup', params: { step } });
    }
  });

  it('a step set up elsewhere is done here at once, though nobody opened it in setup', async () => {
    seedSetup({ origin: 'existing', tabShown: false });
    await show();
    expect(steps()[4]).toBe('Vault: not done [Set up]');
    act(() => useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 2 } as VaultStatus }));
    expect(steps()[4]).toBe('Vault: done [Change]');
    expect(count()).toBe('1 of 6');
  });

  it('says nothing of a step main has not answered for, and gives no count yet', async () => {
    allDone();
    useVault.setState({ status: null });
    await show();
    expect(steps()[4]).toBe('Vault []');
    expect(count()).toBeNull();
    expect(goOn()).toBeNull();
  });

  it('lists every project, an untrusted one too', async () => {
    partlyDone();
    useProjects.setState({ list: [SHOP, DOCS], loaded: true });
    await show();
    expect(projectLine('acme-docs')).toBe('acme-docs0 of 5 parts set upGo on');
  });
});

describe('Settings › Setup: the reminder', () => {
  it('a fresh profile: on, and off when switched', async () => {
    await show();
    expect(reminder().getAttribute('aria-checked')).toBe('true');
    fireEvent.click(reminder());
    await waitFor(() => expect(reminder().getAttribute('aria-checked')).toBe('false'));
    expect(updates).toEqual([{ tabShown: false }]);
  });

  it('a profile that used oIDE before: off until they turn it on', async () => {
    seedSetup({ origin: 'existing', tabShown: false });
    await show();
    expect(reminder().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(reminder());
    await waitFor(() => expect(reminder().getAttribute('aria-checked')).toBe('true'));
    expect(updates).toEqual([{ tabShown: true }]);
  });

  it('says so when it cannot be saved, and stays as it was', async () => {
    failUpdate = true;
    await show();
    fireEvent.click(reminder());
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.message.includes('disk full'))).toBe(true));
    expect(reminder().getAttribute('aria-checked')).toBe('true');
  });
});
