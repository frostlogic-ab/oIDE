// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, SetupState, applySetupUpdate, type CliInfo, type OideBridge, type OrchestratorStatus, type SetupUpdateInput, type VoiceSetupStatus } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { stubMedia } from '../../../lib/mediaTestHelper';
import { projects } from '../../../lib/mock/fixtures';
import { connectVoiceSetup, useVoiceSetup } from '../../../lib/voice/voiceSetup';
import { useAgy } from '../../../stores/agy';
import { useCli } from '../../../stores/cli';
import { useCodex } from '../../../stores/codex';
import { useOrchestrator } from '../../../stores/orchestrator';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useSetup } from '../../../stores/setup';
import { useUi } from '../../../stores/ui';
import { useVault } from '../../../stores/vault';
import SetupScreen from '../index';
import { useVoiceSwitch } from './voiceSwitch';

/** Setup's Voice step inside the setup screen, against a small main: settings, the orchestrator, its keys and the one download. */

let web = false;
vi.mock('../../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../../lib/web/bridge')>()), isWebMode: () => web }));

const KEY = 'sk-test-1234567890';
const MB = 1_000_000;
const STT = { model: 'whisper-base' as const, label: 'Whisper base', bytes: 161 * MB };
const TTS = { model: 'kokoro-v1' as const, label: 'Kokoro voice', bytes: 155 * MB };

/** What main has now. */
let main: { orchestrator: OrchestratorStatus['state']; error?: string; keys: OrchestratorStatus['realtimeKeys']; stt: boolean; tts: boolean; download?: VoiceSetupStatus['download'] | undefined; voiceError?: string | undefined; ready: boolean; dismissed: boolean };
/** Commands main refuses, with its message. */
let refuse: Record<string, string>;
let emit: (e: { kind: 'status'; status: VoiceSetupStatus }) => void;
let stop: () => void;

const orchestrator = (): OrchestratorStatus => ({ state: main.orchestrator, voiceMode: 'local', presentation: 'drive', realtimeKeys: { ...main.keys }, ...(main.error ? { error: main.error } : {}) });
const voice = (): VoiceSetupStatus => {
  const bytes = (main.stt ? 0 : STT.bytes) + (main.tts ? 0 : TTS.bytes);
  return {
    available: true,
    offer: bytes > 0 && !main.download && !main.dismissed,
    stt: { ...STT, installed: main.stt },
    tts: { ...TTS, installed: main.tts },
    bytes,
    ...(main.download ? { download: main.download } : {}),
    ...(main.voiceError ? { error: main.voiceError } : {}),
    ready: main.ready,
  } as VoiceSetupStatus;
};

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (refuse[command]) throw new Error(refuse[command]);
  switch (command) {
    case 'settings.update': {
      const { orchestrator: patch } = (input as { patch: { orchestrator: Record<string, unknown> } }).patch;
      const now = useSettings.getState().settings!;
      return Settings.parse({ ...now, orchestrator: { ...now.orchestrator, ...patch } });
    }
    case 'setup.update':
      return applySetupUpdate(useSetup.getState().state!, input as SetupUpdateInput);
    case 'orchestrator.start':
      main.orchestrator = 'idle';
      return orchestrator();
    case 'orchestrator.stop':
      main.orchestrator = 'off';
      return orchestrator();
    case 'orchestrator.status':
      return orchestrator();
    case 'orchestrator.setRealtimeKey': {
      const { provider, key } = input as { provider: keyof typeof main.keys; key: string | null };
      main.keys = { ...main.keys, [provider]: key !== null };
      return orchestrator();
    }
    case 'voiceSetup.start':
      main = { ...main, ready: false, voiceError: undefined, download: { received: 0, total: voice().bytes, part: 'stt' } };
      return voice();
    case 'voiceSetup.cancel':
      main.download = undefined;
      return voice();
    case 'voiceSetup.dismiss':
      main.dismissed = true;
      return voice();
    case 'orchestrator.thread':
      return { events: [] };
    case 'voiceSetup.status':
      return voice();
    default:
      return null;
  }
});

