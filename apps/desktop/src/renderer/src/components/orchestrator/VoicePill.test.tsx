// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ORCHESTRATOR_SETTINGS, VOICE_NOTICE_LINES, VOICE_PRESS_LINES, type OideBridge, type OrchestratorSettings, type VoiceEvent, type VoiceModelStatus, type VoicePressFailure } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { ORCHESTRATOR_UI, watchPersonInput } from '../../lib/drive';
import { useVoiceIn, voiceIn, VoiceInController, type VoiceInView } from '../../lib/voice/voiceIn';
import type { MicrophoneStream } from '../../lib/voice/microphone';
import { useOrchestrator } from '../../stores/orchestrator';
import { useRouter } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { lastWords, NOTICE_MS, spokenTime, VoicePill, VoicePillHost } from './VoicePill';
import { VoiceOutPill } from './VoiceOutPill';

/** The pill (wiki voice-in.md › What came of a press): from the press until it listens, or the line that says why not. */

const MODEL: VoiceModelStatus = { model: 'whisper-base', label: 'Whisper base', bytes: 160_609_290, installed: true };
const DOWNLOADING: VoiceModelStatus = { ...MODEL, installed: false, download: { received: 50, total: 100 } };
const IDLE: VoiceInView = { state: 'idle', opening: false, pressed: false, partial: '', tapped: false, pressSends: false, spoken: 0, notices: [], last: null, level: 0, model: MODEL, needsModel: false, declined: false, waiting: false, error: null, failure: null, micNotice: null };
const nothing = () => undefined;

/** The window is a browser tab of the web server. */
let web = false;
vi.mock('../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../lib/web/bridge')>()), isWebMode: () => web }));
/** What `openMicrophone` uses of an audio context. */
class FakeAudio {
  state = 'running';
  sampleRate = 16_000;
  destination = {};
  createMediaStreamSource = () => ({ connect: nothing, disconnect: nothing });
  createScriptProcessor = () => ({ connect: nothing, disconnect: nothing, onaudioprocess: null });
  createGain = () => ({ connect: nothing, disconnect: nothing, gain: { value: 1 } });
  addEventListener = nothing;
  removeEventListener = nothing;
  close = async () => undefined;
}

function Pill() {
  const view = useVoiceIn();
  return <VoicePill view={view} shortcut="Ctrl Space" onDownload={nothing} onCancelDownload={nothing} onDismiss={nothing} onDismissError={nothing} onSend={nothing} onCancel={nothing} onSettings={nothing} />;
}

