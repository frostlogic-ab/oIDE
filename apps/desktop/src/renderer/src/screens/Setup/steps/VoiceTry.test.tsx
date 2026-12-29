// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, SetupState, applySetupUpdate, type AgentEvent, type AgentProvider, type CliInfo, type OideBridge, type OrchestratorStatus, type SetupUpdateInput, type VoiceEvent, type VoiceSetupStatus } from '@oide/protocol';
import { VoiceOutHost } from '../../../components/orchestrator/VoiceOutPill';
import { VoicePillHost } from '../../../components/orchestrator/VoicePill';
import { installFallbackBridge } from '../../../lib/bridge';
import { stubMedia } from '../../../lib/mediaTestHelper';
import { agents } from '../../../lib/mock/fixtures';
import type { MicrophoneStream } from '../../../lib/voice/microphone';
import { useShortcutStatus } from '../../../lib/voice/shortcutStatus';
import { useVoiceIn } from '../../../lib/voice/voiceIn';
import { useVoiceOut } from '../../../lib/voice/voiceOut';
import { useVoiceSetup } from '../../../lib/voice/voiceSetup';
import { useAgents } from '../../../stores/agents';
import { useAgy } from '../../../stores/agy';
import { useCli } from '../../../stores/cli';
import { useCodex } from '../../../stores/codex';
import { useOrchestrator } from '../../../stores/orchestrator';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useSetup } from '../../../stores/setup';
import { SIGN_IN_GROUP, useTerminals } from '../../../stores/terminals';
import { defaultOrchestratorModel } from '../../Settings/orchestratorModels';
import SetupScreen from '../index';
import { useVoiceSwitch } from './voiceSwitch';
import { replyTo } from './VoiceTry';

/** Setup's Voice step once voice is ready, with the real voice controller, pills and thread, against a small main and a fake microphone. */

let web = false;
vi.mock('../../../lib/web/bridge', async (original) => ({ ...(await original<typeof import('../../../lib/web/bridge')>()), isWebMode: () => web }));

const mic: MicrophoneStream = { onAudio: () => () => undefined, onEnded: () => () => undefined, level: 0.2, close: () => undefined } as unknown as MicrophoneStream;
let microphone: () => Promise<MicrophoneStream>;
vi.mock('../../../lib/voice/microphone', async (original) => ({ ...(await original<typeof import('../../../lib/voice/microphone')>()), openMicrophone: () => microphone(), listMicrophones: async () => [], prepareAudio: () => undefined }));

const ORCH = 'orch-1';
const ASK = 'What can you do for me?';
const ANSWER = 'I start agents, open designs and move cards for you.';
const model = { model: 'whisper-base' as const, label: 'Whisper base', bytes: 161_000_000, installed: true };
const voiceReady = { available: true, offer: false, stt: model, tts: { model: 'kokoro-v1', label: 'Kokoro voice', bytes: 155_000_000, installed: true }, bytes: 0, ready: false } as unknown as VoiceSetupStatus;

const listeners = new Map<string, Set<(e: never) => void>>();
let sessions = 0;
let earlier: AgentEvent[] = [];
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  switch (command) {
    case 'settings.update': {
      const { orchestrator: patch } = (input as { patch: { orchestrator: Record<string, unknown> } }).patch;
      const now = useSettings.getState().settings!;
      return Settings.parse({ ...now, orchestrator: { ...now.orchestrator, ...patch } });
    }
    case 'setup.update':
      return applySetupUpdate(useSetup.getState().state!, input as SetupUpdateInput);
    case 'orchestrator.status':
    case 'orchestrator.start':
      return useOrchestrator.getState().status;
    case 'orchestrator.thread':
      return { events: earlier };
    case 'voiceSetup.status':
    case 'voiceSetup.dismiss':
      return voiceReady;
    case 'voice.status':
      return { available: true, model };
    case 'voice.open':
      return { sessionId: `v${++sessions}` };
    default:
      return { ok: true };
  }
});
const emit = (event: string, e: unknown) => act(async () => listeners.get(event)?.forEach((cb) => cb(e as never)));
const voiceEvent = (e: VoiceEvent) => emit('voice.event', e);

