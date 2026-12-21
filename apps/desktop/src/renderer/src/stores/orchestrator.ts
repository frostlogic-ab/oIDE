/**
 * The orchestrator's top bar button and panel (ADR 0059, wiki orchestrator.md › The top bar button): its status from
 * main (`orchestrator.status`, `orchestrator.event`), whether the panel is closed, open under the button or pinned as a
 * right sidebar, the voice state the button shows, and the drive / background choice for the next request.
 *
 * The orchestrator is never on the Wall (`onWall` in stores/agents.ts): this button and its Settings section are the
 * only ways to it.
 */
import { create } from 'zustand';
import type { AgentSummary, OrchestratorEvent, OrchestratorPresentation, OrchestratorStatus } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../lib/bridge';
import { trackOrchestratorPanel } from '../lib/telemetry';
import { isWebMode } from '../lib/web/bridge';
import { voiceIn } from '../lib/voice/voiceIn';
import { useRealtimeVoice } from '../lib/voice/realtimeVoice';
import { toast } from './ui';

/** What the button shows, from the most to the least urgent (see `orchestratorLook`). */
export type OrchestratorLook = 'off' | 'idle' | 'listening' | 'thinking' | 'speaking' | 'driving' | 'paused' | 'confirm' | 'error';

/** Closed, open under the button, or pinned as a right sidebar over every screen. */
export type OrchestratorPanelMode = 'closed' | 'open' | 'pinned';

/** States in which a turn is under way: Stop interrupts it. */
const BUSY: ReadonlySet<OrchestratorStatus['state']> = new Set(['starting', 'working', 'needs-you']);

const PIN_KEY = 'oide.orchestrator.pinned';

function readPinned(): boolean {
  try {
    return globalThis.localStorage?.getItem(PIN_KEY) === '1';
  } catch {
    return false;
  }
}

function writePinned(pinned: boolean): void {
  try {
    if (pinned) globalThis.localStorage?.setItem(PIN_KEY, '1');
    else globalThis.localStorage?.removeItem(PIN_KEY);
  } catch {
    // Storage off: the pin lasts for this window only.
  }
}

interface OrchestratorState {
  status: OrchestratorStatus | null;
  panel: OrchestratorPanelMode;
  /** Voice in and out (the voice cards set these): listening while push-to-talk is held, speaking while a reply plays. */
  voice: 'listening' | 'speaking' | null;
  /** Microphone level 0..1 while listening (the live level ring). */
  level: number;
  /** Approval countdowns that run (`confirm` until `confirm-ended`): the amber badge. The pill itself is ApprovalPill's. */
  confirms: string[];
  /** The running turn moved the window (a `ui.open` arrived): the driving ring, until the turn ends. */
  drove: boolean;
  /** Drive or background for the next request only; null keeps Settings › Orchestrator's default. */
  nextPresentation: OrchestratorPresentation | null;
  setStatus(status: OrchestratorStatus): void;
  apply(e: OrchestratorEvent): void;
  noteUiOpen(): void;
  togglePanel(): void;
  openPanel(): void;
  closePanel(): void;
  setPinned(pinned: boolean): void;
  setVoice(voice: 'listening' | 'speaking' | null, level?: number): void;
  /** The button held down (push-to-talk) or let go. */
  setPushToTalk(down: boolean): void;
  setNextPresentation(p: OrchestratorPresentation | null): void;
  /** The person's typed words. Starts the orchestrator when it is off (main's `orchestrator.send`). */
  send(text: string): Promise<boolean>;
  /** Interrupt the running turn (the same as Esc twice): main's "stop". */
  stop(): Promise<void>;
  refresh(): Promise<void>;
}