beforeEach(() => {
  vi.useFakeTimers();
  useVoiceIn.setState(IDLE);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('VoicePill', () => {
  function controller(openMicrophone: () => Promise<MicrophoneStream>) {
    let listener: ((e: VoiceEvent) => void) | undefined;
    const c = new VoiceInController({
      bridge: {
        invoke: (async (command: string) => (command === 'voice.status' ? { available: true, model: MODEL } : command === 'voice.open' ? { sessionId: 'v1' } : { ok: true })) as never,
        on: ((_event: string, cb: (e: VoiceEvent) => void) => {
          listener = cb;
          return nothing;
        }) as never,
      },
      settings: () => ({ ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true }),
      openMicrophone,
      listMicrophones: async () => [],
      isMac: false,
      now: () => performance.now(),
    });
    c.connect();
    return { c, emit: (e: VoiceEvent) => listener!(e) };
  }
  const mic = { onAudio: () => nothing, onEnded: () => nothing, level: 0, close: nothing } as unknown as MicrophoneStream;

  it('a microphone that takes two seconds: "Opening the microphone…", then Listening', async () => {
    const { c } = controller(() => new Promise((resolve) => setTimeout(() => resolve(mic), 2000)));
    render(<Pill />);
    act(() => c.push(true));
    expect(screen.getByRole('status').textContent).toContain('Opening the microphone…');
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(screen.getByRole('status').textContent).toContain('Opening the microphone…');
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole('status').textContent).toContain('Listening…');
    act(() => c.dispose());
  });

  it.each((Object.keys(VOICE_PRESS_LINES) as VoicePressFailure[]).filter((r) => r !== 'no-window'))('%s has its line, also while a model downloads', (reason) => {
    for (const model of [MODEL, DOWNLOADING, null]) {
      useVoiceIn.setState({ ...IDLE, model, error: VOICE_PRESS_LINES[reason] });
      render(<Pill />);
      expect(screen.getByRole('alert').textContent).toContain(VOICE_PRESS_LINES[reason]);
      cleanup();
    }
  });

  it('a press shows over a download and a kept request, which come back after it', () => {
    useVoiceIn.setState({ ...IDLE, model: DOWNLOADING });
    render(<Pill />);
    expect(screen.getByRole('status').textContent).toContain('Downloading the speech model');
    act(() => useVoiceIn.setState({ opening: true }));
    expect(screen.getByRole('status').textContent).toContain('Opening the microphone…');
    act(() => useVoiceIn.setState({ opening: false, state: 'listening' }));
    expect(screen.getByRole('status').textContent).toContain('Listening…');
    act(() => useVoiceIn.setState({ state: 'idle', waiting: true }));
    expect(screen.getByRole('status').textContent).toContain('Heard you.');
  });

  it('the download offer keeps its icon at full size beside the long text', () => {
    useVoiceIn.setState({ ...IDLE, model: { ...MODEL, installed: false }, needsModel: true });
    render(<Pill />);
    const offer = screen.getByRole('dialog', { name: 'Download the speech model' });
    const icon = offer.querySelector('svg')!;
    expect(icon.getAttribute('width')).toBe('14');
    expect(icon.classList.contains('shrink-0')).toBe(true);
    expect(offer.textContent).toContain('Voice needs the on-device speech model Whisper base');
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Not now', 'Download']);
  });
});

describe('VoicePill while the orchestrator drives', () => {
  it.each<[string, Partial<VoiceInView>]>([
    ['opening', { opening: true }],
    ['listening', { state: 'listening' }],
    ['transcribing', { state: 'transcribing' }],
    ['the wake word', { state: 'spotting' }],
    ['an error', { error: VOICE_PRESS_LINES.failed }],
    ['a notice', { notices: ['quiet'] }],
    ['the model offer', { needsModel: true }],
    ['a download', { model: DOWNLOADING }],
    ['a kept request', { model: DOWNLOADING, waiting: true }],
  ])('a click on it does not take the window: %s', (_name, view) => {
    const pause = vi.fn();
    const off = watchPersonInput(window, { pause, stop: nothing, trusted: () => true });
    useVoiceIn.setState({ ...IDLE, ...view });
    const { container } = render(<Pill />);
    const pill = container.firstElementChild!;
    for (const el of [pill, ...pill.querySelectorAll('button')]) fireEvent.pointerDown(el);
    expect(pause).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(pause).toHaveBeenCalledTimes(1);
    off();
  });
});

const NOTICE = "USB microphone isn't connected. Listening with Headset instead.";
const show = (view: Partial<VoiceInView>) => {
  render(<VoicePill view={{ ...useVoiceIn.getState(), micNotice: NOTICE, ...view }} shortcut="Ctrl Space" onDownload={nothing} onCancelDownload={nothing} onDismiss={nothing} onDismissError={nothing} onSend={nothing} onCancel={nothing} onSettings={nothing} />);
};

describe('VoicePill: another microphone listens', () => {
  it('says so without hiding Listening…', () => {
    show({ state: 'listening' });
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.getByText('Listening…')).toBeTruthy();
  });

  it('with the wake word, and after a short press', () => {
    show({ state: 'spotting' });
    expect(screen.getByText('Listening for “Hey oIDE”')).toBeTruthy();
    expect(screen.getByText(NOTICE)).toBeTruthy();
    cleanup();
    show({ state: 'idle' });
    expect(screen.getByRole('status', { name: 'Voice' }).textContent).toBe(NOTICE);
  });
});