const status = (state: OrchestratorStatus['state'], more: Partial<OrchestratorStatus> = {}): OrchestratorStatus => ({ state, agentId: ORCH, voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': true, 'gemini-live': false }, ...more });
const orchestrator = (state: OrchestratorStatus['state'], more?: Partial<OrchestratorStatus>) => act(async () => useOrchestrator.getState().setStatus(status(state, more)));
const cli = (signedIn: CliInfo['signedIn'], found = true) => ({ info: { found, signedIn, inTestedRange: true, features: {} } as unknown as CliInfo, detected: true });
const settings = (prefs: Record<string, unknown> = {}) => useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {}, orchestrator: { enabled: true, ...prefs } }) });
const runsOn = (provider: AgentProvider) => useAgents.setState({ byId: { [ORCH]: { ...agents[0]!, id: ORCH, kind: 'orchestrator', provider } }, order: [ORCH], events: {} });

let seq = 0;
const event = (type: 'user-text' | 'assistant-text', text: string): AgentEvent => ({ agentId: ORCH, seq: ++seq, ts: 1_000 + seq, type, text }) as unknown as AgentEvent;
/** Its agent says or hears something, as main's events bring it. */
const thread = (...events: AgentEvent[]) => act(async () => useAgents.setState((s) => ({ events: { ...s.events, [ORCH]: [...(s.events[ORCH] ?? []), ...events] } })));

beforeEach(() => {
  web = false;
  sessions = 0;
  seq = 0;
  earlier = [];
  microphone = async () => mic;
  invoke.mockClear();
  listeners.clear();
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((name: string, cb: (e: never) => void) => {
      const all = listeners.get(name) ?? new Set();
      listeners.set(name, all.add(cb));
      return () => void all.delete(cb);
    }) as unknown as OideBridge['on'],
    platform: 'linux',
  });
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: {} }));
  settings();
  runsOn('claude');
  useSetup.setState({ state: SetupState.parse({ origin: 'fresh', tabShown: true }) });
  useCli.setState(cli('unknown'));
  useCodex.setState(cli('unknown', false));
  useAgy.setState(cli('unknown', false));
  useProjects.setState({ list: [], loaded: true });
  useOrchestrator.setState({ status: status('idle'), voice: null, level: 0, confirms: [], panel: 'closed' });
  useVoiceIn.setState(useVoiceIn.getInitialState(), true);
  useVoiceOut.setState(useVoiceOut.getInitialState(), true);
  useVoiceSetup.setState({ status: voiceReady });
  useVoiceSwitch.setState({ busy: false, failed: null, turnedOn: false, choosing: null });
  useShortcutStatus.setState({ status: null });
  useTerminals.setState({ sessions: {}, groups: {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function show() {
  useRouter.setState({ route: { screen: 'setup', params: { step: 'voice' } }, back: [], forward: [] });
  render(
    <>
      <SetupScreen />
      <VoicePillHost />
      <VoiceOutHost />
    </>,
  );
  await act(async () => undefined);
}
const circle = () => screen.getByRole('button', { name: /to the orchestrator$|^Stop and send$/ });
const card = () => screen.getByRole('region', { name: 'Try it' });
const state = () => within(card()).getByRole('status').textContent;
const said = () => card().querySelector('[data-said]')?.textContent;
const reply = () => card().querySelector('[data-reply]')?.textContent;
const pill = () => screen.queryByRole('status', { name: 'Voice' });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, input]) => input);
const down = () => act(async () => void fireEvent.pointerDown(circle(), { button: 0 }));
const up = () => act(async () => void fireEvent.pointerUp(circle()));

/** The person holds the circle, says `ASK`, and it is answered. */
async function talk() {
  await down();
  await voiceEvent({ kind: 'partial', text: 'What can you' } as VoiceEvent);
  await up();
  await voiceEvent({ kind: 'final', sessionId: `v${sessions}`, text: ASK, sent: true } as VoiceEvent);
  await voiceEvent({ kind: 'state', sessionId: `v${sessions}`, state: 'idle' } as VoiceEvent);
  await orchestrator('working');
  await thread(event('user-text', ASK), event('assistant-text', ANSWER));
  await orchestrator('idle');
}

