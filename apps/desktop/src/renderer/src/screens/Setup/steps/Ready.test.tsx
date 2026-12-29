// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, SetupState, applySetupUpdate, defaultBoard, type CliInfo, type OideBridge, type OrchestratorStatus, type Project, type SetupStep, type SetupUpdateInput, type VaultStatus, type VoiceSetupStatus } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { stubMedia } from '../../../lib/mediaTestHelper';
import { useVoiceSetup } from '../../../lib/voice/voiceSetup';
import { useAccounts } from '../../../stores/accounts';
import { useAgy } from '../../../stores/agy';
import { useCli } from '../../../stores/cli';
import { useCodex } from '../../../stores/codex';
import { useOrchestrator } from '../../../stores/orchestrator';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useSetup } from '../../../stores/setup';
import { useVault } from '../../../stores/vault';
import SetupScreen from '../index';

/** Setup's last page inside the setup screen, from what the stores and main say (wiki setup.md › Ready). */

let web = false;
vi.mock('../../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../../lib/web/bridge')>()), isWebMode: () => web }));

type Tree = Record<string, unknown>;
const PROJECT: Project = { id: 'shop', name: 'acme-shop', path: '/code/acme-shop', trusted: true, createdAt: 2 };
const CHECK = { id: 'test', name: 'Test', command: 'pnpm test', timeoutSec: 900 };

/** The project's boards and checks in main. */
let main: { board: 'queue' | 'no-queue' | null; checks: boolean; pending?: boolean };
let updates: SetupUpdateInput[];

async function invoke(command: string, input: unknown): Promise<unknown> {
  switch (command) {
    case 'setup.update':
      updates.push(input as SetupUpdateInput);
      return applySetupUpdate(useSetup.getState().state!, input as SetupUpdateInput);
    case 'checks.forProject':
      if (main.pending) return new Promise(() => undefined);
      return { checks: main.checks ? [CHECK] : [], trusted: true, accepted: true, hash: '0'.repeat(64), exists: main.checks, errors: [], setup: { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install' } };
    case 'artifacts.list':
      return main.board ? [{ id: 'art-shop', title: 'Shop board', kind: 'board', projectId: PROJECT.id }] : [];
    case 'artifacts.get': {
      const board = defaultBoard();
      return { meta: { id: 'art-shop' }, content: JSON.stringify(main.board === 'queue' ? board : { ...board, columns: board.columns.slice(0, 1), roles: {} }) };
    }
    default:
      return null;
  }
}

const cli = (p: Partial<CliInfo> = {}) => ({ info: { found: true, signedIn: 'yes', inTestedRange: true, features: {}, ...p } as CliInfo, detected: true });
const missing = cli({ found: false, signedIn: 'unknown' });
const voice = (p: Tree = {}) => ({ available: true, offer: false, stt: { installed: true }, tts: { installed: true }, bytes: 0, ready: false, ...p }) as unknown as VoiceSetupStatus;
const noModels = { stt: { installed: false }, tts: { installed: false } };

const seedSettings = (patch: { orchestrator?: Tree; agents?: Tree } = {}) =>
  useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, permissions: {}, ui: {}, orchestrator: patch.orchestrator ?? {}, agents: { notifications: {}, ...patch.agents } }) });
const seedSetup = (p: Partial<SetupState> = {}) => useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, ...p }) });
const ANSWERS = { subs: ['claude', 'codex'], multi: false, work: 'auto', land: 'pull_request', care: 'balance' } as const satisfies SetupState['answers'];

/** The design's three states. */
function allDone() {
  // The reviewer, four agents and waiting branches kept current are in use; Least usage is not.
  seedSettings({ orchestrator: { enabled: true }, agents: { maxRunning: 4, verification: { reviewer: true }, landing: { keepCurrent: true, mode: { shop: 'pull_request' } } } });
  seedSetup({ answers: { ...ANSWERS, subs: [...ANSWERS.subs] }, visited: ['how', 'agents', 'voice', 'suggested', 'vault', 'project'] });
  useCli.setState(cli());
  useCodex.setState(cli({ provider: 'codex' }));
  useVoiceSetup.setState({ status: voice() });
  useVault.setState({ status: { state: 'unlocked', runningSince: 1, unlockedSince: 2 } as VaultStatus });
  useProjects.setState({ list: [PROJECT], loaded: true });
  main = { board: 'queue', checks: true };
}
function partlyDone() {
  allDone();
  seedSettings({ orchestrator: { enabled: true } });
  useVault.setState({ status: { state: 'none', runningSince: 1 } });
  main = { board: null, checks: false };
}
function skipped() {
  seedSettings();
  seedSetup({ visited: ['how', 'agents', 'voice', 'vault', 'project'] });
  for (const store of [useCli, useCodex, useAgy]) store.setState(missing);
  useVoiceSetup.setState({ status: voice(noModels) });
  useVault.setState({ status: { state: 'none', runningSince: 1 } });
  useProjects.setState({ list: [], loaded: true });
  main = { board: null, checks: false };
}

