// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { KOKORO_MODEL, STT_MODELS, Settings, formatModelSize, type OideBridge, type OrchestratorStatus, type UiSettingsSection, type VoiceSetupStatus } from '@oide/protocol';
import { PHONE_QUERY, TOUCH_QUERY } from '@oide/ui';
import { useShortcutStatus } from '../../lib/voice/shortcutStatus';
import { useVoiceOut } from '../../lib/voice/voiceOut';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { installFallbackBridge } from '../../lib/bridge';
import { useOrchestrator } from '../../stores/orchestrator';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import SettingsScreen, { SECTIONS } from './index';
import { OrchestratorSection, parseCountdown } from './OrchestratorSection';

/** Settings › Orchestrator (ADR 0059): every control saves its own `orchestrator.*` key. */

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object') return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === null) delete out[k];
    else out[k] = deepMerge(out[k], v);
  }
  return out;
}

/** The settings store's own update (a test below swaps it for a spy). */
const realUpdate = useSettings.getState().update;
let current: Settings;
let keys: OrchestratorStatus['realtimeKeys'];
/** Which models are on this computer (voice setup): speech models by id, and the Kokoro voice. */
let have: { stt: Set<string>; tts: boolean };
/** What main reports. */
let voiceAvailable = true;
/** The window is a browser tab of the web server. */
let web = false;
vi.mock('../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../lib/web/bridge')>()), isWebMode: () => web }));
function setupStatus(): VoiceSetupStatus {
  const id = current.orchestrator.sttModel;
  const sttIn = have.stt.has(id);
  const local = current.orchestrator.voiceMode === 'local';
  return {
    available: voiceAvailable,
    offer: voiceAvailable && local && (!sttIn || !have.tts),
    stt: { model: id, label: STT_MODELS[id].label, bytes: STT_MODELS[id].bytes, installed: sttIn },
    tts: { model: 'kokoro-v1', label: KOKORO_MODEL.label, bytes: KOKORO_MODEL.bytes, installed: have.tts },
    bytes: (sttIn ? 0 : STT_MODELS[id].bytes) + (have.tts ? 0 : KOKORO_MODEL.bytes),
    ready: false,
  };
}
const status = (state: OrchestratorStatus['state']): OrchestratorStatus => ({ state, voiceMode: current.orchestrator.voiceMode, presentation: current.orchestrator.presentation, realtimeKeys: { ...keys } });

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'settings.update':
      current = Settings.parse(deepMerge(current, (input as { patch: unknown }).patch));
      return current;
    case 'settings.builtIns':
      return { presets: [], techniques: [] };
    case 'settings.loadErrors':
      return [];
    case 'orchestrator.status':
      return status(current.orchestrator.enabled ? 'idle' : 'off');
    case 'orchestrator.start':
      return status('idle');
    case 'orchestrator.stop':
      return status('off');
    case 'voiceSetup.status':
      return setupStatus();
    case 'voice.downloadModel':
    case 'voiceOut.downloadModel':
      return {};
    case 'voice.removeModel':
      have.stt.delete(current.orchestrator.sttModel);
      return {};
    case 'voiceOut.removeModel':
      have.tts = false;
      return {};
    case 'orchestrator.setRealtimeKey': {
      const { provider, key } = input as { provider: keyof typeof keys; key: string | null };
      keys = { ...keys, [provider]: key !== null };
      return status('off');
    }
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, i]) => i);
const patches = () => calls('settings.update').map((i) => (i as { patch: { orchestrator: Record<string, unknown> } }).patch.orchestrator);

function seed(orchestrator: Record<string, unknown> = {}) {
  current = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator });
  useSettings.setState({ settings: current });
}

async function open() {
  act(() => useRouter.setState({ route: { screen: 'settings', params: { section: 'orchestrator' } }, back: [], forward: [] }));
  const r = render(<SettingsScreen />);
  await waitFor(() => expect(useOrchestrator.getState().status).not.toBeNull());
  return r;
}

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  keys = { 'openai-realtime': false, 'gemini-live': false };
  have = { stt: new Set(), tts: false };
  voiceAvailable = true;
  web = false;
  useVoiceOut.setState({ available: null });
  useVoiceSetup.setState({ status: null });
  useShortcutStatus.setState({ status: null });
  useOrchestrator.setState({ status: null });
  seed();
});
afterEach(() => cleanup());

