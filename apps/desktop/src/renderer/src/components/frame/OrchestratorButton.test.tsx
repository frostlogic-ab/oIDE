// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { floatToPcm16, type AgentEvent, type OideBridge, type OrchestratorStatus, type VoiceSetupStatus } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { agents } from '../../lib/mock/fixtures';
import { SCREENS } from '../../screens/registry';
import { useAgents } from '../../stores/agents';
import { useOrchestrator, type OrchestratorLook } from '../../stores/orchestrator';
import { useRouter, type ScreenId } from '../../stores/router';
import { ApprovalPill } from '../orchestrator/ApprovalPill';
import { OrchestratorPanel } from '../orchestrator/OrchestratorPanel';
import { VoiceOutHost } from '../orchestrator/VoiceOutPill';
import { VoicePillHost } from '../orchestrator/VoicePill';
import { useVoiceSetup } from '../../lib/voice/voiceSetup';
import { useVoiceIn, voiceIn } from '../../lib/voice/voiceIn';
import { connectVoiceOut, type AudioOut } from '../../lib/voice/voiceOut';
import { AppFrame } from './AppFrame';
import { Header } from './Header';
import { OrchestratorButton, PUSH_TO_TALK_HOLD_MS } from './OrchestratorButton';

/** Web mode (ADR 0025), switched per test. */
const web = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/web/bridge', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/web/bridge')>()), isWebMode: () => web.on }));

const ORCH = 'orch-1';

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  if (command === 'orchestrator.send' || command === 'orchestrator.interrupt' || command === 'voiceOut.played') return { ok: true };
  if (command === 'orchestrator.status') return status('starting');
  if (command === 'orchestrator.thread') return { events: [] };
  throw new Error(`[not_implemented] ${command}`);
});
/** What main pushes, by event name (the voice hosts listen). */
const listeners = new Map<string, (e: unknown) => void>();
const on = (name: string, cb: (e: unknown) => void) => {
  listeners.set(name, cb);
  return () => void listeners.delete(name);
};
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: on as unknown as OideBridge['on'], platform: 'win32' });

function status(state: OrchestratorStatus['state'], agentId?: string): OrchestratorStatus {
  return {
    state,
    ...(agentId ? { agentId } : {}),
    voiceMode: 'local',
    presentation: 'drive',
    realtimeKeys: { 'openai-realtime': false, 'gemini-live': false },
  };
}

let seq = 0;
function ev<T extends AgentEvent['type']>(type: T, fields: Omit<Extract<AgentEvent, { type: T }>, 'agentId' | 'seq' | 'ts' | 'type'>): AgentEvent {
  return { agentId: ORCH, seq: seq++, ts: 0, type, ...fields } as unknown as AgentEvent;
}

function seedOrchestrator(events: AgentEvent[]) {
  const a = { ...structuredClone(agents[0]!), id: ORCH, title: 'Orchestrator', kind: 'orchestrator' as const };
  useAgents.setState({ byId: { [ORCH]: a }, order: [ORCH], events: { [ORCH]: events }, loaded: true });
}

function button(): HTMLElement {
  return screen.getByRole('button', { name: /^orchestrator,/i });
}