beforeEach(() => {
  web = false;
  updates = [];
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'linux' });
  useAccounts.setState({ usage: [] });
  useOrchestrator.setState({ status: { state: 'idle', voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } } as OrchestratorStatus });
  useRouter.setState({ route: { screen: 'setup', params: { step: 'finish' } }, back: [], forward: [] });
  skipped();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function App() {
  return useRouter((s) => s.route.screen === 'setup') ? <SetupScreen /> : null;
}
async function show() {
  render(<App />);
  await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
}
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const under = () => screen.getByRole('heading', { level: 1 }).nextElementSibling!.textContent;
const row = (step: SetupStep) => document.querySelector<HTMLElement>(`[data-setup-line="${step}"]`)!;
/** The line of a step without its name: what a person reads there, then its button. */
const line = (step: SetupStep) => row(step).querySelector('div > span:last-child')!.textContent;
const lines = () => Object.fromEntries((['how', 'agents', 'voice', 'suggested', 'vault', 'project'] as const).map((s) => [s, line(s)]));
const setUpButtons = () => screen.queryAllByRole('button', { name: /^Set up: / }).map((b) => b.getAttribute('aria-label')!.slice(8));
const words = () => {
  const box = screen.queryByRole('heading', { level: 2 })?.closest('section');
  return box ? [within(box).getByRole('heading').textContent, ...within(box).getAllByRole('listitem').map((l) => l.textContent)] : null;
};
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const route = () => useRouter.getState().route;

describe("Ready: the design's three states", () => {
  it('all done: oIDE is ready, with a fact on each step and nothing to set up', async () => {
    allDone();
    await show();
    expect(heading()).toBe('oIDE is ready');
    expect(under()).toBe('The orchestrator is the circle at the top right, on every screen.');
    expect(words()).toEqual(['Hold Ctrl Space and say', '“Start an agent that fixes the failing tests in acme-shop”', '“Create a design for this brief”', '“What needs me right now?”']);
    expect(lines()).toEqual({
      how: 'Answered',
      agents: 'Claude Code and Codex',
      voice: 'On this computer. Hold Ctrl Space to talk.',
      suggested: '3 of 4 in use',
      vault: 'Created',
      project: 'acme-shop, 5 of 5 parts set up',
    });
    expect(setUpButtons()).toEqual([]);
    expect(screen.queryByRole('button', { name: /^Go on/ })).toBeNull();
  });

  it('partly done: You can start now, and what is missing says what it leaves them without', async () => {
    partlyDone();
    await show();
    expect(heading()).toBe('You can start now');
    expect(under()).toBe('What is left waits in the status bar and in Settings › Setup.');
    expect(line('suggested')).toBe('0 of 4 in use');
    expect(line('vault')).toBe('Agents have no stored credentials to ask for.');
    expect(line('project')).toBe('acme-shop, 2 of 5 parts set up');
    expect(setUpButtons()).toEqual(['Vault']);
    await press('Go on setting up acme-shop');
    expect(route()).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'project-setup', projectId: 'shop', from: 'setup' } });
    expect(updates).toEqual([{ visited: [], left: true }]);
  });

  it('everything skipped: Nothing is set up yet, and each line has Set up, which opens its step', async () => {
    await show();
    expect(heading()).toBe('Nothing is set up yet');
    expect(words()).toBeNull();
    expect(lines()).toEqual({
      how: 'Suggestions assume you want Autopilot.',
      agents: 'No agent can start without one.',
      voice: 'The orchestrator is off.',
      suggested: 'Not looked at yet.',
      vault: 'Agents have no stored credentials to ask for.',
      project: 'Agents need a project to work in.',
    });
    expect(setUpButtons()).toEqual(['How you work', 'Agents', 'Voice', 'Suggested settings', 'Vault', 'First project']);
    await press('Set up: Voice');
    expect(route()).toEqual({ screen: 'setup', params: { step: 'voice' } });
    expect(updates.some((u) => u.left)).toBe(false);
  });
});