describe('holding the circle', () => {
  it('listens at once by pointer, and sends when let go', async () => {
    await show();
    await down();
    expect(calls('voice.open')).toEqual([{ trigger: 'push' }]);
    expect(state()).toBe('Listening…Let go to send.');
    await up();
    expect(calls('voice.close')).toEqual([{ sessionId: 'v1', cancel: false }]);
    // The click that follows the hold starts nothing.
    await act(async () => void fireEvent.click(circle()));
    expect(calls('voice.open')).toHaveLength(1);
    expect(useOrchestrator.getState().panel).toBe('closed');
  });

  it.each([
    ['Space', ' '],
    ['Enter', 'Enter'],
  ])('works with %s held', async (_name, key) => {
    await show();
    await act(async () => void fireEvent.keyDown(circle(), { key }));
    await act(async () => void fireEvent.keyDown(circle(), { key, repeat: true }));
    expect(calls('voice.open')).toHaveLength(1);
    expect(state()).toContain('Listening…');
    await act(async () => void fireEvent.keyUp(circle(), { key }));
    expect(calls('voice.close')).toEqual([{ sessionId: 'v1', cancel: false }]);
  });

  it('by touch a tap starts it and a tap sends', async () => {
    stubMedia({ phone: true, touch: true });
    await show();
    expect(state()).toBe('Tap the circle and talkTap it again to send.');
    await down();
    expect(calls('voice.open')).toEqual([]);
    await up();
    await act(async () => void fireEvent.click(circle()));
    expect(calls('voice.open')).toEqual([{ trigger: 'toggle' }]);
    expect(state()).toContain('Tap the circle to send');
    expect(circle().getAttribute('aria-label')).toBe('Stop and send');
    await act(async () => void fireEvent.click(circle()));
    expect(calls('voice.close')).toEqual([{ sessionId: 'v1', cancel: false }]);
  });

  it('leaving the page while it is held stops listening', async () => {
    await show();
    await down();
    expect(useVoiceIn.getState().state).toBe('listening');
    await click('Continue');
    expect(screen.queryByRole('region', { name: 'Try it' })).toBeNull();
    expect(calls('voice.close')).toEqual([{ sessionId: 'v1', cancel: false }]);
    expect(useVoiceIn.getState().state).not.toBe('listening');
  });
});

