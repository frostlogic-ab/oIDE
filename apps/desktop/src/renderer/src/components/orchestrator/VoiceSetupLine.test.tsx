// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KOKORO_MODEL,
  STT_MODELS,
  Settings,
  formatModelSize,
  type OideBridge,
  type OrchestratorStatus,
  type VoiceSetupStatus,
} from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useVoiceIn } from '../../lib/voice/voiceIn';
import { useVoiceOut } from '../../lib/voice/voiceOut';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { useOrchestrator } from '../../stores/orchestrator';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { OrchestratorPanel } from './OrchestratorPanel';
import { ApprovalPillHost } from './ApprovalPill';
import { VoiceOutHost } from './VoiceOutPill';
import { MicButton } from './MicButton';
import { VoicePillHost } from './VoicePill';
import { VoiceSetupLine, voiceSetupLine } from './VoiceSetupLine';

/** Voice setup (wiki voice-in.md › Setting up voice): the one offer in the orchestrator panel, its progress and its end. */

const stt = (installed: boolean) => ({
  model: 'whisper-base' as const,
  label: STT_MODELS['whisper-base'].label,
  bytes: STT_MODELS['whisper-base'].bytes,
  installed,
});
const tts = (installed: boolean) => ({
  model: 'kokoro-v1' as const,
  label: KOKORO_MODEL.label,
  bytes: KOKORO_MODEL.bytes,
  installed,
});

/** What main says with both models missing (sizes from the model tables). */
function missing(patch: Partial<VoiceSetupStatus> = {}): VoiceSetupStatus {
  return {
    available: true,
    offer: true,
    stt: stt(false),
    tts: tts(false),
    bytes: STT_MODELS['whisper-base'].bytes + KOKORO_MODEL.bytes,
    ready: false,
    ...patch,
  };
}

let setup: VoiceSetupStatus;
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  switch (command) {
    case 'orchestrator.status':
      return status('idle');
    case 'orchestrator.thread':
      return { events: [] };
    case 'voice.status':
      return { available: true, model: stt(false) };
    case 'orchestrator.send':
    case 'voice.pressed':
      return { ok: true };
    case 'voiceSetup.status':
      return setup;
    case 'voiceSetup.start':
      setup = { ...setup, offer: false, download: { received: 0, total: setup.bytes, part: 'stt' } };
      return setup;
    case 'voiceSetup.cancel':
      setup = { ...setup, offer: true };
      delete setup.download;
      return setup;
    case 'voiceSetup.dismiss':
      if ((input as { what: string }).what === 'offer') setup = { ...setup, offer: false };
      if ((input as { what: string }).what === 'ready') setup = { ...setup, ready: false };
      return setup;
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
const listeners = new Map<string, Set<(payload: unknown) => void>>();
/** An event from main. */
const emit = (event: string, payload: unknown) => listeners.get(event)?.forEach((cb) => cb(payload));
installFallbackBridge({
  invoke: invoke as unknown as OideBridge['invoke'],
  on: ((event: string, cb: (payload: unknown) => void) => {
    const all = listeners.get(event) ?? new Set();
    listeners.set(event, all.add(cb));
    return () => void all.delete(cb);
  }) as unknown as OideBridge['on'],
  platform: 'win32',
});

function status(state: OrchestratorStatus['state']): OrchestratorStatus {
  return {
    state,
    voiceMode: 'local',
    presentation: 'drive',
    realtimeKeys: { 'openai-realtime': false, 'gemini-live': false },
  };
}

/** The orchestrator's switch in Settings. */
const switchTo = (enabled: boolean) =>
  useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator: { enabled } }) });

beforeEach(() => {
  switchTo(true);
  invoke.mockClear();
  setup = missing();
  useVoiceSetup.setState({ status: setup });
  useOrchestrator.setState({ status: status('idle'), panel: 'open', turnedOn: false });
});
afterEach(() => cleanup());