describe('Ready: the heading and the line under it', () => {
  it('no CLI that can start: Add an agent to start, and nothing to say, as nobody would answer', async () => {
    partlyDone();
    useCli.setState(missing);
    useCodex.setState(cli({ provider: 'codex', signedIn: 'no' }));
    await show();
    expect(heading()).toBe('Add an agent to start');
    expect(line('agents')).toBe('No agent can start without one.');
    expect(words()).toBeNull();
  });

  it('everything done but the project: says how many of its five parts are left', async () => {
    allDone();
    main = { board: null, checks: false };
    await show();
    expect(heading()).toBe('oIDE is ready');
    expect(under()).toBe('acme-shop still has 2 of 5 parts to set up before Autopilot has all it needs.');
  });

  it('claims nothing while the CLIs or the project are still being read', async () => {
    allDone();
    main.pending = true;
    for (const store of [useCli, useCodex, useAgy]) store.setState({ info: null, detected: false });
    await show();
    expect(heading()).toBe('Looking for your agents…');
    expect(line('agents')).toBe('Checking…');
    expect(line('project')).toBe('acme-shop');
    expect(setUpButtons()).toEqual([]);
    act(() => useCli.setState(cli()));
    expect(heading()).toBe('oIDE is ready');
    expect(under()).toBe('The orchestrator is the circle at the top right, on every screen.');
  });

  it('names the status bar only where unfinished setup shows there', async () => {
    seedSetup({ tabShown: false });
    await show();
    expect(under()).toBe('What is left waits in Settings › Setup.');
  });
});

describe('Ready: talking or typing', () => {
  it('typing only: the words are to type', async () => {
    allDone();
    seedSetup({ voice: 'type' });
    await show();
    expect(words()![0]).toBe('Click the circle and type');
    expect(line('voice')).toBe('Typing only');
  });

  it('a cloud voice with its key, by name; without the key, the local voice it falls back to', async () => {
    allDone();
    seedSettings({ orchestrator: { enabled: true, voiceMode: 'gemini-live' } });
    useOrchestrator.setState((s) => ({ status: { ...s.status!, realtimeKeys: { 'openai-realtime': false, 'gemini-live': true } } }));
    await show();
    expect(words()![0]).toBe('Hold Ctrl Space and say');
    expect(line('voice')).toBe('Gemini Live, on your own API key. Hold Ctrl Space to talk.');
    act(() => useOrchestrator.setState((s) => ({ status: { ...s.status!, realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } } })));
    expect(line('voice')).toBe('On this computer. Hold Ctrl Space to talk.');
  });

  it('names the push to talk keys that are set', async () => {
    allDone();
    seedSettings({ orchestrator: { enabled: true, pushToTalk: 'Alt+Shift+T' } });
    await show();
    expect(words()![0]).toBe('Hold Alt Shift T and say');
    expect(line('voice')).toBe('On this computer. Hold Alt Shift T to talk.');
  });

  it('by touch it names the microphone button, or the circle to tap, and no keys', async () => {
    stubMedia({ phone: true, touch: true });
    allDone();
    await show();
    expect(words()![0]).toBe('Tap the microphone and say');
    expect(line('voice')).toBe('On this computer. Tap the microphone to talk.');
    expect(document.body.textContent).not.toContain('Ctrl');
    act(() => seedSetup({ voice: 'type' }));
    expect(words()![0]).toBe('Tap the circle and type');
    // A phone has no status bar.
    expect(under()).toBe('What is left waits in Settings › Setup.');
  });

  it('on, with its models still coming: type meanwhile', async () => {
    allDone();
    useVoiceSetup.setState({ status: voice({ ...noModels, download: { received: 42, total: 100, part: 'stt' } }) });
    await show();
    expect(words()![0]).toBe('Click the circle and type');
    expect(line('voice')).toBe('Voice is downloading (42%). Typing to the orchestrator works.');
  });

  it('web mode: voice runs on the server, and plain HTTP leaves typing', async () => {
    web = true;
    allDone();
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: undefined }));
    await show();
    expect(words()![0]).toBe('Click the circle and type');
    expect(line('voice')).toBe('On the server. The microphone needs HTTPS; typing works.');
  });

  it('without a project no example names one', async () => {
    allDone();
    useProjects.setState({ list: [], loaded: true });
    await show();
    expect(words()!.slice(1)).toEqual(['“What can you do for me?”', '“Create a design for this brief”']);
  });
});

describe('Ready: its buttons', () => {
  it('Open the board opens the board of the project added last, and leaves setup', async () => {
    allDone();
    useProjects.setState({ list: [PROJECT, { ...PROJECT, id: 'old', name: 'older', createdAt: 1 }] });
    await show();
    expect(line('project')).toContain('acme-shop');
    await press('Open the board');
    expect(route()).toEqual({ screen: 'artifacts', params: { artifactId: 'art-shop', open: true } });
    await waitFor(() => expect(updates).toEqual([{ visited: [], left: true }]));
  });

  it.each([null, 'no-queue'] as const)('no board Autopilot can work from (%s): only Go to Agents, which leaves setup', async (board) => {
    allDone();
    main.board = board;
    await show();
    expect(screen.queryByRole('button', { name: 'Open the board' })).toBeNull();
    await press('Go to Agents');
    expect(route().screen).toBe('wall');
    expect(updates).toEqual([{ visited: [], left: true }]);
  });

  it('Go to Agents stays beside Open the board', async () => {
    allDone();
    await show();
    await press('Go to Agents');
    expect(route().screen).toBe('wall');
  });
});