/** Main's download goes on, and it tells the window. */
const push = (change: Partial<typeof main>) =>
  act(async () => {
    main = { ...main, ...change };
    emit({ kind: 'status', status: voice() });
  });

/** The commands that change something, in order. */
const changes = () => invoke.mock.calls.filter(([c]) => !/\.status$|\.thread$|^telemetry\./.test(c)).map(([c, input]) => (input === undefined ? [c] : [c, input]));
const names = () => changes().map(([c]) => c);
const saved = (patch: Record<string, unknown>) => ['settings.update', { patch: { orchestrator: patch } }];
const settings = () => useSettings.getState().settings!.orchestrator;

const found = (more: Partial<CliInfo> = {}) => ({ info: { found: true, signedIn: 'unknown', inTestedRange: true, features: {}, ...more } as CliInfo, detected: true });
const missing = { info: { found: false, signedIn: 'unknown', inTestedRange: false, features: {} } as unknown as CliInfo, detected: true };

function seed(prefs: Record<string, unknown> = {}) {
  useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator: prefs }) });
}

beforeEach(() => {
  web = false;
  main = { orchestrator: 'off', keys: { 'openai-realtime': false, 'gemini-live': false }, stt: false, tts: false, ready: false, dismissed: false };
  refuse = {};
  invoke.mockClear();
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: ((event: string, cb: typeof emit) => (event === 'voiceSetup.event' && (emit = cb), () => undefined)) as unknown as OideBridge['on'], platform: 'linux' });
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: {} }));
  seed();
  useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true }) });
  useCli.setState(found());
  useCodex.setState(missing);
  useAgy.setState(missing);
  useProjects.setState({ list: projects.slice(0, 1), loaded: true });
  useVault.setState({ status: { state: 'none' } as never });
  useOrchestrator.setState({ status: orchestrator() });
  useVoiceSwitch.setState({ busy: false, failed: null, turnedOn: false, choosing: null });
  useVoiceSetup.setState({ status: null });
  useUi.setState({ toasts: [] });
  stop = connectVoiceSetup();
});
afterEach(() => {
  stop();
  cleanup();
  vi.unstubAllGlobals();
});