describe('what it shows', () => {
  it('the four states: ready, listening, thinking, speaking', async () => {
    await show();
    expect(within(card()).getByRole('status').getAttribute('aria-live')).toBe('polite');
    expect(state()).toBe('Hold Ctrl Space and talkOr hold the circle. Let go to send.');
    expect(screen.getByText('Try: “What can you do for me?”')).toBeTruthy();
    await down();
    expect(state()).toBe('Listening…Let go to send.');
    await up();
    expect(state()).toBe('Working it out…One moment.');
    await voiceEvent({ kind: 'final', sessionId: 'v1', text: ASK, sent: true } as VoiceEvent);
    await voiceEvent({ kind: 'state', sessionId: 'v1', state: 'idle' } as VoiceEvent);
    await orchestrator('working');
    expect(state()).toBe('Working it out…One moment.');
    await orchestrator('idle');
    await act(async () => useOrchestrator.getState().setVoice('speaking', 0.5));
    expect(state()).toBe('SpeakingEsc twice stops it.');
  });

  it('keeps what was said and the reply after the pill has let them go', async () => {
    earlier = [event('user-text', ASK), event('assistant-text', 'An answer from last week.')];
    await show();
    expect(said()).toBeUndefined();
    vi.useFakeTimers();
    await down();
    await voiceEvent({ kind: 'partial', text: 'What can you' } as VoiceEvent);
    expect(said()).toBe('You: What can you');
    await up();
    await voiceEvent({ kind: 'final', sessionId: 'v1', text: ASK, sent: true } as VoiceEvent);
    await voiceEvent({ kind: 'state', sessionId: 'v1', state: 'idle' } as VoiceEvent);
    expect(said()).toBe(`You: ${ASK}`);
    // The same question was answered before: that answer is not this one.
    expect(reply()).toBeUndefined();
    await thread(event('user-text', ASK), event('assistant-text', ANSWER));
    await act(async () => void vi.advanceTimersByTime(5_000));
    expect(useVoiceIn.getState().last).toBeNull();
    expect(said()).toBe(`You: ${ASK}`);
    expect(reply()).toBe(`Orchestrator: ${ANSWER}`);
  });

  it('says that nothing was heard', async () => {
    await show();
    await down();
    await up();
    await voiceEvent({ kind: 'final', sessionId: 'v1', text: '', sent: false } as VoiceEvent);
    await voiceEvent({ kind: 'state', sessionId: 'v1', state: 'idle' } as VoiceEvent);
    expect(screen.getByText('Nothing was heard. Try again.')).toBeTruthy();
  });

  it('the pill does not say it a second time, and does again on another page', async () => {
    await show();
    await down();
    await voiceEvent({ kind: 'partial', text: 'What can you' } as VoiceEvent);
    expect(pill()).toBeNull();
    await up();
    await voiceEvent({ kind: 'final', sessionId: 'v1', text: ASK, sent: true } as VoiceEvent);
    await voiceEvent({ kind: 'state', sessionId: 'v1', state: 'idle' } as VoiceEvent);
    expect(pill()).toBeNull();
    expect(screen.getAllByText(ASK)).toHaveLength(1);
    await click('Continue');
    expect(pill()?.textContent).toContain(`Sent: ${ASK}`);
  });

  it('an error the page has no words for still shows in the pill', async () => {
    microphone = async () => Promise.reject(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' }));
    await show();
    await down();
    expect(screen.getByRole('alert').textContent).toContain('No microphone was found.');
    expect(circle()).toBeTruthy();
  });

  it('a cloud voice has the same circle and no wake word', async () => {
    settings({ voiceMode: 'openai-realtime' });
    await show();
    expect(circle()).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Wake word' })).toBeNull();
    expect(screen.getByText('Push to talk')).toBeTruthy();
  });
});

describe('its CLI', () => {
  it.each([
    ['claude', useCli, 'Claude Code'],
    ['codex', useCodex, 'Codex'],
  ] as const)('%s signed in is said once it answered', async (provider, store, name) => {
    runsOn(provider);
    await show();
    const line = `${name} is signed in: the orchestrator just ran on it.`;
    await act(async () => store.setState(cli('yes')));
    expect(screen.queryByText(line)).toBeNull();
    await talk();
    expect(screen.getByText(line)).toBeTruthy();
  });

  it('says nothing about a sign-in the CLI has not reported', async () => {
    await show();
    await talk();
    expect(reply()).toContain(ANSWER);
    expect(screen.queryByText(/is signed in/)).toBeNull();
  });
});

describe('when it stopped', () => {
  const stopped = async (more: Partial<OrchestratorStatus>) => {
    await show();
    await talk();
    invoke.mockClear();
    await orchestrator('error', more);
    // What was said stays, and nothing starts it again by itself.
    expect(said()).toContain(ASK);
    expect(state()).toContain('It stopped');
    expect(calls('orchestrator.start')).toEqual([]);
    return within(card()).getByRole('alert').textContent;
  };

  it('signed out: Sign in opens the CLI’s own sign-in', async () => {
    expect(await stopped({ stopKind: 'signed-out' })).toContain('The Claude Code CLI is signed out.');
    await click('Sign in');
    const { groups, sessions: open } = useTerminals.getState();
    expect(open[groups[SIGN_IN_GROUP]!.active!]).toMatchObject({ kind: 'signin', title: 'Claude Code' });
  });

  it('a missing CLI: Add an agent opens that step', async () => {
    expect(await stopped({ stopKind: 'cli-missing' })).toContain('The Claude Code CLI was not found.');
    await click('Add an agent');
    expect(useRouter.getState().route).toEqual({ screen: 'setup', params: { step: 'agents' } });
  });

  it.each([
    ['cli-missing', cli('unknown', false), 'The Claude Code CLI was not found. The orchestrator can run on Codex.'],
    ['signed-out', cli('no'), 'The Claude Code CLI is signed out. Sign in, or start the orchestrator on Codex.'],
  ] as const)('%s, and they come back with another CLI: it starts on that one', async (stopKind, claude, text) => {
    useCli.setState(claude);
    useOrchestrator.setState({ status: status('error', { stopKind }) });
    await show();
    expect(button('Start again')).toBeTruthy();
    await act(async () => useCodex.setState(cli('yes')));
    expect(within(card()).getByRole('alert').textContent).toBe(text);
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
    invoke.mockClear();
    await click('Start on Codex');
    const changed = invoke.mock.calls.filter(([c]) => c === 'settings.update' || c === 'orchestrator.start');
    expect(changed).toEqual([['settings.update', { patch: { orchestrator: { provider: 'codex', model: defaultOrchestratorModel('codex'), enabled: true } } }], ['orchestrator.start', undefined]]);
  });

  it('going over to another CLI keeps what was said on the page', async () => {
    await stopped({ stopKind: 'signed-out' });
    await act(async () => {
      useCli.setState(cli('no'));
      useCodex.setState(cli('yes'));
    });
    await click('Start on Codex');
    await orchestrator('idle');
    expect(said()).toContain(ASK);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a plan limit: when it resets', async () => {
    expect(await stopped({ stopKind: 'plan-limit', limitResetAt: Date.now() + 3_600_000 })).toMatch(/^Your plan's limit is reached\. It resets at \d/);
  });

  it('an error: its reason, and Start again only when pressed', async () => {
    expect(await stopped({ stopKind: 'error', error: 'exited with code 1' })).toBe('It stopped: exited with code 1');
    await click('Start again');
    expect(calls('orchestrator.start')).toHaveLength(1);
  });
});

describe('a refused microphone', () => {
  beforeEach(() => {
    microphone = async () => Promise.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }));
  });

  it('says so once, and Try again asks again', async () => {
    await show();
    act(() => circle().focus());
    await down();
    expect(useVoiceIn.getState().failure).toBe('mic-blocked');
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.textContent).toContain('oIDE may not use the microphone.Allow it in your system settings');
    expect(document.activeElement).toBe(button('Try again'));
    await click('Try again');
    expect(screen.getByRole('alert').textContent).toContain('oIDE may not use the microphone.');
    microphone = async () => mic;
    await click('Try again');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(state()).toBe('Listening…Stop talking to send.');
    expect(document.activeElement).toBe(circle());
  });

  it('a key still held from the circle does not press Try again', async () => {
    await show();
    act(() => circle().focus());
    await act(async () => void fireEvent.keyDown(circle(), { key: 'Enter' }));
    expect(document.activeElement).toBe(button('Try again'));
    // False: the browser makes no click of it.
    expect(fireEvent.keyDown(button('Try again'), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button('Try again'), { key: 'Enter' })).toBe(true);
  });

  it('Type for now goes over to typing', async () => {
    await show();
    await down();
    await click('Type for now');
    expect(calls('setup.update')).toEqual([{ voice: 'type' }]);
    expect((screen.getByRole('radio', { name: 'I’d rather type' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('in a browser it names the site settings', async () => {
    web = true;
    await show();
    await down();
    expect(screen.getByRole('alert').textContent).toContain('for this site in your browser’s site settings');
  });
});

describe('the keys', () => {
  it('shows the ones that are set, and Change sets others', async () => {
    settings({ pushToTalk: 'Alt+T' });
    await show();
    expect(state()).toContain('Hold Alt T and talk');
    await click('Change shortcut for Push to talk');
    fireEvent.keyDown(screen.getByTestId('record-push-to-talk'), { key: 'j', ctrlKey: true });
    await click('Save');
    expect(state()).toContain('Hold Ctrl J and talk');
  });

  it('warns when another app holds them', async () => {
    useShortcutStatus.setState({ status: { combo: 'Ctrl+Space', state: 'taken' } });
    await show();
    expect(screen.getByText(/Ctrl Space is used by another app/)).toBeTruthy();
  });

  it('turns the wake word on', async () => {
    await show();
    await act(async () => void fireEvent.click(screen.getByRole('switch', { name: 'Wake word' })));
    expect(calls('settings.update')).toEqual([{ patch: { orchestrator: { wakeWord: true } } }]);
  });
});

describe('in web mode', () => {
  beforeEach(() => {
    web = true;
  });

  it('says that the keys need the page’s focus, and nothing of other apps', async () => {
    await show();
    expect(state()).toContain('The keys work while this page has the focus.');
    expect(document.body.textContent).not.toContain('From another app');
  });

  it('says once that the browser blocks the sound', async () => {
    await show();
    await act(async () => useVoiceOut.setState({ blocked: true }));
    expect(screen.getAllByText(/Your browser blocked the orchestrator’s voice/)).toHaveLength(1);
  });
});

describe('replyTo', () => {
  const line = (key: string, kind: 'person' | 'reply', text: string) => ({ key, at: 0, kind, text });
  const lines = [line('1', 'person', 'Hi'), line('2', 'reply', 'Old'), line('3', 'person', 'open the board'), line('4', 'reply', 'One'), line('5', 'reply', 'Two'), line('6', 'person', 'Next'), line('7', 'reply', 'Later')];

  it('is what follows their words, up to their next line', () => {
    expect(replyTo('open the board', '2', lines)).toBe('One\n\nTwo');
  });
  it('takes a request in other words only when it is new', () => {
    expect(replyTo('please open it', '2', lines)).toBe('One\n\nTwo');
    expect(replyTo('please open it', undefined, lines)).toBeNull();
    expect(replyTo('Hi', '7', lines)).toBeNull();
  });
});