describe('Settings › Orchestrator', () => {
  it('has its own section under Work that the settings route and ui_open accept', () => {
    const s = SECTIONS.find((x) => x.id === 'orchestrator');
    expect(s).toMatchObject({ label: 'Orchestrator', group: 'work' });
    expect(s!.keywords).toContain('tell me when agents finish');
    const section: UiSettingsSection = 'orchestrator';
    expect(section).toBe(s!.id);
  });

  it('the hints say when another CLI, model or effort applies', async () => {
    await open();
    const hint = (name: string) => document.getElementById(screen.getByRole('combobox', { name }).getAttribute('aria-describedby')!)!.textContent;
    expect(hint('CLI')).toMatch(/Another CLI starts a new session once the running turn ends; your messages stay on screen/);
    expect(hint('Model')).toMatch(/A new model applies from your next request/);
    expect(hint('Effort')).toMatch(/A new effort applies from your next request/);
    expect(screen.queryByText(/next time it starts/)).toBeNull();
    // oIDE passes the effort to Claude Code only.
    fireEvent.change(screen.getByRole('combobox', { name: 'CLI' }), { target: { value: 'codex' } });
    await waitFor(() => expect(hint('Effort')).toBe('Only Claude Code takes this. Codex uses its own effort.'));
  });

  it('the hint of the switch never claims that the button in the top bar is hidden', async () => {
    await open();
    const toggle = screen.getByRole('switch', { name: 'Orchestrator' });
    const hint = () => document.getElementById(toggle.getAttribute('aria-describedby')!)!.textContent;
    expect(hint()).toBe('Off. Turn it on here, or type to it: its button is in the top bar.');
    expect(hint()).not.toMatch(/show/);
    // A typed message turned it on in main: the switch follows.
    act(() => seed({ enabled: true }));
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(hint()).toMatch(/^On: it is ready in the top bar\./);
  });

  it('each control saves its own key', async () => {
    await open();
    expect(screen.getByText('The orchestrator does not count toward Max running, but the agents it starts do.')).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'CLI' }), { target: { value: 'codex' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ provider: 'codex', model: 'default' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'CLI' }), { target: { value: 'claude' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ provider: 'claude', model: 'sonnet' }));
    expect(screen.getByText(/A faster model answers sooner/)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'haiku' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ model: 'haiku' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Effort' }), { target: { value: 'low' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ effort: 'low' }));

    expect(screen.getByText(/You can also say “in the background” or “show me” in a request/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Background' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ presentation: 'background' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Fast' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ driveSpeed: 'fast' }));

    for (const [name, key, value] of [
      ['Wake word', 'wakeWord', true],
      ['Start working before I finish talking', 'startOnPartial', true],
      ['Speak replies', 'speakReplies', false],
      ['Tell me when agents finish or need me', 'announceEvents', false],
    ] as const) {
      fireEvent.click(screen.getByRole('switch', { name }));
      await waitFor(() => expect(patches().at(-1)).toEqual({ [key]: value }));
    }
    fireEvent.click(screen.getByRole('switch', { name: 'Speak replies' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ speakReplies: true }));

    const stt = screen.getByRole('combobox', { name: 'Speech model' });
    expect([...(stt as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Whisper tiny: fastest (104 MB)', 'Whisper base: balanced (161 MB)', 'Whisper small: most accurate (375 MB)']);
    fireEvent.change(stt, { target: { value: 'whisper-small' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ sttModel: 'whisper-small' }));

    // The video export voice picker, with its samples.
    fireEvent.click(screen.getByRole('radio', { name: /Michael/ }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ voice: { id: 'am_michael', speed: 1 } }));

    // The countdown, in range.
    const countdown = screen.getByRole('spinbutton', { name: 'Countdown' });
    fireEvent.change(countdown, { target: { value: '8' } });
    fireEvent.blur(countdown);
    await waitFor(() => expect(patches().at(-1)).toEqual({ confirmSeconds: 8 }));
  });

  it('spoken language: with local voice only, English first and chosen, no Russian and no automatic choice', async () => {
    await open();
    const select = screen.getByRole('combobox', { name: 'Spoken language' }) as HTMLSelectElement;
    expect(select.value).toBe('en');
    const options = [...select.options].map((o) => ({ value: o.value, name: o.textContent }));
    expect(options).toHaveLength(98);
    expect(options[0]).toEqual({ value: 'en', name: 'English' });
    expect(options).toContainEqual({ value: 'jw', name: 'Javanese' });
    expect(options.filter((o) => ['ru', 'auto', ''].includes(o.value) || /russian|auto|detect/i.test(o.name ?? ''))).toEqual([]);
    expect(screen.getByText(/English works best; quality differs between languages\. Spoken replies, “Hey oIDE” and “cancel” stay in English\./)).toBeTruthy();
    fireEvent.change(select, { target: { value: 'sv' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ sttLanguage: 'sv' }));
    expect(SECTIONS.find((x) => x.id === 'orchestrator')!.keywords).toContain('spoken language');

    // A cloud voice mode hears the person itself.
    cleanup();
    keys = { 'openai-realtime': true, 'gemini-live': false };
    seed({ voiceMode: 'openai-realtime' });
    await open();
    expect(screen.queryByRole('combobox', { name: 'Spoken language' })).toBeNull();
  });

  it('"When I tap to talk, send": at a pause by default, or with the next press', async () => {
    await open();
    const pick = (name: string) => screen.getByRole('radio', { name });
    expect(pick('When I pause').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(pick('When I press again'));
    await waitFor(() => expect(patches().at(-1)).toEqual({ tapSend: 'press' }));
    expect(screen.getByText(/press the shortcut again to send, or Esc to cancel\. It stops by itself after 2 minutes without speech, or 15 minutes in all\./)).toBeTruthy();
    fireEvent.click(pick('When I pause'));
    await waitFor(() => expect(patches().at(-1)).toEqual({ tapSend: 'pause' }));
    expect(SECTIONS.find((x) => x.id === 'orchestrator')!.keywords).toContain('press again');
  });

  it('with a cloud voice, "When I press again" shows the speech model it needs, and its download', async () => {
    keys = { 'openai-realtime': true, 'gemini-live': false };
    seed({ voiceMode: 'openai-realtime' });
    await open();
    expect(screen.queryByRole('combobox', { name: 'Speech model' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'When I press again' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Speech model' })).toBeTruthy());
    expect(screen.getByRole('combobox', { name: 'Spoken language' })).toBeTruthy();
    expect(screen.getByText(/turned into text on this computer, with the speech model below/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: /^Download the Whisper base/ })).toBeTruthy();
  });

  it('pause before sending: five choices, with local voice only, and says when early sending can beat it', async () => {
    await open();
    const row = () => screen.queryByRole('combobox', { name: 'Pause before sending' }) as HTMLSelectElement | null;
    const about = () => document.getElementById(row()!.getAttribute('aria-describedby')!)!.textContent;
    const plain = 'After you tap to talk, how long you can be quiet before it sends. Press again to send at once.';
    expect(row()!.value).toBe('900');
    expect([...row()!.options].map((o) => o.textContent)).toEqual(['0.9 seconds', '2 seconds', '3 seconds', '5 seconds', '10 seconds']);
    expect(about()).toBe(plain);
    fireEvent.change(row()!, { target: { value: '5000' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ tapPauseMs: 5000 }));
    await waitFor(() => expect(row()!.value).toBe('5000'));

    fireEvent.click(screen.getByRole('switch', { name: 'Start working before I finish talking' }));
    await waitFor(() => expect(about()).toBe(`${plain} “Start working before I finish talking” is on, so a complete sentence can be sent sooner.`));
    expect(SECTIONS.find((x) => x.id === 'orchestrator')!.keywords).toContain('pause before sending');

    // A value that is not one of the five (set by the orchestrator, say) is shown, not hidden behind another one.
    cleanup();
    seed({ tapPauseMs: 1500 });
    await open();
    expect(row()!.selectedOptions[0]!.textContent).toBe('1.5 seconds');

    // With "When I press again" no pause sends.
    cleanup();
    seed({ tapSend: 'press' });
    await open();
    expect(row()).toBeNull();

    // A cloud voice's provider decides when a turn ends.
    for (const voiceMode of ['openai-realtime', 'gemini-live']) {
      cleanup();
      keys = { 'openai-realtime': true, 'gemini-live': true };
      seed({ voiceMode });
      await open();
      expect(row(), voiceMode).toBeNull();
    }
  });

  it('push to talk uses the Keyboard shortcuts recorder and saves the combo', async () => {
    await open();
    expect(screen.getByText('Ctrl Space')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change shortcut for Push to talk' }));
    const rec = screen.getByTestId('record-push-to-talk');
    fireEvent.keyDown(rec, { key: 'k', ctrlKey: true, shiftKey: true });
    expect(rec.textContent).toBe('Ctrl Shift K');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ pushToTalk: 'Mod+Shift+K' }));
    // Esc cancels without saving.
    fireEvent.click(screen.getByRole('button', { name: 'Change shortcut for Push to talk' }));
    fireEvent.keyDown(screen.getByTestId('record-push-to-talk'), { key: 'Escape' });
    expect(screen.queryByTestId('record-push-to-talk')).toBeNull();
    expect(patches()).toHaveLength(1);
  });

  it('push to talk by touch names the microphone button, and its recorder is left by a tap', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === TOUCH_QUERY || query === PHONE_QUERY, addEventListener: () => undefined, removeEventListener: () => undefined }));
    try {
      await open();
      expect(screen.getByText(/Without a keyboard, tap the microphone button at the top right: once to talk, again to send\./)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Change shortcut for Push to talk' }));
      expect(screen.getByTestId('record-push-to-talk').textContent).toBe('Needs a hardware keyboard');
      fireEvent.click(screen.getByText('Push to talk'));
      expect(screen.queryByTestId('record-push-to-talk')).toBeNull();
      expect(screen.getByText('Ctrl Space')).toBeTruthy();
      expect(patches()).toEqual([]);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it('push to talk with a mouse says nothing of the microphone button', async () => {
    await open();
    expect(screen.queryByText(/microphone button/)).toBeNull();
  });

  it('push to talk says when the shortcut is taken or cannot be used from other apps, until that is fixed', async () => {
    seed({ enabled: true });
    await open();
    const set = (combo: string, state: 'working' | 'taken' | 'unusable') => act(() => useShortcutStatus.setState({ status: { combo, state } }));
    const line = () => screen.queryByText(/so push to talk works only inside oIDE/)?.textContent;
    const others = () => screen.queryByText(/From another app, each press starts or stops listening\./);
    expect(line()).toBeUndefined();
    expect(others()).not.toBeNull();

    set('Ctrl+Space', 'taken');
    expect(line()).toMatch(/^Ctrl Space is used by another app, so push to talk works only inside oIDE\. Choose another shortcut/);
    expect(others()).toBeNull();
    set('Ctrl+Space', 'working');
    expect(line()).toBeUndefined();
    expect(others()).not.toBeNull();

    // Saving another one: the old result says nothing about it, main's answer does.
    set('Ctrl+Space', 'taken');
    fireEvent.click(screen.getByRole('button', { name: 'Change shortcut for Push to talk' }));
    fireEvent.keyDown(screen.getByTestId('record-push-to-talk'), { key: 'F5' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ pushToTalk: 'F5' }));
    await waitFor(() => expect(line()).toBeUndefined());
    set('F5', 'unusable');
    expect(line()).toMatch(/^F5 can’t be used from other apps, so push to talk works only inside oIDE\. To talk from other apps, choose Ctrl or Alt with/);
  });

  it('lists the microphones and saves the one picked; System default clears it', async () => {
    const devices = [
      { kind: 'audioinput', deviceId: 'default', label: 'Default' },
      { kind: 'audioinput', deviceId: 'mic-usb', label: 'USB microphone' },
      { kind: 'videoinput', deviceId: 'cam', label: 'Camera' },
    ];
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => devices, addEventListener: () => {}, removeEventListener: () => {} } });
    try {
      await open();
      const mic = screen.getByRole('combobox', { name: 'Microphone' });
      await waitFor(() => expect([...(mic as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['System default', 'USB microphone']));
      fireEvent.change(mic, { target: { value: 'mic-usb' } });
      await waitFor(() => expect(patches().at(-1)).toEqual({ microphoneId: 'mic-usb', microphoneLabel: 'USB microphone' }));
      fireEvent.change(mic, { target: { value: '' } });
      await waitFor(() => expect(patches().at(-1)).toEqual({ microphoneId: null, microphoneLabel: null }));
      expect(current.orchestrator.microphoneId).toBeUndefined();
      expect(current.orchestrator.microphoneLabel).toBeUndefined();
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  describe('the chosen microphone', () => {
    const DEFAULT = { kind: 'audioinput', deviceId: 'default', label: 'Default - Headset' };
    const HEADSET = { kind: 'audioinput', deviceId: 'h1', label: 'Headset' };
    const usb = (deviceId: string) => ({ kind: 'audioinput', deviceId, label: 'USB microphone' });
    const list = (enumerateDevices: () => Promise<unknown>) =>
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices, addEventListener: () => {}, removeEventListener: () => {} } });
    const select = () => screen.getByRole('combobox', { name: 'Microphone' }) as HTMLSelectElement;
    const shown = () => select().selectedOptions[0]?.textContent;
    const about = () => (select().getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    afterEach(() => Reflect.deleteProperty(navigator, 'mediaDevices'));

    it('connected, or under a new id: shown by name', async () => {
      list(async () => [DEFAULT, HEADSET, usb('u2')]);
      seed({ microphoneId: 'u1', microphoneLabel: 'USB microphone' });
      await open();
      await waitFor(() => expect(select().value).toBe('u2'));
      expect([...select().options].map((o) => o.textContent)).toEqual(['System default', 'Headset', 'USB microphone']);
      expect(about()).toBe('The microphone it listens with.');
      expect(patches()).toEqual([]);
    });

    it('missing: its name with (not connected), and the one used meanwhile', async () => {
      list(async () => [DEFAULT, HEADSET]);
      seed({ microphoneId: 'u1', microphoneLabel: 'USB microphone' });
      await open();
      await waitFor(() => expect(shown()).toBe('USB microphone (not connected)'));
      expect(about()).toContain('USB microphone isn’t connected. Until it is back, it listens with Headset.');
    });

    it('settings of 1.11.0 (no name) and a missing microphone', async () => {
      list(async () => [DEFAULT, HEADSET]);
      seed({ microphoneId: 'u1' });
      await open();
      await waitFor(() => expect(shown()).toBe('Your chosen microphone (not connected)'));
    });

    it('two with its name: asks to pick', async () => {
      list(async () => [DEFAULT, HEADSET, usb('u2'), usb('u3')]);
      seed({ microphoneId: 'u1', microphoneLabel: 'USB microphone' });
      await open();
      await waitFor(() => expect(about()).toContain('More than one connected microphone is called USB microphone, so pick yours. Until then it listens with Headset.'));
      expect(shown()).toBe('USB microphone');
    });

    it('not called disconnected while the list loads or the ids are hidden', async () => {
      let answer: (d: unknown) => void = () => undefined;
      list(() => new Promise((resolve) => (answer = resolve)));
      seed({ microphoneId: 'u1', microphoneLabel: 'USB microphone' });
      await open();
      expect(shown()).toBe('USB microphone');
      await act(async () => answer([{ kind: 'audioinput', deviceId: '', label: '' }]));
      expect(shown()).toBe('USB microphone');
      expect(about()).toBe('The microphone it listens with.');
    });
  });

  it('Bypass all permissions: off by default, saves only its key, warns while on and keeps the countdown', async () => {
    seed({ confirmSeconds: 9 });
    await open();
    const toggle = screen.getByRole('switch', { name: 'Bypass all permissions' });
    const about = (el: HTMLElement) => (el.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    const countdown = screen.getByRole('spinbutton', { name: 'Countdown' }) as HTMLInputElement;
    expect(Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} }).orchestrator.bypassApprovals).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(about(toggle)).toMatch(/merges, pushes, deletes, approves cards and answers other agents’ prompts without asking you or counting down\. Agents it starts keep their own permission mode\./);
    expect(screen.queryByText(/Text from agents, cards and files can influence/)).toBeNull();
    expect(countdown.disabled).toBe(false);

    // A real button in the tab order: Enter and Space click it.
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.tabIndex).toBe(0);

    // An unfinished number does not show as an error, or come back, once the countdown is off.
    fireEvent.change(countdown, { target: { value: '99' } });
    fireEvent.click(toggle);
    await waitFor(() => expect(calls('settings.update')).toEqual([{ patch: { orchestrator: { bypassApprovals: true } } }]));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByText(/Text from agents, cards and files can influence/).className).toContain('text-warn');
    expect(about(toggle)).toMatch(/These still wait for you: its questions, its own edits to protected files, sign-in and oIDE’s confirmation dialogs\./);
    expect(countdown.disabled).toBe(true);
    expect(countdown.value).toBe('9');
    expect(about(countdown)).toContain('Not used while Bypass all permissions is on.');
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(toggle);
    await waitFor(() => expect(calls('settings.update').at(-1)).toEqual({ patch: { orchestrator: { bypassApprovals: false } } }));
    await waitFor(() => expect(countdown.disabled).toBe(false));
    expect(countdown.value).toBe('9');
    expect(current.orchestrator.confirmSeconds).toBe(9);
    expect(screen.queryByText(/Text from agents, cards and files can influence/)).toBeNull();
  });

  it('refuses an out-of-range countdown', async () => {
    await open();
    const countdown = screen.getByRole('spinbutton', { name: 'Countdown' });
    for (const value of ['2', '16', '4.5', '']) {
      fireEvent.change(countdown, { target: { value } });
      fireEvent.blur(countdown);
      expect(screen.getByRole('alert').textContent).toBe('Choose 3 to 15 seconds.');
      expect(countdown.getAttribute('aria-invalid')).toBe('true');
    }
    expect(calls('settings.update')).toEqual([]);
    expect([parseCountdown('3'), parseCountdown('15'), parseCountdown('0'), parseCountdown('99')]).toEqual([3, 15, null, null]);
  });

  it('turning it on starts the service and turning it off stops it', async () => {
    await open();
    const toggle = screen.getByRole('switch', { name: 'Orchestrator' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await waitFor(() => expect(calls('orchestrator.start')).toHaveLength(1));
    expect(patches()).toEqual([{ enabled: true }]);
    expect(useOrchestrator.getState().status?.state).toBe('idle');

    fireEvent.click(screen.getByRole('switch', { name: 'Orchestrator' }));
    await waitFor(() => expect(calls('orchestrator.stop')).toHaveLength(1));
    expect(patches().at(-1)).toEqual({ enabled: false });
    expect(useOrchestrator.getState().status?.state).toBe('off');
  });

  it('web mode: Listening and Speaking with the models on the server, and no word of this computer', async () => {
    web = true;
    useVoiceOut.setState({ available: true });
    seed({ enabled: true });
    await open();
    await waitFor(() => expect(useVoiceSetup.getState().status?.available).toBe(true));
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings).toEqual(expect.arrayContaining(['Voice mode', 'Listening', 'Speaking']));
    expect(screen.getByRole('radio', { name: /On the server/, checked: true })).toBeTruthy();
    expect(screen.getByText(/It is turned into text there and is not stored\./)).toBeTruthy();
    expect(screen.getByText('Speech model on the server')).toBeTruthy();
    expect(screen.getByText('Voice model on the server')).toBeTruthy();
    const wake = screen.getByRole('switch', { name: 'Wake word' });
    expect(document.getElementById(wake.getAttribute('aria-describedby')!)!.textContent).toMatch(/audio is streamed to your oIDE server all the time\. Only the tab you used last listens\./);
    expect(screen.queryByText(/From another app/)).toBeNull();
    expect(screen.queryByText(/this computer/)).toBeNull();
  });

  it('web mode on a plain HTTP address says that the microphone needs HTTPS; a secure page does not', async () => {
    web = true;
    // The browser leaves `mediaDevices` out of a page that is not secure (as jsdom does).
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => [], addEventListener: () => {}, removeEventListener: () => {} } });
    const line = /The browser allows the microphone only over HTTPS or on localhost\./;
    try {
      const secure = await open();
      expect(screen.queryByText(line)).toBeNull();
      secure.unmount();
    } finally {
      delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    }
    await open();
    expect(screen.getByText(line)).toBeTruthy();
  });

  it('web mode without voice in: one line stands in for talking to it; Speaking stays, with the voice model on the server', async () => {
    const VOICE = ['Voice mode', 'Listening', 'Speaking'];
    const headings = () => screen.getAllByRole('heading').map((h) => h.textContent);
    const line = /Talking to the orchestrator is not available here/;
    // The desktop: every control, no line.
    const desktop = await open();
    await waitFor(() => expect(useVoiceSetup.getState().status?.available).toBe(true));
    expect(headings()).toEqual(expect.arrayContaining(VOICE));
    expect(screen.queryByText(line)).toBeNull();
    desktop.unmount();

    voiceAvailable = false;
    useVoiceSetup.setState({ status: null });
    web = true;
    useVoiceOut.setState({ available: true });
    seed({ enabled: true, voiceMode: 'gemini-live' });
    await open();
    expect(await screen.findAllByText(line)).toHaveLength(1);
    for (const h of ['Voice mode', 'Listening']) expect(headings()).not.toContain(h);
    expect(screen.queryByRole('radiogroup', { name: 'Voice mode' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Wake word' })).toBeNull();
    // Speaking: the switch, the voice, and the server's model with its download. Without a voice session no cloud voice speaks, whatever the settings say.
    expect(headings()).toContain('Speaking');
    expect(screen.getByText(/The voice model is stored and runs on the server\. The server sends its audio to your browser/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Speak replies' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Voice' })).toBeTruthy();
    expect(screen.getByText('Voice model on the server')).toBeTruthy();
    expect(screen.queryByText(/on this computer/)).toBeNull();
    expect(screen.queryByText(/Speech model/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Download the Kokoro/ }));
    await waitFor(() => expect(calls('voiceOut.downloadModel')).toEqual([{ source: 'settings' }]));
    expect(screen.queryByRole('group', { name: 'Set up voice' })).toBeNull();
    expect(screen.queryByText(/by voice/)).toBeNull();
    expect(headings()).toEqual(expect.arrayContaining(['Agent', 'How it works', 'Approvals', 'Events']));
    fireEvent.click(screen.getByRole('switch', { name: 'Orchestrator' }));
    await waitFor(() => expect(calls('orchestrator.stop')).toHaveLength(1));
  });

  it('a cloud mode without a key shows the key field and switches only once the key is saved', async () => {
    await open();
    expect(screen.queryByLabelText('OpenAI Realtime API key')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /OpenAI Realtime/ }));
    const field = screen.getByLabelText('OpenAI Realtime API key');
    expect(screen.getByRole('note').textContent).toMatch(/Your voice and the orchestrator's replies are sent to OpenAI Realtime while you talk\. Usage is billed to your key\./);
    expect(field.getAttribute('type')).toBe('password');
    expect(calls('settings.update')).toEqual([]);
    expect(current.orchestrator.voiceMode).toBe('local');
    // Local-only controls hide while a cloud mode is shown.
    expect(screen.queryByRole('combobox', { name: 'Speech model' })).toBeNull();

    fireEvent.change(field, { target: { value: 'sk-test-1234567890' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ voiceMode: 'openai-realtime' }));
    expect(calls('orchestrator.setRealtimeKey')).toEqual([{ provider: 'openai-realtime', key: 'sk-test-1234567890' }]);
    expect(screen.getByLabelText('Key stored').textContent).not.toContain('sk-test');

    // Its model and voice: identifiers only.
    const model = screen.getByRole('textbox', { name: 'Model' });
    fireEvent.change(model, { target: { value: 'gpt-realtime' } });
    fireEvent.blur(model);
    await waitFor(() => expect(patches().at(-1)).toEqual({ realtimeModel: 'gpt-realtime' }));
    const voice = screen.getByRole('textbox', { name: 'Voice' });
    fireEvent.change(voice, { target: { value: 'not a name!' } });
    fireEvent.blur(voice);
    expect(screen.getByRole('alert').textContent).toMatch(/Letters, digits/);
    expect(patches().at(-1)).toEqual({ realtimeModel: 'gpt-realtime' });

    // Back to local: saved at once.
    fireEvent.click(screen.getByRole('radio', { name: /On this computer/ }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ voiceMode: 'local' }));
  });

  it('on a phone the key, model and voice of a cloud mode have the whole row', async () => {
    seed({ voiceMode: 'local' });
    await open();
    fireEvent.click(screen.getByRole('radio', { name: /OpenAI Realtime/ }));
    const key = screen.getByPlaceholderText('API key');
    const wide = [key, key.closest('form')!, ...screen.getAllByPlaceholderText('Provider default')];
    expect(wide).toHaveLength(4);
    for (const el of wide) expect(el.classList.contains('phone:w-full')).toBe(true);
    expect(key.closest('form')!.classList.contains('phone:flex-wrap')).toBe(true);
  });

  describe('the key of a cloud mode', () => {
    const field = () => screen.getByLabelText('OpenAI Realtime API key');
    const described = () => document.getElementById(field().getAttribute('aria-describedby')!)!.textContent;
    const warning = () => screen.queryByText(/This page is not encrypted \(plain HTTP\)/);
    const at = (url: string) => vi.stubGlobal('location', new URL(url));
    async function pick() {
      const r = await open();
      fireEvent.click(screen.getByRole('radio', { name: /OpenAI Realtime/ }));
      return r;
    }
    afterEach(() => vi.unstubAllGlobals());

    it('on the desktop is kept in the system keychain', async () => {
      at('http://my-server:8080/');
      await pick();
      expect(described()).toBe('Paste your own OpenAI API key. It is stored in your system keychain and sent only to OpenAI.');
      expect(warning()).toBeNull();
      cleanup();
      keys = { 'openai-realtime': true, 'gemini-live': false };
      useOrchestrator.setState({ status: null });
      await pick();
      expect(await screen.findByText('Stored in your system keychain. oIDE never shows it again.')).toBeTruthy();
    });

    it('in web mode is kept in an encrypted file on the server, for everyone who signs in; saving it there works', async () => {
      web = true;
      at('https://oide.example.com/');
      await pick();
      expect(described()).toMatch(/stored in an encrypted file in the server's profile.*sent only to OpenAI\. Everyone who can sign in to this oIDE server uses it\./);
      expect(screen.queryByText(/keychain/)).toBeNull();
      expect(warning()).toBeNull();
      fireEvent.change(field(), { target: { value: 'sk-test-1234567890' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
      await waitFor(() => expect(patches().at(-1)).toEqual({ voiceMode: 'openai-realtime' }));
      expect(screen.getByText(/^Stored in an encrypted file in the server's profile/)).toBeTruthy();
      expect(screen.queryByText(/keychain/)).toBeNull();
    });

    it('in web mode over plain HTTP comes with a warning, not on localhost', async () => {
      web = true;
      at('http://my-server:8080/');
      await pick();
      expect(warning()).toBeTruthy();
      cleanup();
      useOrchestrator.setState({ status: null });
      at('http://localhost:8080/');
      await pick();
      expect(field()).toBeTruthy();
      expect(warning()).toBeNull();
    });
  });

  it('a cloud mode whose key is stored switches at once', async () => {
    keys = { 'openai-realtime': false, 'gemini-live': true };
    await open();
    fireEvent.click(screen.getByRole('radio', { name: /Gemini Live/ }));
    await waitFor(() => expect(patches().at(-1)).toEqual({ voiceMode: 'gemini-live' }));
    expect(calls('orchestrator.setRealtimeKey')).toEqual([]);
  });

  it('Remove deletes the stored key and goes back to voice on this computer', async () => {
    keys = { 'openai-realtime': true, 'gemini-live': false };
    seed({ voiceMode: 'openai-realtime' });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the OpenAI Realtime API key' }));
    await waitFor(() => expect(calls('orchestrator.setRealtimeKey')).toEqual([{ provider: 'openai-realtime', key: null }]));
    await waitFor(() => expect(patches().at(-1)).toEqual({ voiceMode: 'local' }));
    expect(keys['openai-realtime']).toBe(false);
  });

  it('what it is told at once: what matters now by default, everything on choice, disabled while the switch is off', async () => {
    await open();
    const scope = () => screen.getByRole('combobox', { name: 'What it is told at once' }) as HTMLSelectElement;
    expect(scope().value).toBe('needed');
    expect([...scope().options].map((o) => o.textContent)).toEqual(['What matters now', 'Everything']);
    expect(scope().disabled).toBe(false);
    fireEvent.change(scope(), { target: { value: 'all' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ announceScope: 'all' }));
    await waitFor(() => expect(screen.getByText(/Each notice is a turn that uses your plan/)).toBeTruthy());

    fireEvent.click(screen.getByRole('switch', { name: 'Tell me when agents finish or need me' }));
    await waitFor(() => expect(scope().disabled).toBe(true));
    expect(scope().value).toBe('all');
    expect(screen.getByText('Not used while “Tell me when agents finish or need me” is off.')).toBeTruthy();
  });

  it('renders on its own with the announce switch on by default', () => {
    const update = vi.fn(async () => null);
    useSettings.setState({ update } as never);
    render(<OrchestratorSection settings={Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} })} />);
    const toggle = screen.getByRole('switch', { name: 'Tell me when agents finish or need me' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(update).toHaveBeenCalledWith({ orchestrator: { announceEvents: false } });
  });
});

describe('Settings › Orchestrator › voice setup', () => {
  // "renders on its own" above swaps the store's update for a spy: these save through the bridge again.
  beforeEach(() => useSettings.setState({ update: realUpdate }));

  it('on, with local voice and both models missing: the one offer under the switch, sized from the model tables', async () => {
    seed({ enabled: true });
    await open();
    const offer = await screen.findByRole('group', { name: 'Set up voice' });
    expect(offer.textContent).toContain(`Set up voice: speech recognition and speech, about ${formatModelSize(STT_MODELS['whisper-base'].bytes + KOKORO_MODEL.bytes)}, downloaded once.`);
    expect(calls('voiceSetup.start')).toEqual([]);
  });

  it('off: no offer, but each model still shows Not downloaded · Download (size)', async () => {
    seed({ enabled: false });
    await open();
    await waitFor(() => expect(useVoiceSetup.getState().status).not.toBeNull());
    expect(screen.queryByRole('group', { name: 'Set up voice' })).toBeNull();
    expect(screen.getByRole('button', { name: `Download the Whisper base (${formatModelSize(STT_MODELS['whisper-base'].bytes)})` }).textContent).toBe(`Download (${formatModelSize(STT_MODELS['whisper-base'].bytes)})`);
    fireEvent.click(screen.getByRole('button', { name: `Download the ${KOKORO_MODEL.label} (${formatModelSize(KOKORO_MODEL.bytes)})` }));
    await waitFor(() => expect(calls('voiceOut.downloadModel')).toEqual([{ source: 'settings' }]));
  });

  it('off: a setup that ended does not say that voice is ready', async () => {
    seed({ enabled: false });
    await open();
    await waitFor(() => expect(useVoiceSetup.getState().status).not.toBeNull());
    act(() => useVoiceSetup.setState({ status: { ...setupStatus(), offer: false, ready: true } }));
    expect(screen.queryByText(/Voice is ready/)).toBeNull();
    act(() => seed({ enabled: true }));
    expect(screen.getByText(/Voice is ready/)).toBeTruthy();
  });

  it('Downloaded with Remove under Listening and Speaking; Remove frees the space', async () => {
    have = { stt: new Set(['whisper-base']), tts: true };
    seed({ enabled: true });
    await open();
    await waitFor(() => expect(screen.getAllByText('Downloaded')).toHaveLength(2));
    expect(screen.queryByRole('group', { name: 'Set up voice' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `Remove the Whisper base (${formatModelSize(STT_MODELS['whisper-base'].bytes)})` }));
    await waitFor(() => expect(calls('voice.removeModel')).toHaveLength(1));
    await screen.findByRole('button', { name: `Download the Whisper base (${formatModelSize(STT_MODELS['whisper-base'].bytes)})` });
    expect(screen.getAllByText('Downloaded')).toHaveLength(1);
  });

  it('choosing a speech model size that is not downloaded offers its download right there', async () => {
    have = { stt: new Set(['whisper-base']), tts: true };
    seed({ enabled: true });
    await open();
    await waitFor(() => expect(screen.getAllByText('Downloaded')).toHaveLength(2));
    fireEvent.change(screen.getByRole('combobox', { name: 'Speech model' }), { target: { value: 'whisper-small' } });
    await waitFor(() => expect(patches().at(-1)).toEqual({ sttModel: 'whisper-small' }));
    const size = formatModelSize(STT_MODELS['whisper-small'].bytes);
    const download = await screen.findByRole('button', { name: `Download the Whisper small (${size})` });
    fireEvent.click(download);
    await waitFor(() => expect(calls('voice.downloadModel')).toEqual([{ source: 'settings' }]));
  });

  it('a cloud voice mode shows neither the offer nor the model rows', async () => {
    keys = { 'openai-realtime': true, 'gemini-live': false };
    seed({ enabled: true, voiceMode: 'openai-realtime' });
    await open();
    await waitFor(() => expect(useVoiceSetup.getState().status).not.toBeNull());
    expect(screen.queryByRole('group', { name: 'Set up voice' })).toBeNull();
    expect(screen.queryByText('Speech model on this computer')).toBeNull();
    expect(screen.queryByText('Voice model on this computer')).toBeNull();
  });
});