describe('voice setup in the orchestrator panel', () => {
  it('turned on with both models missing: one offer with the size from the model tables, and nothing downloads yet', () => {
    render(<OrchestratorPanel variant="sidebar" />);
    const offer = screen.getByRole('group', { name: 'Set up voice' });
    expect(offer.textContent).toContain(
      'Set up voice: speech recognition and speech, about 315 MB, downloaded once. Typing works now.',
    );
    expect(formatModelSize(STT_MODELS['whisper-base'].bytes + KOKORO_MODEL.bytes)).toBe('315 MB');
    expect(invoke.mock.calls.some(([c]) => c === 'voiceSetup.start')).toBe(false);
    // Typing still works beside it.
    expect(screen.getByRole('textbox', { name: 'Message the orchestrator' })).toBeTruthy();
  });

  it('is not offered while the orchestrator is off; a cloud voice mode (offer false from main) shows nothing', () => {
    useOrchestrator.setState({ status: status('off') });
    const r = render(<OrchestratorPanel variant="sidebar" />);
    expect(screen.queryByRole('group', { name: 'Set up voice' })).toBeNull();
    r.unmount();
    useOrchestrator.setState({ status: status('idle') });
    useVoiceSetup.setState({ status: missing({ offer: false }) });
    render(<OrchestratorPanel variant="sidebar" />);
    expect(screen.queryByRole('group', { name: 'Set up voice' })).toBeNull();
  });

  it('Set up starts the setup in main and shows one progress line with Cancel', async () => {
    render(<OrchestratorPanel variant="sidebar" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Set up' })));
    expect(invoke).toHaveBeenCalledWith('voiceSetup.start', undefined);
    act(() =>
      useVoiceSetup.setState({
        status: missing({
          offer: false,
          download: { received: 160_000_000, total: 315_300_000, part: 'tts' },
        }),
      }),
    );
    const line = screen.getByRole('status', { name: 'Voice setup' });
    expect(line.textContent).toContain('Setting up voice: speech · 160 MB of 315 MB (50%)');
    await act(async () => fireEvent.click(within(line).getByRole('button', { name: 'Cancel' })));
    expect(invoke).toHaveBeenCalledWith('voiceSetup.cancel', undefined);
  });

  it('Not now hides the offer (main remembers it for the session)', async () => {
    render(<OrchestratorPanel variant="sidebar" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Not now' })));
    expect(invoke).toHaveBeenCalledWith('voiceSetup.dismiss', { what: 'offer' });
    expect(screen.queryByRole('group', { name: 'Set up voice' })).toBeNull();
  });

  it('says "Voice is ready" when it ends, and a failure is one line with Retry', async () => {
    useVoiceSetup.setState({
      status: missing({ offer: false, ready: true, stt: stt(true), tts: tts(true), bytes: 0 }),
    });
    const r = render(<OrchestratorPanel variant="sidebar" />);
    expect(screen.getByRole('status', { name: 'Voice setup' }).textContent).toContain(
      'Voice is ready. Hold Ctrl Space to talk.',
    );
    r.unmount();
    useVoiceSetup.setState({
      status: missing({
        offer: false,
        error:
          'Voice could not be set up: the speech recognition model did not download (no connection). Typing to the orchestrator still works.',
      }),
    });
    render(<OrchestratorPanel variant="sidebar" />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('no connection');
    await act(async () => fireEvent.click(within(alert).getByRole('button', { name: 'Retry' })));
    expect(invoke).toHaveBeenCalledWith('voiceSetup.start', undefined);
  });

  it('only one model missing: the offer names it and its size alone', () => {
    const only = missing({ stt: stt(true), bytes: KOKORO_MODEL.bytes });
    render(
      <VoiceSetupLine
        status={only}
        on
        offer
        shortcut="Ctrl Space"
        onSetUp={() => {}}
        onNotNow={() => {}}
        onCancel={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByRole('group', { name: 'Set up voice' }).textContent).toContain(
      `Set up voice: speech, about ${formatModelSize(KOKORO_MODEL.bytes)}, downloaded once.`,
    );
  });

  it('in web mode the offer says that the models and the speech go to the server, never to this computer', () => {
    render(<VoiceSetupLine status={missing()} on offer web shortcut="Ctrl Space" onSetUp={() => {}} onNotNow={() => {}} onCancel={() => {}} onDismiss={() => {}} />);
    const text = screen.getByRole('group', { name: 'Set up voice' }).textContent!;
    expect(text).toContain('downloaded once to your oIDE server. What you say is turned into text there and is not stored.');
    expect(text).not.toMatch(/this computer/);
  });

  it('on a page that may not use the microphone, ready says what is missing instead of how to talk', () => {
    render(<VoiceSetupLine status={missing({ offer: false, ready: true })} on offer={false} web needsHttps shortcut="Ctrl Space" onSetUp={() => {}} onNotNow={() => {}} onCancel={() => {}} onDismiss={() => {}} />);
    const text = screen.getByRole('status', { name: 'Voice setup' }).textContent!;
    expect(text).toContain('The browser allows the microphone only over HTTPS or on localhost.');
    expect(text).not.toMatch(/Hold/);
  });

  it('where voice does not run it shows nothing', () => {
    expect(voiceSetupLine(missing({ available: false }), true, true)).toBeNull();
  });

  it('switched off in Settings while it runs: no offer, no "Voice is ready" and no Retry; on again, they show', () => {
    switchTo(false);
    render(<OrchestratorPanel variant="sidebar" />);
    expect(screen.queryByRole('group', { name: 'Set up voice' })).toBeNull();
    act(() => useVoiceSetup.setState({ status: missing({ offer: false, ready: true, stt: stt(true), tts: tts(true), bytes: 0 }) }));
    expect(screen.queryByText(/Voice is ready/)).toBeNull();
    act(() => switchTo(true));
    expect(screen.getByText(/Voice is ready\. Hold Ctrl Space to talk\./)).toBeTruthy();
    act(() => switchTo(false));
    expect(screen.queryByText(/Voice is ready/)).toBeNull();
    act(() => useVoiceSetup.setState({ status: missing({ offer: false, error: 'Voice could not be set up.' }) }));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    // A download the person started still shows, with its Cancel.
    expect(voiceSetupLine(missing({ offer: false, download: { received: 0, total: 1, part: 'stt' } }), false, false)).toBe('download');
  });
});

describe('the line that says a message turned the orchestrator on', () => {
  const line = () => screen.queryByRole('status', { name: 'Orchestrator turned on' });
  const turnedOn = () => act(() => useOrchestrator.getState().apply({ kind: 'turned-on' }));

  it('shows after main turned the switch on, with a link to the setting that takes the line away', () => {
    render(<OrchestratorPanel variant="popover" />);
    expect(line()).toBeNull();
    turnedOn();
    expect(line()!.textContent).toBe('The orchestrator is on. Turn it off in Settings.');
    fireEvent.click(within(line()!).getByRole('button', { name: 'Settings' }));
    expect(useRouter.getState().route).toMatchObject({ screen: 'settings', params: { section: 'orchestrator' } });
    // The popover would cover the setting.
    expect(useOrchestrator.getState().panel).toBe('closed');
    expect(line()).toBeNull();
  });

  it('says it once: gone after Close, the next message, the panel closing, and the switch turned off', async () => {
    render(<OrchestratorPanel variant="sidebar" />);
    turnedOn();
    fireEvent.click(within(line()!).getByRole('button', { name: 'Close' }));
    expect(line()).toBeNull();
    turnedOn();
    await act(async () => void (await useOrchestrator.getState().send('And the lint?')));
    expect(line()).toBeNull();
    turnedOn();
    act(() => useOrchestrator.getState().closePanel());
    expect(line()).toBeNull();
    turnedOn();
    act(() => useOrchestrator.getState().setStatus(status('off')));
    expect(line()).toBeNull();
  });
});

describe('voice setup on a touch device', () => {
  it('ready says to tap the microphone, and names no key', () => {
    render(<VoiceSetupLine status={missing({ offer: false, ready: true })} on offer={false} touch shortcut="Ctrl Space" onSetUp={() => {}} onNotNow={() => {}} onCancel={() => {}} onDismiss={() => {}} />);
    const text = screen.getByRole('status', { name: 'Voice setup' }).textContent!;
    expect(text).toContain('Voice is ready. Tap the microphone to talk.');
    expect(text).not.toMatch(/Hold|Ctrl/);
  });

  it('the offer lets its buttons go under the text on a phone', () => {
    render(<VoiceSetupLine status={missing()} on offer touch shortcut="Ctrl Space" onSetUp={() => {}} onNotNow={() => {}} onCancel={() => {}} onDismiss={() => {}} />);
    expect(screen.getByRole('group', { name: 'Set up voice' }).className).toContain('phone:flex-wrap');
  });
});

describe('one offer of a voice at a time', () => {
  const pill = () => screen.queryByRole('dialog', { name: 'Download the voice model' });
  /** A line could not be spoken for want of the voice. */
  const unspoken = () => act(() => useVoiceOut.setState({ model: tts(false), needsModel: true }));
  const show = (panel: 'open' | 'closed', setup: VoiceSetupStatus) => {
    act(() => {
      useOrchestrator.setState({ panel });
      useVoiceSetup.setState({ status: setup });
    });
  };
  beforeEach(() => useVoiceOut.setState({ model: null, needsModel: false, declined: false }));

  it('the pill offers nothing while the open panel has the setup offer, and Not now there does not bring it up', () => {
    render(<VoiceOutHost />);
    show('open', missing());
    unspoken();
    expect(pill()).toBeNull();
    show('open', missing({ offer: false }));
    expect(pill()).toBeNull();
    // The next line that cannot be spoken.
    unspoken();
    expect(pill()).not.toBeNull();
  });

  it('the pill offers with the panel closed, and gives way when it opens', () => {
    render(<VoiceOutHost />);
    show('closed', missing());
    unspoken();
    expect(pill()).not.toBeNull();
    show('open', missing());
    expect(pill()).toBeNull();
  });
});

describe('the microphone and the panel: one offer at a time', () => {
  const pill = () => screen.queryByRole('dialog', { name: 'Download the speech model' });
  const setUpVoice = () => screen.queryByRole('group', { name: 'Set up voice' });
  const tap = () => act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Talk to the orchestrator' })));
  /** The pill as App mounts it, with the microphone button of the panel or (closed) of the top bar. */
  async function show(panel: 'open' | 'closed') {
    useOrchestrator.setState({ panel });
    render(
      <>
        {panel === 'open' ? <OrchestratorPanel variant="popover" /> : <MicButton />}
        <VoicePillHost />
        <ApprovalPillHost />
      </>,
    );
    // The model's status is in.
    await act(async () => {});
    expect(useVoiceIn.getState().model?.installed).toBe(false);
  }
  beforeEach(() => useVoiceIn.setState({ state: 'idle', opening: false, pressed: false, model: null, needsModel: false, declined: false, waiting: false, error: null, notices: [], last: null }));

  it('a tap with "Set up voice" in the panel brings no second offer, nor does a typed request with a countdown after it', async () => {
    await show('open');
    await tap();
    expect(invoke).toHaveBeenCalledWith('voice.pressed', { source: 'button', outcome: 'needs-model' });
    expect(setUpVoice()).not.toBeNull();
    expect(pill()).toBeNull();
    await act(async () => expect(await useOrchestrator.getState().send('Approve the card.')).toBe(true));
    act(() => emit('orchestrator.event', { kind: 'confirm', id: 'c1', label: 'Approve Fix login', seconds: 5 }));
    expect(screen.getByRole('group', { name: 'Confirm: Approve Fix login' })).toBeTruthy();
    expect(setUpVoice()).not.toBeNull();
    expect(pill()).toBeNull();
  });

  it('after Not now in the panel the pill does not come up on its own; the next tap offers the speech model', async () => {
    await show('open');
    await tap();
    await act(async () => void fireEvent.click(within(setUpVoice()!).getByRole('button', { name: 'Not now' })));
    expect(setUpVoice()).toBeNull();
    expect(pill()).toBeNull();
    await tap();
    expect(pill()).not.toBeNull();
  });

  it('with the panel closed a tap offers the speech model, and the offer gives way when the panel opens', async () => {
    await show('closed');
    await tap();
    expect(pill()).not.toBeNull();
    act(() => useOrchestrator.setState({ panel: 'open' }));
    expect(pill()).toBeNull();
  });

  it('listening, a download and an error show beside "Set up voice" as before', async () => {
    await show('open');
    act(() => useVoiceIn.setState({ state: 'listening', pressed: true }));
    expect(screen.getByRole('status', { name: 'Voice' }).textContent).toContain('Listening…');
    act(() => useVoiceIn.setState({ state: 'idle', pressed: false, model: { ...stt(false), download: { received: 50, total: 100 } } }));
    expect(screen.getByRole('status', { name: 'Speech model download' }).textContent).toContain('50%');
    act(() => useVoiceIn.setState({ model: stt(false), error: 'The download failed.' }));
    expect(screen.getByRole('alert').textContent).toContain('The download failed.');
    expect(setUpVoice()).not.toBeNull();
  });
});