beforeEach(() => {
  invoke.mockClear();
  web.on = false;
  useVoiceSetup.setState({ status: null });
  seq = 0;
  useOrchestrator.setState({ status: status('off'), panel: 'closed', voice: null, level: 0, confirms: [], drove: false, nextPresentation: null, draft: '', sendingDraft: false });
  useAgents.setState({ byId: {}, order: [], events: {}, loaded: true });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Orchestrator top bar button', () => {
  it('is in the header on every screen', () => {
    for (const id of Object.keys(SCREENS) as ScreenId[]) {
      render(<Header def={SCREENS[id]} />);
      const header = document.querySelector('header')!;
      expect(within(header).getByRole('button', { name: /^orchestrator,/i }), id).toBeTruthy();
      cleanup();
    }
  });

  const looks: Array<[OrchestratorLook, Partial<ReturnType<typeof useOrchestrator.getState>>]> = [
    ['off', {}],
    ['idle', { status: status('idle') }],
    ['listening', { status: status('idle'), voice: 'listening', level: 0.5 }],
    ['thinking', { status: status('working') }],
    ['speaking', { status: status('idle'), voice: 'speaking' }],
    ['driving', { status: status('working'), drove: true }],
    ['paused', { status: status('paused') }],
    ['confirm', { status: status('working'), confirms: ['c1'] }],
    ['error', { status: status('error') }],
  ];
  it.each(looks)('renders the %s state', (look, state) => {
    useOrchestrator.setState(state);
    render(<OrchestratorButton />);
    const b = button();
    expect(b.dataset.look).toBe(look);
    // The circle alone: no visible text, so its name says the state.
    expect(b.textContent).toBe('');
    expect(b.getAttribute('aria-label')).toMatch(/^Orchestrator, \S/);
    expect(within(b).getByTestId('orchestrator-orb')).toBeTruthy();
    const badge = screen.queryByTestId('orchestrator-badge');
    expect(badge?.className.match(/bg-(warn|bad)/)?.[0]).toBe(look === 'confirm' ? 'bg-warn' : look === 'error' ? 'bg-bad' : undefined);
    const ring = screen.queryByTestId('orchestrator-ring');
    expect(ring?.className.match(/border-(ok|dashed)/)?.[0]).toBe(look === 'driving' ? 'border-ok' : look === 'paused' ? 'border-dashed' : undefined);
  });

  it("a plan limit is named in the label and the tooltip, never as an error; an error still is one", async () => {
    useOrchestrator.setState({ status: { ...status('error'), stopKind: 'plan-limit' } });
    render(<OrchestratorButton />);
    expect(button().getAttribute('aria-label')).toBe("Orchestrator, stopped by your plan's limit");
    fireEvent.focus(button());
    const tip = (await screen.findByRole('tooltip')).textContent;
    expect(tip).toContain("Orchestrator (stopped by your plan's limit).");
    expect(tip).not.toMatch(/error/);
    act(() => useOrchestrator.setState({ status: { ...status('error'), stopKind: 'error' } }));
    expect(button().getAttribute('aria-label')).toBe('Orchestrator, stopped after an error');
  });

  it('gives the microphone level to the circle and keeps its own size', () => {
    useOrchestrator.setState({ status: status('idle'), voice: 'listening', level: 1 });
    render(<OrchestratorButton />);
    expect(screen.getByTestId('orchestrator-orb').style.getPropertyValue('--orb-scale')).toBe('1.25');
    expect(button().className).toContain('size-[30px]');
    expect(button().getAttribute('style')).toBeNull();
  });

  const pcm = btoa(String.fromCharCode(...floatToPcm16(new Float32Array(24_000).fill(0.1))));
  it.each([
    ['this computer', VoiceOutHost, 'voiceOut.event', { kind: 'audio', id: 's1', pcm, sampleRate: 24_000, last: true }],
    ['the cloud', VoicePillHost, 'realtime.event', { kind: 'audio', pcm, rate: 24_000 }],
  ])('follows the voice of %s while it speaks, but never over the listening look', (_from, Host, event, audio) => {
    vi.useFakeTimers();
    const clock = { now: 0 };
    vi.stubGlobal(
      'AudioContext',
      class {
        state = 'running';
        destination = {};
        get currentTime() {
          return clock.now;
        }
        resume = async () => undefined;
        createBuffer = (_channels: number, length: number, rate: number) => ({ duration: length / rate, copyToChannel: () => undefined, getChannelData: () => new Float32Array(length) });
        createBufferSource = () => ({ connect: () => undefined, start: () => undefined, stop: () => undefined });
      },
    );
    const run = () =>
      act(() => {
        clock.now += 0.2;
        vi.advanceTimersByTime(200);
      });
    useOrchestrator.setState({ status: status('idle') });
    render(
      <>
        <OrchestratorButton />
        <Host />
      </>,
    );
    const scale = () => Number(screen.getByTestId('orchestrator-orb').style.getPropertyValue('--orb-scale'));
    act(() => listeners.get(event)!(audio));
    expect(button().dataset.look).toBe('speaking');
    expect(scale()).toBe(1);
    run();
    expect(scale()).toBeGreaterThan(1.1);
    // The person talks while it still plays: levels keep coming, and change nothing.
    act(() => useOrchestrator.getState().setVoice('listening', 0.2));
    run();
    expect(useOrchestrator.getState()).toMatchObject({ voice: 'listening', level: 0.2 });
    expect(button().dataset.look).toBe('listening');
  });

  it('shows a permission prompt as waiting for confirmation, and a ui.open during a turn as driving', () => {
    useOrchestrator.setState({ status: status('needs-you') });
    render(<OrchestratorButton />);
    expect(button().dataset.look).toBe('confirm');
    act(() => useOrchestrator.getState().apply({ kind: 'status', status: status('working') }));
    expect(button().dataset.look).toBe('thinking');
    act(() => useOrchestrator.getState().noteUiOpen());
    expect(button().dataset.look).toBe('driving');
    act(() => useOrchestrator.getState().apply({ kind: 'status', status: status('idle') }));
    expect(button().dataset.look).toBe('idle');
  });

  /** The tooltip's text, shown on focus. */
  const tooltip = async () => {
    fireEvent.focus(button());
    return (await screen.findByRole('tooltip')).textContent;
  };

  it('names the push-to-talk shortcut in its tooltip', async () => {
    render(<OrchestratorButton />);
    expect(button().getAttribute('aria-keyshortcuts')).toBe('Ctrl+Space');
    expect(await tooltip()).toContain('Click for its chat; hold to talk, or hold Ctrl+Space.');
  });

  describe('in web mode', () => {
    beforeEach(() => {
      web.on = true;
    });
    const voiceSetup = (available: boolean) => act(() => useVoiceSetup.setState({ status: { available } as VoiceSetupStatus }));

    it('with voice reported unavailable, it opens its panel, offers no push to talk, and a hold is a click', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      render(<Header def={SCREENS.wall} />);
      voiceSetup(false);
      expect(button().hasAttribute('aria-keyshortcuts')).toBe(false);
      fireEvent.pointerDown(button(), { button: 0 });
      act(() => vi.advanceTimersByTime(PUSH_TO_TALK_HOLD_MS + 10));
      expect(useOrchestrator.getState().voice).toBeNull();
      fireEvent.pointerUp(button());
      fireEvent.click(button());
      expect(screen.getByRole('dialog', { name: 'Orchestrator' })).toBeTruthy();
      fireEvent.click(button());
      vi.useRealTimers();
      const tip = await tooltip();
      expect(tip).toContain('Click for its chat.');
      expect(tip).not.toMatch(/talk/);
    });

    it.each([
      ['before the voice status is here', () => undefined],
      ['with voice reported available', () => voiceSetup(true)],
    ])('%s, holding it is push to talk', (_when, report) => {
      vi.useFakeTimers();
      render(<OrchestratorButton />);
      report();
      expect(button().getAttribute('aria-keyshortcuts')).toBe('Ctrl+Space');
      fireEvent.pointerDown(button(), { button: 0 });
      act(() => vi.advanceTimersByTime(PUSH_TO_TALK_HOLD_MS + 10));
      expect(useOrchestrator.getState().voice).toBe('listening');
      fireEvent.pointerUp(button());
    });
  });

  it('opens its panel on a click, and closes it on a second click', () => {
    render(<OrchestratorButton />);
    fireEvent.click(button());
    expect(screen.getByRole('dialog', { name: 'Orchestrator' })).toBeTruthy();
    expect(button().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button());
    expect(screen.queryByRole('dialog', { name: 'Orchestrator' })).toBeNull();
  });

  it("a press on the countdown pill keeps the panel open: closing it would move the pill away under the pointer", () => {
    render(
      <>
        <OrchestratorButton />
        <ApprovalPill label="Delete an artifact" seconds={5} onCancel={() => undefined} onNow={() => undefined} />
        <p>Elsewhere</p>
      </>,
    );
    fireEvent.click(button());
    const pill = screen.getByRole('group', { name: 'Confirm: Delete an artifact' });
    const right = pill.style.right;
    fireEvent.pointerDown(within(pill).getByRole('button', { name: /Cancel/ }));
    expect(useOrchestrator.getState().panel).toBe('open');
    expect(pill.style.right).toBe(right);
    fireEvent.pointerDown(screen.getByText('Elsewhere'));
    expect(useOrchestrator.getState().panel).toBe('closed');
  });

  it('is push-to-talk while held, and a hold does not open the panel', () => {
    vi.useFakeTimers();
    render(<OrchestratorButton />);
    fireEvent.pointerDown(button(), { button: 0 });
    act(() => vi.advanceTimersByTime(PUSH_TO_TALK_HOLD_MS + 10));
    expect(useOrchestrator.getState().voice).toBe('listening');
    expect(button().dataset.look).toBe('listening');
    fireEvent.pointerUp(button());
    fireEvent.click(button());
    expect(useOrchestrator.getState().voice).toBeNull();
    expect(useOrchestrator.getState().panel).toBe('closed');
  });

  it('pins the panel as a sidebar and unpins it', () => {
    render(<OrchestratorButton />);
    fireEvent.click(button());
    fireEvent.click(screen.getByRole('button', { name: 'Pin as a sidebar' }));
    expect(useOrchestrator.getState().panel).toBe('pinned');
    cleanup();
    render(<OrchestratorPanel variant="sidebar" />);
    expect(screen.getByRole('complementary', { name: 'Orchestrator' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unpin the orchestrator sidebar' }));
    expect(useOrchestrator.getState().panel).toBe('open');
  });
});

describe('The microphone button in the top bar', () => {
  const touch = (on: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: on, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const IDLE = { state: 'idle', opening: false, pressed: false } as const;
  beforeEach(() => useVoiceIn.setState(IDLE));
  afterEach(() => useVoiceIn.setState(IDLE));

  it('is on every screen on a touch device, and on no screen without touch', () => {
    for (const on of [true, false]) {
      touch(on);
      for (const id of Object.keys(SCREENS) as ScreenId[]) {
        render(<Header def={SCREENS[id]} />);
        expect(screen.queryAllByRole('button', { name: 'Talk to the orchestrator' }), id).toHaveLength(on ? 1 : 0);
        cleanup();
      }
    }
  });

  it('is not there where voice is not available', () => {
    touch(true);
    useVoiceSetup.setState({ status: { available: false } as VoiceSetupStatus });
    render(<Header def={SCREENS.wall} />);
    expect(screen.queryByRole('button', { name: 'Talk to the orchestrator' })).toBeNull();
  });

  it('is a filled Stop while a press is heard, and not for the wake word', () => {
    touch(true);
    render(<Header def={SCREENS.wall} />);
    const icon = screen.getByRole('button', { name: 'Talk to the orchestrator' }).innerHTML;
    act(() => useVoiceIn.setState({ state: 'listening' }));
    expect(screen.getByRole('button', { name: 'Talk to the orchestrator' })).toBeTruthy();
    act(() => useVoiceIn.setState({ opening: true, pressed: true, state: 'idle' }));
    expect(screen.getByRole('button', { name: 'Stop opening the microphone' })).toBeTruthy();
    act(() => useVoiceIn.setState({ opening: false, state: 'listening' }));
    const stop = screen.getByRole('button', { name: 'Stop and send' });
    expect(stop.innerHTML).not.toBe(icon);
    expect(stop.innerHTML).toContain('bg-accent');
    // Sent: it can be pressed for the next request.
    act(() => useVoiceIn.setState({ state: 'transcribing' }));
    expect(screen.getByRole('button', { name: 'Talk to the orchestrator' })).toBeTruthy();
  });

  it('a tap starts to listen at once, and leaves the open panel open', () => {
    touch(true);
    render(
      <>
        <Header def={SCREENS.wall} />
        <VoicePillHost />
      </>,
    );
    const tap = vi.spyOn(voiceIn!, 'tap').mockImplementation(() => undefined);
    fireEvent.click(button());
    const mic = within(document.querySelector('header')!).getAllByRole('button', { name: 'Talk to the orchestrator' }).at(-1)!;
    fireEvent.pointerDown(mic, { button: 0 });
    fireEvent.click(mic);
    expect(tap).toHaveBeenCalledTimes(1);
    expect(useOrchestrator.getState().panel).toBe('open');
  });
});

describe('A half-written message', () => {
  const DRAFT = 'Ask the design agent about\nthe zebra-striped header';
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the orchestrator' });
  const type = (text: string) => fireEvent.change(box(), { target: { value: text } });

  it('is there again after a click outside closed the panel, with the cursor at its end', () => {
    render(
      <>
        <OrchestratorButton />
        <p>Elsewhere</p>
      </>,
    );
    fireEvent.click(button());
    type(DRAFT);
    fireEvent.pointerDown(screen.getByText('Elsewhere'));
    expect(screen.queryByRole('dialog', { name: 'Orchestrator' })).toBeNull();
    fireEvent.click(button());
    expect(box().value).toBe(DRAFT);
    expect(document.activeElement).toBe(box());
    expect([box().selectionStart, box().selectionEnd]).toEqual([DRAFT.length, DRAFT.length]);
    expect(box().scrollTop).toBe(0);
  });

  it('stays through pinning, changing screens and unpinning', async () => {
    render(<AppFrame />);
    fireEvent.click(button());
    type(DRAFT);
    fireEvent.click(screen.getByRole('button', { name: 'Pin as a sidebar' }));
    expect(screen.getByRole('complementary', { name: 'Orchestrator' }).contains(box())).toBe(true);
    expect(box().value).toBe(DRAFT);
    expect(box().selectionStart).toBe(DRAFT.length);
    for (const screenId of ['settings', 'wall'] as const) {
      await act(async () => useRouter.setState({ route: { screen: screenId, params: {} } }));
      expect(document.querySelector('[data-screen]')).toHaveProperty('dataset.screen', screenId);
      expect(box().value).toBe(DRAFT);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Unpin the orchestrator sidebar' }));
    expect(screen.getByRole('dialog', { name: 'Orchestrator' }).contains(box())).toBe(true);
    expect(box().value).toBe(DRAFT);
  });

  it('stays in memory: not stored, not logged, and no command carries it', () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    render(<OrchestratorButton />);
    fireEvent.click(button());
    type(DRAFT);
    fireEvent.click(screen.getByRole('button', { name: 'Pin as a sidebar' }));
    act(() => useOrchestrator.getState().closePanel());
    expect(useOrchestrator.getState().draft).toBe(DRAFT);
    const seen = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, invoke.mock.calls, logs.map((l) => l.mock.calls)]);
    logs.forEach((l) => l.mockRestore());
    expect(seen).not.toContain('zebra-striped');
  });
});

describe('Orchestrator panel', () => {
  it('starts the orchestrator with the first typed message when it is off', async () => {
    render(<OrchestratorPanel variant="popover" />);
    const box = screen.getByRole('textbox', { name: 'Message the orchestrator' });
    expect(box.getAttribute('placeholder')).toMatch(/start the orchestrator/i);
    fireEvent.change(box, { target: { value: 'Create a design for this brief' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    expect(invoke).toHaveBeenCalledWith('orchestrator.send', { text: 'Create a design for this brief', source: 'text' });
    // Main's send starts it when it is off; the panel picks up its status at once.
    expect(invoke).toHaveBeenCalledWith('orchestrator.status', undefined);
    expect(useOrchestrator.getState().status?.state).toBe('starting');
    expect((box as HTMLTextAreaElement).value).toBe('');
  });

  it('asks for the other presentation for the next request only', async () => {
    useOrchestrator.setState({ status: status('idle') });
    render(<OrchestratorPanel variant="popover" />);
    fireEvent.click(screen.getByRole('radio', { name: 'In the background' }));
    const box = screen.getByRole('textbox', { name: 'Message the orchestrator' });
    fireEvent.change(box, { target: { value: 'Tidy the board' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(invoke).toHaveBeenCalledWith('orchestrator.send', { text: 'Tidy the board\n\n(in the background)', source: 'text' });
    expect(useOrchestrator.getState().nextPresentation).toBeNull();
    expect((screen.getByRole('radio', { name: 'Show me' }) as HTMLElement).getAttribute('aria-checked')).toBe('true');
  });

  it('shows the transcript and links each action line to what it touched', () => {
    seedOrchestrator([
      ev('user-text', { text: 'Create a design called Landing page' }),
      ev('tool-use', { toolUseId: 't1', name: 'mcp__oide__oide_commands', input: { filter: 'artifacts' } }),
      ev('tool-result', { toolUseId: 't1', isError: false, content: '[]' }),
      ev('tool-use', { toolUseId: 't2', name: 'mcp__oide__artifacts_create', input: { kind: 'design', title: 'Landing page' } }),
      ev('tool-result', { toolUseId: 't2', isError: false, content: JSON.stringify({ ok: true, id: 'art-9', version: 1 }) }),
      ev('assistant-text', { text: 'Done: the design is open.' }),
    ]);
    useOrchestrator.setState({ status: status('idle', ORCH) });
    render(<OrchestratorPanel variant="popover" />);
    const list = screen.getByRole('list', { name: 'Orchestrator transcript' });
    expect(within(list).getByText('Create a design called Landing page')).toBeTruthy();
    expect(within(list).getByText('Done: the design is open.')).toBeTruthy();
    // Reads leave no line.
    expect(within(list).queryByText(/oide commands/i)).toBeNull();
    const link = within(list).getByRole('button', { name: /created design landing page/i });
    fireEvent.click(link);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-9', open: true } });
  });

  it('interrupts the running turn with Stop and with Esc twice (orchestrator.interrupt)', async () => {
    useOrchestrator.setState({ status: status('working', ORCH) });
    render(<OrchestratorPanel variant="popover" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    });
    expect(invoke).toHaveBeenCalledWith('orchestrator.interrupt', { by: 'button' });
    invoke.mockClear();
    const box = screen.getByRole('textbox', { name: 'Message the orchestrator' });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Escape' });
    });
    expect(invoke).not.toHaveBeenCalledWith('orchestrator.interrupt', expect.anything());
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Escape' });
    });
    expect(invoke).toHaveBeenCalledWith('orchestrator.interrupt', { by: 'esc' });
  });

  it('Esc twice in the panel while it only speaks (idle) still tells main to stop, after silencing the window', async () => {
    useOrchestrator.setState({ status: status('idle', ORCH) });
    // The window's player, wired as VoiceOutHost wires it: silencing clears the speaking look.
    const stopped: boolean[] = [];
    const audio: AudioOut = {
      currentTime: 0,
      play: (samples, rate) => ({ duration: samples.length / rate, stop: () => void stopped.push(true) }),
      earcon: () => undefined,
    };
    let push: ((e: unknown) => void) | undefined;
    const off = connectVoiceOut({
      bridge: { invoke: invoke as unknown as OideBridge['invoke'], on: ((_n: string, cb: (e: unknown) => void) => ((push = cb), () => undefined)) as unknown as OideBridge['on'] },
      audio,
      busy: () => false,
      setSpeaking: (on) => {
        const o = useOrchestrator.getState();
        if (on) o.setVoice('speaking');
        else if (o.voice === 'speaking') o.setVoice(null);
      },
      now: () => Date.now(),
    });
    try {
      push!({ kind: 'audio', id: 's1', pcm: 'AAAAAA==', sampleRate: 24000, last: false });
      expect(useOrchestrator.getState().voice).toBe('speaking');
      render(<OrchestratorPanel variant="popover" />);
      invoke.mockClear();
      const box = screen.getByRole('textbox', { name: 'Message the orchestrator' });
      await act(async () => {
        fireEvent.keyDown(box, { key: 'Escape' });
      });
      expect(screen.getByRole('dialog', { name: 'Orchestrator' })).toBeTruthy();
      await act(async () => {
        fireEvent.keyDown(box, { key: 'Escape' });
      });
      expect(stopped).toEqual([true]);
      expect(useOrchestrator.getState().voice).toBeNull();
      // Main drops its queued sentences and lines too.
      expect(invoke).toHaveBeenCalledWith('orchestrator.interrupt', { by: 'esc' });
    } finally {
      off();
    }
  });

  it('shows no Stop while nothing runs', () => {
    useOrchestrator.setState({ status: status('idle', ORCH) });
    render(<OrchestratorPanel variant="popover" />);
    expect(screen.queryByRole('button', { name: /stop/i })).toBeNull();
  });
});