describe('VoicePill in web mode', () => {
  it('the speech model offer says that speech is turned into text on the server and is not stored', () => {
    const offer = (web: boolean) => {
      render(<VoicePill view={{ ...IDLE, needsModel: true }} web={web} shortcut="Ctrl Space" onDownload={nothing} onCancelDownload={nothing} onDismiss={nothing} onDismissError={nothing} onSend={nothing} onCancel={nothing} onSettings={nothing} />);
      const text = screen.getByRole('dialog', { name: 'Download the speech model' }).textContent!;
      cleanup();
      return text;
    };
    expect(offer(true)).toMatch(/to your oIDE server\)\. What you say is turned into text on that server and is not stored\./);
    expect(offer(true)).not.toMatch(/this computer|on-device/);
    expect(offer(false)).toContain('What you say never leaves this computer.');
  });
});

describe('VoicePill: a long message', () => {
  it('shows the last words heard and the time spoken', () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
    show({ micNotice: null, state: 'listening', partial: words, spoken: 605 });
    const text = screen.getByRole('status').textContent!;
    expect(text).toContain('word199');
    expect(text).not.toContain('word0 ');
    // The line is cut at its start, not at the words just said.
    expect(screen.getByText(/word199/).closest('[dir="rtl"]')).toBeTruthy();
    expect(screen.getByRole('timer', { name: 'Time spoken' }).textContent).toBe('10:05');
    expect(lastWords('Open the board.')).toBe('Open the board.');
    expect(lastWords(words)).toMatch(/^word\d+ .*word199$/);
    expect(spokenTime(31)).toBe('0:31');
  });

  it('no time before it is told one', () => {
    show({ state: 'listening', partial: 'Open the board.' });
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('after a tap that only the next press ends, says how to send and how to cancel', () => {
    show({ state: 'listening', pressSends: true });
    expect(screen.getByText('Ctrl Space sends · Esc cancels')).toBeTruthy();
    cleanup();
    show({ state: 'listening' });
    expect(screen.getByText('Esc cancels · Ctrl Space')).toBeTruthy();
  });

  it('says that a part was lost while it goes on listening', () => {
    show({ state: 'listening', notices: ['gap'], partial: 'and then' });
    expect(screen.getByText(VOICE_NOTICE_LINES.gap)).toBeTruthy();
    expect(screen.getByText('and then')).toBeTruthy();
  });
});

describe('VoicePill: its buttons', () => {
  const pill = (view: Partial<VoiceInView>, props: Partial<Parameters<typeof VoicePill>[0]> = {}) => {
    const on = { onSend: vi.fn(), onCancel: vi.fn(), onSettings: vi.fn(), onDismissError: vi.fn() };
    const { container } = render(<VoicePill view={{ ...IDLE, ...view }} shortcut="Ctrl Space" onDownload={nothing} onCancelDownload={nothing} onDismiss={nothing} {...on} {...props} />);
    return { ...on, text: container.textContent };
  };
  const names = () => screen.queryAllByRole('button').map((b) => b.textContent);

  it('Send and Cancel while it listens, only Cancel while it opens or works it out', () => {
    const on = pill({ state: 'listening', pressed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(on.onSend).toHaveBeenCalledTimes(1);
    expect(on.onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(on.onCancel).toHaveBeenCalledTimes(1);
    // The spoken line is without them, or a screen reader would read them with every word.
    expect(screen.getByRole('status').querySelector('button')).toBeNull();
    for (const view of [{ opening: true, pressed: true }, { state: 'transcribing', pressed: true }] as const) {
      cleanup();
      pill(view);
      expect(names()).toEqual(['Cancel']);
    }
    // The wake word's request ends at its pause: these could not act on it.
    cleanup();
    pill({ state: 'listening' });
    expect(names()).toEqual([]);
  });

  it('shows the level while it listens', () => {
    pill({ state: 'listening', pressed: true, level: 0.2 });
    expect((screen.getByTestId('voice-level').firstElementChild as HTMLElement).style.height).toBe('50%');
  });

  it('names no key on a touch device', () => {
    const states: Array<Partial<VoiceInView>> = [
      { opening: true, pressed: true },
      { state: 'listening', pressed: true },
      { state: 'listening', pressed: true, pressSends: true },
      { state: 'transcribing', pressed: true },
      { state: 'spotting' },
      ...Object.values(VOICE_PRESS_LINES).map((error) => ({ error })),
    ];
    for (const view of states) {
      expect(pill(view, { touch: true }).text).not.toMatch(/Esc|Ctrl|the key/);
      cleanup();
    }
    expect(pill({ state: 'listening', pressed: true }).text).toContain('Esc cancels · Ctrl Space');
  });

  it('a missing switch or model leads to Settings, the other reasons do not', () => {
    for (const reason of ['off', 'needs-model', 'not-set-up'] as const) {
      const on = pill({ error: VOICE_PRESS_LINES[reason] });
      fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
      expect(on.onSettings).toHaveBeenCalledTimes(1);
      cleanup();
    }
    for (const reason of ['mic-blocked', 'mic-needs-https', 'no-mic', 'failed'] as const) {
      pill({ error: VOICE_PRESS_LINES[reason] });
      expect(names()).toEqual(['Dismiss']);
      cleanup();
    }
  });
});

describe('VoicePillHost', () => {
  it('web mode: a tab that is closed while the key is down drops what was said, though it then loses the focus', async () => {
    web = true;
    useSettings.setState({ settings: { orchestrator: { ...DEFAULT_ORCHESTRATOR_SETTINGS, enabled: true } } as never });
    const closes: unknown[] = [];
    installFallbackBridge({
      invoke: (async (command: string, input: unknown) => {
        if (command === 'voice.close') closes.push(input);
        return command === 'voice.open' ? { sessionId: 'v1' } : command === 'voice.status' ? { available: true, model: MODEL } : { ok: true };
      }) as never,
      on: () => nothing,
    } as unknown as OideBridge);
    vi.stubGlobal('AudioContext', FakeAudio);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }), enumerateDevices: async () => [] } });
    try {
      render(<VoicePillHost />);
      await act(() => vi.advanceTimersByTimeAsync(0));
      act(() => voiceIn!.push(true));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(useVoiceIn.getState().state).toBe('listening');
      act(() => {
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new Event('blur'));
      });
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(closes).toEqual([{ sessionId: 'v1', cancel: true }]);
    } finally {
      web = false;
      delete (navigator as { mediaDevices?: unknown }).mediaDevices;
      vi.unstubAllGlobals();
    }
  });

  /** The pill as App mounts it, on a bridge that answers what `voice.*` needs. */
  async function host(orchestrator: Partial<OrchestratorSettings>) {
    installFallbackBridge({ invoke: async () => Promise.reject(new Error('[unavailable]')), on: () => nothing } as unknown as OideBridge);
    useSettings.setState({ settings: { orchestrator: { ...DEFAULT_ORCHESTRATOR_SETTINGS, ...orchestrator } } as never });
    render(<VoicePillHost />);
    await act(() => vi.advanceTimersByTimeAsync(0));
  }

  it('says "Nothing was heard." for a while, also while a model downloads', async () => {
    await host({ enabled: true });
    act(() => useVoiceIn.setState({ model: DOWNLOADING, last: { text: '', sent: false } }));
    expect(screen.getByRole('status').textContent).toBe('Nothing was heard.');
    expect(screen.getByRole('status').matches(ORCHESTRATOR_UI)).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(2500));
    expect(screen.getByRole('status').textContent).toContain('Downloading');
  });

  it('why listening stopped shows with what was sent, and goes after a while', async () => {
    await host({ enabled: true });
    act(() => useVoiceIn.setState({ model: MODEL, state: 'listening', notices: ['quiet'] }));
    await act(() => vi.advanceTimersByTimeAsync(NOTICE_MS * 2));
    expect(screen.getByText(VOICE_NOTICE_LINES.quiet)).toBeTruthy();
    act(() => useVoiceIn.setState({ state: 'idle', last: { text: 'Open the board.', sent: true } }));
    expect(screen.getByText(VOICE_NOTICE_LINES.quiet)).toBeTruthy();
    expect(screen.getByText('Sent: Open the board.')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByRole('status').textContent).toBe(VOICE_NOTICE_LINES.quiet);
    await act(() => vi.advanceTimersByTimeAsync(NOTICE_MS));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('with the orchestrator off, shows only that it is off', async () => {
    await host({ enabled: false });
    act(() => useVoiceIn.setState({ error: 'The download failed.' }));
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => useVoiceIn.setState({ error: VOICE_PRESS_LINES.off }));
    expect(screen.getByRole('alert').textContent).toContain(VOICE_PRESS_LINES.off);
  });

  it('Open Settings goes to the orchestrator section and takes the line and the open panel away', async () => {
    await host({ enabled: false });
    useOrchestrator.setState({ panel: 'open' });
    act(() => useVoiceIn.setState({ error: VOICE_PRESS_LINES.off }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'orchestrator' } });
    expect(useOrchestrator.getState().panel).toBe('closed');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([true, false])('a hidden page ends the session on a touch device only (touch: %s)', async (touch) => {
    vi.stubGlobal('matchMedia', () => ({ matches: touch, addEventListener: nothing, removeEventListener: nothing }));
    const visible = vi.spyOn(document, 'visibilityState', 'get');
    try {
      await host({ enabled: true });
      const leave = vi.spyOn(voiceIn!, 'leave');
      const back = vi.spyOn(voiceIn!, 'comeBack');
      visible.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(leave).toHaveBeenCalledTimes(touch ? 1 : 0);
      visible.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(back).toHaveBeenCalledTimes(1);
    } finally {
      visible.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('above the bar of a screen', () => {
  const place = (el: HTMLElement) => el.closest('[data-orchestrator-ui]')!.className;

  it('the pill is 38 px from the bottom, plus what the screen has there', () => {
    for (const view of [{ opening: true }, { state: 'listening' }, { state: 'spotting' }, { notices: ['gap'] }] as Partial<VoiceInView>[]) {
      useVoiceIn.setState({ ...IDLE, ...view });
      render(<Pill />);
      expect(place(screen.getByRole('status'))).toContain('bottom-[calc(38px+var(--toast-lift,0px))]');
      cleanup();
    }
  });

  it('its own voice moves up with it, and an offer stays above the pill', () => {
    const quiet = { speaking: false, model: null, needsModel: false, error: null, blocked: false };
    const out = (view: object) => render(<VoiceOutPill view={{ ...quiet, ...view } as never} onStop={nothing} onDownload={nothing} onCancelDownload={nothing} onDismiss={nothing} onDismissError={nothing} onShowReply={nothing} onDismissBlocked={nothing} />);
    out({ speaking: true });
    expect(place(screen.getByRole('status'))).toContain('bottom-[calc(38px+var(--toast-lift,0px))]');
    cleanup();
    out({ blocked: true });
    expect(place(screen.getByRole('alert'))).toContain('bottom-[calc(84px+var(--toast-lift,0px))]');
  });
});

describe('voice lines on a phone', () => {
  const model = { voice: 'af_heart', label: 'Kokoro voice', bytes: 1, installed: false };
  const quiet = { speaking: false, model: null, needsModel: false, error: null, blocked: false };
  const speaker = (view: object, touch: boolean) => {
    render(<VoiceOutPill view={{ ...quiet, ...view } as never} touch={touch} onStop={nothing} onDownload={nothing} onCancelDownload={nothing} onDismiss={nothing} onDismissError={nothing} onShowReply={nothing} onDismissBlocked={nothing} />);
    const text = document.body.textContent!;
    cleanup();
    return text;
  };

  it('the lines about its own voice name no key on touch', () => {
    for (const view of [{ speaking: true }, { blocked: true }, { needsModel: true, model }, { error: 'No sound.' }]) expect(speaker(view, true)).not.toMatch(/Esc|key/);
    expect(speaker({ blocked: true }, true)).toContain('Tap this page to turn sound on for its next reply.');
    expect(speaker({ speaking: true }, false)).toContain('Esc twice stops');
    expect(speaker({ blocked: true }, false)).toContain('Click or press a key on this page');
  });

  it('what is heard wraps, and the buttons can go under it', () => {
    useVoiceIn.setState({ ...IDLE, state: 'listening', pressed: true, partial: 'Create a design for the sign-in page of the storefront' });
    render(<Pill />);
    expect(screen.getByText(/Create a design/).parentElement!.className).toContain('phone:whitespace-normal');
    expect(screen.getByRole('status').parentElement!.className).toContain('phone:flex-wrap');
  });
});