async function show() {
  useRouter.setState({ route: { screen: 'setup', params: { step: 'voice' } }, back: [], forward: [] });
  render(<SetupScreen />);
  await act(async () => undefined);
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
const press = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const pick = (name: string) => act(async () => void fireEvent.click(radio(name)));
const part = (name: string) => screen.getByRole('group', { name }).textContent;
const step = () => within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('button', { name: /^Voice/ }).textContent;
const saveKey = async (provider: string) => {
  await pick(provider);
  fireEvent.change(screen.getByLabelText(`${provider} API key`), { target: { value: KEY } });
  await press('Save key and switch on');
};

describe('on this computer', () => {
  it('shows what the button switches on, with the sizes main reports', async () => {
    await show();
    expect(radio('On this computer').checked).toBe(true);
    expect(button('Set up voice (316 MB)').disabled).toBe(false);
    expect(part('Orchestrator')).toBe('OrchestratorRuns on Claude Code, with Sonnet.Off');
    expect(part('Speech recognition')).toBe('Speech recognitionWhisper base, 161 MB. Set to English; 97 other languages in Settings.Not downloaded');
    expect(part('Its voice')).toContain('Heart, 155 MB. One of 10 voices');
    expect(button('Play a sample of Heart').disabled).toBe(false);
    // oIDE cannot read the permission: it claims nothing about it.
    expect(part('Microphone')).toBe('MicrophoneSystem default. Your system asks the first time you talk.');
    expect(changes()).toEqual([]);
  });

  it('asks only for the model that is missing', async () => {
    main.stt = true;
    await show();
    expect(button('Set up voice (155 MB)')).toBeTruthy();
    expect(part('Speech recognition')).toContain('Downloaded');
  });

  it('one click saves the switch, starts the orchestrator and starts the download', async () => {
    await show();
    await press(/^Set up voice/);
    expect(changes()).toEqual([saved({ enabled: true }), ['orchestrator.start'], ['voiceSetup.start']]);
    expect(part('Orchestrator')).toContain('On');
    expect(part('Speech recognition')).toContain('Downloading');
    expect(button('Continue')).toBeTruthy();
  });

  it('works on a profile without a project', async () => {
    useProjects.setState({ list: [], loaded: true });
    await show();
    await press(/^Set up voice/);
    expect(names()).toEqual(['settings.update', 'orchestrator.start', 'voiceSetup.start']);
    expect(useOrchestrator.getState().status?.state).toBe('idle');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the progress on the page and in the step list', async () => {
    await show();
    await press(/^Set up voice/);
    await push({ download: { received: 120 * MB, total: 316 * MB, part: 'stt' } });
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('37');
    expect(screen.getByText(/speech recognition · 120 MB of 316 MB \(37%\)\. You can go on/)).toBeTruthy();
    expect(step()).toContain('37%');
    await push({ stt: true, download: { received: 200 * MB, total: 316 * MB, part: 'tts' } });
    expect(part('Speech recognition')).toContain('Downloaded');
    expect(part('Its voice')).toContain('Downloading');
  });

  it('Cancel stops the download and turns off the orchestrator this button turned on', async () => {
    await show();
    await press(/^Set up voice/);
    invoke.mockClear();
    await press('Cancel');
    expect(changes()).toEqual([['voiceSetup.cancel'], saved({ enabled: false }), ['orchestrator.stop']]);
    expect(button(/^Set up voice/)).toBeTruthy();
    expect(part('Orchestrator')).toContain('Off');
  });

  it('Cancel leaves an orchestrator on that was on before', async () => {
    seed({ enabled: true });
    main.orchestrator = 'idle';
    await show();
    await press(/^Set up voice/);
    expect(changes()).toEqual([['voiceSetup.start']]);
    await press('Cancel');
    expect(names()).toEqual(['voiceSetup.start', 'voiceSetup.cancel']);
    expect(settings().enabled).toBe(true);
  });

  it('Cancel leaves it on when it was turned off and on again elsewhere meanwhile', async () => {
    await show();
    await press(/^Set up voice/);
    await act(async () => seed({ enabled: false }));
    await act(async () => seed({ enabled: true }));
    await press('Cancel');
    expect(names()).not.toContain('orchestrator.stop');
  });

  it('a failed download shows its reason, and Try again starts it again', async () => {
    await show();
    await press(/^Set up voice/);
    await push({ download: undefined, voiceError: 'Voice could not be set up: the speech model did not download (no connection).' });
    expect(screen.getByRole('alert').textContent).toContain('(no connection)');
    invoke.mockClear();
    await press('Try again');
    expect(changes()).toEqual([['voiceSetup.start']]);
    expect(screen.queryByRole('alert')).toBeNull();
    // Still the orchestrator this button turned on.
    await press('Cancel');
    expect(settings().enabled).toBe(false);
  });

  it('a failed start shows its reason on the page and downloads nothing; Try again does both', async () => {
    refuse = { 'orchestrator.start': '[internal] The CLI did not answer.' };
    await show();
    await press(/^Set up voice/);
    expect(screen.getByRole('alert').textContent).toBe('The orchestrator did not start: The CLI did not answer.');
    expect(names()).not.toContain('voiceSetup.start');
    refuse = {};
    invoke.mockClear();
    await press('Try again');
    expect(names()).toEqual(['settings.update', 'orchestrator.start', 'voiceSetup.start']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed start is over once it was started elsewhere, also when it stops later', async () => {
    main = { ...main, stt: true, tts: true };
    refuse = { 'orchestrator.start': '[internal] The CLI did not answer.' };
    await show();
    await press(/^Set up voice/);
    expect(screen.getByRole('alert').textContent).toContain('did not start');
    // They held the push to talk keys, or typed in its panel.
    main.orchestrator = 'idle';
    await act(async () => useOrchestrator.setState({ status: orchestrator() }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('Hold to talk to the orchestrator')).toBeTruthy();
    await act(async () => useOrchestrator.setState({ status: { ...orchestrator(), state: 'error', error: 'exited with code 1' } }));
    expect(screen.getByRole('alert').textContent).toBe('It stopped: exited with code 1');
    expect(button('Hold to talk to the orchestrator')).toBeTruthy();
  });

  it('a CLI that stops after the start says why', async () => {
    await show();
    await press(/^Set up voice/);
    await act(async () => useOrchestrator.setState({ status: { ...orchestrator(), state: 'error', error: 'Claude Code CLI exited with code 1' } }));
    expect(screen.getByRole('alert').textContent).toBe('It stopped: Claude Code CLI exited with code 1');
    expect(part('Orchestrator')).toContain('Not running');
  });

  it('a switch that was not saved starts and downloads nothing', async () => {
    refuse = { 'settings.update': '[internal] Disk full.' };
    await show();
    await press(/^Set up voice/);
    expect(names()).toEqual(['settings.update']);
    expect(useUi.getState().toasts.map((t) => t.message)).toEqual(['Could not save: Disk full.']);
  });

  it('runs on another CLI when the one in Settings cannot start here', async () => {
    useCli.setState(missing);
    useCodex.setState(found());
    await show();
    expect(part('Orchestrator')).toContain('Runs on Codex, with its default model.');
    await press(/^Set up voice/);
    expect(settings()).toMatchObject({ enabled: true, provider: 'codex' });
    expect(changes()[0]).toEqual(saved({ provider: 'codex', model: settings().model, enabled: true }));
  });

  it('goes on after the person leaves the step, and the step is done once it is ready', async () => {
    await show();
    await press(/^Set up voice/);
    await press('Continue');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Suggested for you');
    expect(names()).not.toContain('voiceSetup.cancel');
    await push({ download: { received: 158 * MB, total: 316 * MB, part: 'stt' } });
    expect(step()).toContain('50%');

    // Back on the step, Cancel still knows that this button turned it on.
    expect(useVoiceSwitch.getState().turnedOn).toBe(true);
    await push({ download: undefined, stt: true, tts: true, ready: true });
    expect(step()).toBe('Voice, done');
    expect(useVoiceSwitch.getState().turnedOn).toBe(false);
    await act(async () => void fireEvent.click(within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('button', { name: /^Voice/ })));
    expect(screen.getByText('Voice is ready')).toBeTruthy();
    expect(screen.getByText('Hold Ctrl Space and talk')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Set up voice/ })).toBeNull();
  });
});

describe('a cloud voice', () => {
  it.each([
    ['OpenAI Realtime', 'openai-realtime'],
    ['Gemini Live', 'gemini-live'],
  ] as const)('%s: nothing is switched on before the key is stored', async (label, provider) => {
    await show();
    await pick(label);
    expect(screen.getByRole('note').textContent).toContain('billed to your key');
    expect(button('Save key and switch on').disabled).toBe(true);
    expect(changes()).toEqual([]);

    refuse = { 'orchestrator.setRealtimeKey': '[unavailable] Secure storage is not available.' };
    await saveKey(label);
    expect(names()).toEqual(['orchestrator.setRealtimeKey']);
    expect(settings()).toMatchObject({ enabled: false, voiceMode: 'local' });

    refuse = {};
    invoke.mockClear();
    await saveKey(label);
    await screen.findByText('Voice is ready');
    expect(changes()).toEqual([['orchestrator.setRealtimeKey', { provider, key: KEY }], saved({ voiceMode: provider, enabled: true }), ['orchestrator.start']]);
    expect(step()).toContain('Voice');
    expect(button('Continue')).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('with a stored key, one button switches it on', async () => {
    main.keys['gemini-live'] = true;
    await show();
    await pick('Gemini Live');
    expect(settings()).toMatchObject({ enabled: false, voiceMode: 'gemini-live' });
    await press('Switch on');
    expect(settings().enabled).toBe(true);
    expect(names()).not.toContain('voiceSetup.start');
  });

  it('a failed start shows its reason beside the stored key', async () => {
    refuse = { 'orchestrator.start': '[internal] The CLI did not answer.' };
    await show();
    await saveKey('OpenAI Realtime');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The orchestrator did not start: The CLI did not answer.'));
    refuse = {};
    await press('Try again');
    expect(screen.getByText('Voice is ready')).toBeTruthy();
  });
});

describe('I’d rather type', () => {
  it('turns the orchestrator on without voice, keeps the choice and takes back the offer', async () => {
    await show();
    await pick('I’d rather type');
    expect(changes()).toEqual([['setup.update', { voice: 'type' }], ['voiceSetup.dismiss', { what: 'offer' }], saved({ enabled: true }), ['orchestrator.start']]);
    expect(radio('I’d rather type').checked).toBe(true);
    expect(useVoiceSetup.getState().status?.offer).toBe(false);
    expect(part('Orchestrator')).toContain('On');
    expect(screen.queryByRole('button', { name: /^Set up voice/ })).toBeNull();
    expect(button('Continue')).toBeTruthy();
  });

  it('stops a download under way, and leaves the orchestrator on', async () => {
    await show();
    await press(/^Set up voice/);
    await pick('I’d rather type');
    expect(names()).toContain('voiceSetup.cancel');
    expect(names()).not.toContain('orchestrator.stop');
    expect(settings().enabled).toBe(true);
  });

  it('picking a voice again goes back to talking', async () => {
    useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true, voice: 'type' }) });
    await show();
    expect(radio('I’d rather type').checked).toBe(true);
    await pick('On this computer');
    expect(changes()).toEqual([['setup.update', { voice: null }]]);
    expect(radio('On this computer').checked).toBe(true);
  });
});

