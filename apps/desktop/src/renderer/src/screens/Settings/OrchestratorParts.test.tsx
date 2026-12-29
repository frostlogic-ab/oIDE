// @vitest-environment jsdom
/**
 * The parts of Settings › Orchestrator that another screen (setup's Voice step) draws itself: each one alone, without
 * the Settings screen, with the patch or command it sends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { Settings, type OideBridge, type OrchestratorStatus, type OrchestratorVoiceMode } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useShortcutStatus } from '../../lib/voice/shortcutStatus';
import { useOrchestrator } from '../../stores/orchestrator';
import { useSettings } from '../../stores/settings';
import { useUi } from '../../stores/ui';
import { VOICE_SAMPLES, useSamplePlayer } from '../Artifacts/VoicePicker';
import { CloudVoice } from './CloudVoice';
import { PushToTalkRow } from './PushToTalkRow';
import { VoiceModeRadios, isCloudMode, useVoiceMode } from './VoiceMode';
import { WakeWordRow } from './WakeWordRow';
import { useOrchestratorSwitch } from './useOrchestratorSwitch';

const KEY = 'sk-test-1234567890';
let keys: OrchestratorStatus['realtimeKeys'];
/** Commands main refuses, with its message. */
let refuse: Record<string, string>;
const status = (state: OrchestratorStatus['state']): OrchestratorStatus => ({ state, voiceMode: 'local', presentation: 'drive', realtimeKeys: { ...keys } });

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (refuse[command]) throw new Error(refuse[command]);
  switch (command) {
    case 'settings.update': {
      const { orchestrator } = (input as { patch: { orchestrator: Record<string, unknown> } }).patch;
      const now = useSettings.getState().settings!;
      return Settings.parse({ ...now, orchestrator: { ...now.orchestrator, ...orchestrator } });
    }
    case 'orchestrator.start':
      return status('idle');
    case 'orchestrator.stop':
      return status('off');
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
/** Every command sent, in order. */
const sent = () => invoke.mock.calls.map(([command, input]) => [command, input]);
const patch = (orchestrator: Record<string, unknown>) => ['settings.update', { patch: { orchestrator } }];
const toasts = () => useUi.getState().toasts.map((t) => t.message);

function seed(voiceMode: OrchestratorVoiceMode = 'local') {
  useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator: { voiceMode } }) });
  useOrchestrator.setState({ status: status('off') });
}

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  keys = { 'openai-realtime': false, 'gemini-live': false };
  refuse = {};
  useUi.setState({ toasts: [] });
  useShortcutStatus.setState({ status: null });
  seed();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useOrchestratorSwitch', () => {
  const flip = async (on: boolean) => {
    const { result } = renderHook(() => useOrchestratorSwitch());
    return act(() => result.current(on));
  };

  it('saves the setting, then starts or stops the service', async () => {
    expect(await flip(true)).toEqual({ ok: true });
    expect(sent()).toEqual([patch({ enabled: true }), ['orchestrator.start', undefined]]);
    expect(useOrchestrator.getState().status?.state).toBe('idle');

    invoke.mockClear();
    expect(await flip(false)).toEqual({ ok: true });
    expect(sent()).toEqual([patch({ enabled: false }), ['orchestrator.stop', undefined]]);
    expect(useOrchestrator.getState().status?.state).toBe('off');
  });

  it('a failed start gives its reason to the caller, and shows nothing itself', async () => {
    refuse = { 'orchestrator.start': '[needs_project] Add a project first: the orchestrator works on your projects.' };
    expect(await flip(true)).toEqual({ ok: false, failed: 'start', reason: 'Add a project first: the orchestrator works on your projects.' });
    expect(toasts()).toEqual([]);
  });

  it('a failed stop says so too', async () => {
    refuse = { 'orchestrator.stop': '[internal] It did not stop.' };
    expect(await flip(false)).toEqual({ ok: false, failed: 'stop', reason: 'It did not stop.' });
  });

  it('a setting that was not saved starts nothing', async () => {
    refuse = { 'settings.update': '[internal] Disk full.' };
    expect(await flip(true)).toEqual({ ok: false, failed: 'save' });
    expect(sent().map(([command]) => command)).toEqual(['settings.update']);
    expect(toasts()).toEqual(['Could not save: Disk full.']);
  });
});

/** The voice mode and its key as another screen puts them together. */
function VoiceStep() {
  const o = useSettings((s) => s.settings!.orchestrator);
  const mode = useVoiceMode(o.voiceMode);
  return (
    <>
      <VoiceModeRadios value={mode.shown} web={false} onChange={mode.pick} />
      {isCloudMode(mode.shown) && <CloudVoice provider={mode.shown} web={false} stored={mode.stored} o={o} onKeySaved={mode.keySaved} onKeyRemoved={mode.keyRemoved} />}
    </>
  );
}
const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement;