export const useOrchestrator = create<OrchestratorState>()((set, get) => ({
  status: null,
  panel: readPinned() ? 'pinned' : 'closed',
  voice: null,
  level: 0,
  confirms: [],
  drove: false,
  nextPresentation: null,
  setStatus: (status) => set({ status, ...(BUSY.has(status.state) ? {} : { drove: false }) }),
  apply: (e) => {
    switch (e.kind) {
      case 'status':
        get().setStatus(e.status);
        return;
      case 'confirm':
        if (!get().confirms.includes(e.id)) set({ confirms: [...get().confirms, e.id] });
        return;
      case 'confirm-ended':
        set({ confirms: get().confirms.filter((id) => id !== e.id) });
        return;
      default:
        // Replies and activity lines come from its transcript (the agent's own events).
        return;
    }
  },
  noteUiOpen: () => {
    const state = get().status?.state;
    if (state && BUSY.has(state)) set({ drove: true });
  },
  togglePanel: () => {
    const panel = get().panel;
    if (panel === 'closed') get().openPanel();
    else if (panel === 'open') get().closePanel();
  },
  openPanel: () => {
    if (get().panel !== 'closed') return;
    set({ panel: 'open' });
    trackOrchestratorPanel('open');
  },
  closePanel: () => {
    if (get().panel === 'pinned') writePinned(false);
    set({ panel: 'closed' });
  },
  setPinned: (pinned) => {
    writePinned(pinned);
    set({ panel: pinned ? 'pinned' : 'open' });
    trackOrchestratorPanel(pinned ? 'pin' : 'unpin');
  },
  setVoice: (voice, level) => set({ voice, level: voice === 'listening' ? Math.max(0, Math.min(1, level ?? 0)) : 0 }),
  setPushToTalk: (down) => {
    // Voice in (ADR 0060): the button's hold is a hold (no tap); the listening look follows the voice session.
    if (down) trackOrchestratorPanel('push-to-talk');
    if (voiceIn) voiceIn.hold(down);
    else get().setVoice(down ? 'listening' : null);
  },
  setNextPresentation: (p) => set({ nextPresentation: p }),
  send: async (text) => {
    const words = text.trim();
    if (!words) return false;
    const status = get().status;
    const next = get().nextPresentation;
    // The contract honours "show me" / "in the background" for one request (orchestratorContract).
    const phrase = next && next !== status?.presentation ? (next === 'background' ? 'in the background' : 'show me') : null;
    try {
      await oide.invoke('orchestrator.send', { text: phrase ? `${words}\n\n(${phrase})` : words, source: 'text' });
      set({ nextPresentation: null });
      if (!status || status.state === 'off' || status.state === 'error') void get().refresh();
      return true;
    } catch (err) {
      toast(`Could not reach the orchestrator: ${ipcErrorMessage(err)}`, 'error');
      return false;
    }
  },
  stop: async () => {
    const state = get().status?.state;
    // The cloud realtime voice stops talking and closes too, even when the orchestrator itself is idle.
    if (useRealtimeVoice.getState().active) void oide.invoke('voice.stopRealtime', undefined).catch(() => undefined);
    // "stop" to an orchestrator that is off would start it with that word: only while a turn runs.
    if (!state || !BUSY.has(state)) return;
    trackOrchestratorPanel('stop');
    try {
      await oide.invoke('orchestrator.send', { text: 'stop', source: 'text' });
    } catch (err) {
      toast(`Could not stop the orchestrator: ${ipcErrorMessage(err)}`, 'error');
    }
  },
  refresh: async () => {
    try {
      get().setStatus(await oide.invoke('orchestrator.status', undefined));
    } catch {
      // Web mode, or main without the service: no status, the button shows off.
    }
  },
}));

/** True while a turn runs (Stop shows). */
export function orchestratorBusy(status: OrchestratorStatus | null): boolean {
  return !!status && BUSY.has(status.state);
}

/** What the button shows: a countdown or prompt first, then voice, then the turn. */
export function orchestratorLook(s: Pick<OrchestratorState, 'status' | 'voice' | 'confirms' | 'drove'>): OrchestratorLook {
  const state = s.status?.state ?? 'off';
  if (s.confirms.length || state === 'needs-you') return 'confirm';
  if (s.voice) return s.voice;
  switch (state) {
    case 'off':
      return 'off';
    case 'error':
      return 'error';
    case 'paused':
      return 'paused';
    case 'starting':
    case 'working':
      return s.drove ? 'driving' : 'thinking';
    default:
      return 'idle';
  }
}

/** The orchestrator's agent: main's, else the newest one left from an earlier run (its transcript stays readable). */
export function orchestratorAgentId(status: OrchestratorStatus | null, byId: Record<string, AgentSummary>, order: string[]): string | undefined {
  if (status?.agentId) return status.agentId;
  let newest: AgentSummary | undefined;
  for (const id of order) {
    const a = byId[id];
    if (a?.kind === 'orchestrator' && (!newest || a.createdAt > newest.createdAt)) newest = a;
  }
  return newest?.id;
}

/** Subscribe to main's orchestrator pushes and load its status. Desktop only: web mode has no orchestrator. */
export function connectOrchestrator(): () => void {
  if (isWebMode()) return () => {};
  const offs = [
    oide.on('orchestrator.event', (e) => useOrchestrator.getState().apply(e)),
    oide.on('ui.open', () => useOrchestrator.getState().noteUiOpen()),
  ];
  void useOrchestrator.getState().refresh();
  return () => offs.forEach((off) => off());
}