describe('without an agent CLI', () => {
  it('says so, leads to Agents, and every way to switch it on is off with that reason', async () => {
    useCli.setState(missing);
    await show();
    expect(screen.getByRole('note').textContent).toContain('none was found');
    expect(button(/^Set up voice/).disabled).toBe(true);
    expect(button(/^Set up voice/).title).toBe('Add an agent CLI first');
    expect(radio('I’d rather type').disabled).toBe(true);
    await pick('OpenAI Realtime');
    fireEvent.change(screen.getByLabelText('OpenAI Realtime API key'), { target: { value: KEY } });
    expect(button('Save key and switch on').disabled).toBe(true);
    expect(button('Save key and switch on').title).toBe('Add an agent CLI first');
    fireEvent.submit(screen.getByLabelText('OpenAI Realtime API key').closest('form')!);
    expect(changes()).toEqual([]);
    await press('Add an agent');
    expect(useRouter.getState().route).toEqual({ screen: 'setup', params: { step: 'agents' } });
  });

  it('one that is only signed out is not called missing', async () => {
    useCli.setState(found({ signedIn: 'no' }));
    await show();
    expect(screen.getByRole('note').textContent).toContain('none is signed in');
  });
});

describe('in web mode', () => {
  beforeEach(() => {
    web = true;
  });

  it('says that voice runs on the server and the browser asks for the microphone', async () => {
    await show();
    expect(radio('On the server').checked).toBe(true);
    expect(screen.queryByRole('radio', { name: 'On this computer' })).toBeNull();
    expect(screen.getByText(/Audio goes only between your oIDE server and your browser\. 316 MB/)).toBeTruthy();
    expect(part('Microphone')).toContain('Your browser asks the first time you talk.');
    expect(screen.queryByRole('note')).toBeNull();
    await pick('OpenAI Realtime');
    expect(screen.getByText(/in an encrypted file in the server's profile/)).toBeTruthy();
  });

  it('on plain HTTP says that the microphone needs HTTPS', async () => {
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: undefined }));
    await show();
    expect(screen.getByRole('note').textContent).toContain('only over HTTPS');
    // Set up all the same: nothing to try here.
    seed({ enabled: true });
    main = { ...main, orchestrator: 'idle', stt: true, tts: true };
    await act(async () => useOrchestrator.setState({ status: orchestrator() }));
    await push({});
    expect(screen.getByText('Voice is ready.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /to the orchestrator$/ })).toBeNull();
  });
});

it('on a touch device it says to tap the circle', async () => {
  stubMedia({ phone: false, touch: true });
  seed({ enabled: true });
  main = { ...main, orchestrator: 'idle', stt: true, tts: true };
  await show();
  expect(screen.getByText('Tap the circle and talk')).toBeTruthy();
});