describe('VoiceModeRadios and CloudVoice', () => {
  it('a cloud mode without a key is shown, and saved only once its key is stored', async () => {
    const { container } = render(<VoiceStep />);
    fireEvent.click(radio(/OpenAI Realtime/));
    expect(radio(/OpenAI Realtime/).checked).toBe(true);
    expect(sent()).toEqual([]);

    const field = screen.getByLabelText('OpenAI Realtime API key') as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await screen.findByLabelText('Key stored');
    await waitFor(() => expect(sent()).toEqual([['orchestrator.setRealtimeKey', { provider: 'openai-realtime', key: KEY }], patch({ voiceMode: 'openai-realtime' })]));

    // The typed key is nowhere in the page: not in its text or attributes, nor in a field.
    expect(container.innerHTML).not.toContain(KEY);
    expect([...container.querySelectorAll('input')].map((i) => i.value)).not.toContain(KEY);
  });

  it('empties the field once the key is stored, also while the caller still shows it', async () => {
    const onKeySaved = vi.fn();
    render(<CloudVoice provider="gemini-live" web={false} stored={false} o={{}} onKeySaved={onKeySaved} onKeyRemoved={() => {}} />);
    const field = screen.getByLabelText('Gemini Live API key') as HTMLInputElement;
    fireEvent.change(field, { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(onKeySaved).toHaveBeenCalledTimes(1));
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe('');
  });

  it('a key that could not be stored saves no voice mode', async () => {
    refuse = { 'orchestrator.setRealtimeKey': '[unavailable] Secure storage is not available.' };
    render(<VoiceStep />);
    fireEvent.click(radio(/Gemini Live/));
    fireEvent.change(screen.getByLabelText('Gemini Live API key'), { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(toasts()).toEqual(['Could not save the key: Secure storage is not available.']));
    expect(sent().map(([command]) => command)).toEqual(['orchestrator.setRealtimeKey']);
    expect(useSettings.getState().settings!.orchestrator.voiceMode).toBe('local');
  });

  it('a mode whose key is stored is saved at once; Remove goes back to this computer', async () => {
    keys = { 'openai-realtime': false, 'gemini-live': true };
    seed();
    render(<VoiceStep />);
    fireEvent.click(radio(/Gemini Live/));
    await waitFor(() => expect(sent()).toEqual([patch({ voiceMode: 'gemini-live' })]));
    await waitFor(() => expect(useSettings.getState().settings!.orchestrator.voiceMode).toBe('gemini-live'));

    invoke.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the Gemini Live API key' }));
    await waitFor(() => expect(sent()).toEqual([['orchestrator.setRealtimeKey', { provider: 'gemini-live', key: null }], patch({ voiceMode: 'local' })]));
    await waitFor(() => expect(radio(/On this computer/).checked).toBe(true));
  });
});

describe('the Listening rows', () => {
  it('push to talk records a shortcut and saves it', async () => {
    render(<PushToTalkRow value="Ctrl+Space" web={false} />);
    expect(screen.getByText('Ctrl Space')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change shortcut for Push to talk' }));
    fireEvent.keyDown(screen.getByTestId('record-push-to-talk'), { key: 'k', ctrlKey: true, shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent()).toEqual([patch({ pushToTalk: 'Mod+Shift+K' })]));
  });

  it('the wake word saves its switch', async () => {
    render(<WakeWordRow on={false} web={false} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Wake word' }));
    await waitFor(() => expect(sent()).toEqual([patch({ wakeWord: true })]));
  });
});

describe('useSamplePlayer', () => {
  it('plays and stops the sample of one voice', () => {
    const made: Array<{ src: string; paused: boolean }> = [];
    vi.stubGlobal(
      'Audio',
      class {
        paused = true;
        currentTime = 0;
        constructor(public src: string) {
          made.push(this);
        }
        play() {
          this.paused = false;
          return Promise.resolve();
        }
        pause() {
          this.paused = true;
        }
        addEventListener() {}
      },
    );
    const { result } = renderHook(() => useSamplePlayer());
    act(() => result.current.play('af_heart'));
    expect(result.current.playing).toBe('af_heart');
    expect(made).toMatchObject([{ src: VOICE_SAMPLES.af_heart, paused: false }]);
    act(() => result.current.stop());
    expect(result.current.playing).toBeNull();
    expect(made[0]!.paused).toBe(true);
  });
});
