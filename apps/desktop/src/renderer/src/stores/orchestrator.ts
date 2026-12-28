/**
 * The orchestrator's top bar button and panel (ADR 0059, wiki orchestrator.md › The top bar button): its status from
 * main (`orchestrator.status`, `orchestrator.event`), whether the panel is closed, open under the button or pinned as a
 * right sidebar, the voice state the button shows, and the drive / background choice for the next request.
 *
 * The orchestrator is never on the Wall (`onWall` in stores/agents.ts): this button and its Settings section are the
 * only ways to it.
 */
import { create } from 'zustand';
import { PHONE_QUERY, isPhone } from '@oide/ui';
import type { AgentSummary, OrchestratorDriveState, OrchestratorEvent, OrchestratorPlans, OrchestratorPresentation, OrchestratorStatus } from '@oide/protocol';
import { pulseHighlight } from '../lib/drive';
import { ipcErrorMessage, oide } from '../lib/bridge';
import { trackOrchestratorPanel } from '../lib/telemetry';
import { onWebConnectionChange, onWebResumed } from '../lib/web/bridge';
import { voiceIn } from '../lib/voice/voiceIn';
import { useAgents } from './agents';
import { toast } from './ui';

/** What the button shows, from the most to the least urgent (see `orchestratorLook`). */
export type OrchestratorLook = 'off' | 'idle' | 'listening' | 'thinking' | 'speaking' | 'driving' | 'paused' | 'confirm' | 'error';

/** Closed, open under the button (on a phone a sheet over the screen), or pinned as a right sidebar over every screen (never on a phone). */
export type OrchestratorPanelMode = 'closed' | 'open' | 'pinned';

/** States in which a turn is under way: Stop interrupts it. */
const BUSY: ReadonlySet<OrchestratorStatus['state']> = new Set(['starting', 'working', 'needs-you']);

/** What the request ends with when Show me / In the background differs from the default: the contract honours it for one request. */
const PRESENTATION_PHRASE: Record<OrchestratorPresentation, string> = { background: 'in the background', drive: 'show me' };

/** The person's own words of a sent request, and the choice `send` added to them. */
function asTyped(text: string): { words: string; presentation: OrchestratorPresentation | null } {
  for (const p of ['background', 'drive'] as const) {
    const end = `\n\n(${PRESENTATION_PHRASE[p]})`;
    if (text.endsWith(end)) return { words: text.slice(0, -end.length), presentation: p };
  }
  return { words: text, presentation: null };
}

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
  /** Level 0..1 the button's circle grows with: the microphone's while listening, the voice's own while speaking. */
  level: number;
  /** Approval countdowns that run (`confirm` until `confirm-ended`): the amber badge. The pill itself is ApprovalPill's. */
  confirms: string[];
  /** The running turn moved the window (a `ui.open` arrived): the driving ring, until the turn ends. */
  drove: boolean;
  /** A typed message turned the switch in Settings on: the panel says so until it is closed, read past (the next message) or switched off. */
  turnedOn: boolean;
  /** Drive or background for the next request only; null keeps Settings › Orchestrator's default. */
  nextPresentation: OrchestratorPresentation | null;
  /**
   * What the person has typed and not sent, for the panel under the button and the pinned sidebar alike: the panel is
   * mounted only while it shows. In this window's memory only; never write it to storage, logs or telemetry.
   */
  draft: string;
  /** The draft is on its way to main: a panel opened again meanwhile must not send it twice. */
  sendingDraft: boolean;
  /** Words a stop gave back while the draft is on its way: they go in front of what is left of it. */
  returned: string[];
  /** Its kept plans and the active one (the panel's stepper; wiki orchestrator.md › Plans). Null until loaded. */
  plans: OrchestratorPlans | null;
  loadPlans(): Promise<void>;
  /** The stepper's Switch plan and End plan. */
  switchPlan(id: string): Promise<void>;
  endPlan(id: string): Promise<void>;
  /** Drive mode (main's `drive` events): the banner, and the button's driving look. */
  drive: OrchestratorDriveState;
  setStatus(status: OrchestratorStatus): void;
  apply(e: OrchestratorEvent): void;
  noteUiOpen(): void;
  dismissTurnedOn(): void;
  togglePanel(): void;
  openPanel(): void;
  closePanel(): void;
  setPinned(pinned: boolean): void;
  setVoice(voice: 'listening' | 'speaking' | null, level?: number): void;
  /** The button held down (push-to-talk) or let go. */
  setPushToTalk(down: boolean): void;
  setNextPresentation(p: OrchestratorPresentation | null): void;
  /** The person's controls over a drive: their own input takes the window, Show me again hands it back, Stop (or Esc twice) ends it. */
  driveAction(action: 'pause' | 'resume' | 'stop'): Promise<void>;
  /** The person's typed words. Starts the orchestrator when it is off (main's `orchestrator.send`). */
  send(text: string): Promise<boolean>;
  setDraft(draft: string): void;
  /** Send the draft. Only words that were sent leave it: a failed send keeps it, and so does what was typed meanwhile. */
  sendDraft(): Promise<void>;
  /** Words that waited when the person stopped it (main's `returned`): in the box before what is typed there. Sends nothing. */
  takeBack(texts: string[]): void;
  /** Start again, after it stopped (`OrchestratorStopNotice`). */
  startAgain(): Promise<void>;
  /** Stop speaking and interrupt the running turn: its Stop button (`button`) or Esc twice (`esc`). */
  stop(by?: 'esc' | 'button'): Promise<void>;
  refresh(): Promise<void>;
}

export const useOrchestrator = create<OrchestratorState>()((set, get) => ({
  status: null,
  panel: readPinned() && !isPhone() ? 'pinned' : 'closed',
  voice: null,
  level: 0,
  confirms: [],
  drove: false,
  turnedOn: false,
  nextPresentation: null,
  draft: '',
  sendingDraft: false,
  returned: [],
  plans: null,
  loadPlans: async () => {
    try {
      set({ plans: await oide.invoke('orchestrator.listPlans', undefined) });
    } catch {
      // Main without the service: no stepper.
    }
  },
  switchPlan: async (id) => {
    try {
      set({ plans: await oide.invoke('orchestrator.switchPlan', { id }) });
    } catch (err) {
      toast(`Could not switch the plan: ${ipcErrorMessage(err)}`, 'error');
    }
  },
  endPlan: async (id) => {
    try {
      set({ plans: await oide.invoke('orchestrator.endPlan', { id }) });
    } catch (err) {
      toast(`Could not end the plan: ${ipcErrorMessage(err)}`, 'error');
    }
  },
  drive: 'off',
  setStatus: (status) => set({ status, ...(BUSY.has(status.state) ? {} : { drove: false }), ...(status.state === 'off' ? { turnedOn: false } : {}) }),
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
      case 'plans':
        set({ plans: e.plans });
        return;
      case 'drive':
        // On a phone the panel covers what is about to be shown. Not while a next message is being written in it (one that is
        // still on its way to main is not: the drive can start before the send is answered).
        if (e.state === 'driving' && get().drive !== 'driving' && isPhone() && (get().sendingDraft || !get().draft.trim())) set({ panel: 'closed' });
        set({ drive: e.state, ...(e.state === 'driving' ? { drove: true } : {}) });
        return;
      case 'turned-on':
        set({ turnedOn: true });
        return;
      case 'returned':
        get().takeBack(e.texts);
        return;
      case 'open-panel':
        get().openPanel();
        return;
      case 'highlight':
        // Stops at once when the person takes the window: a late pulse would scroll it.
        void pulseHighlight(e.highlight, e.ms, document, () => get().drive !== 'paused');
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
  dismissTurnedOn: () => set({ turnedOn: false }),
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
    set({ panel: 'closed', turnedOn: false });
  },
  setPinned: (pinned) => {
    writePinned(pinned);
    set({ panel: pinned ? 'pinned' : 'open' });
    trackOrchestratorPanel(pinned ? 'pin' : 'unpin');
  },
  setVoice: (voice, level) => set({ voice, level: voice ? Math.max(0, Math.min(1, level ?? 0)) : 0 }),
  setPushToTalk: (down) => {
    // Voice in (ADR 0060): the button's hold is a hold (no tap); the listening look follows the voice session.
    if (down) trackOrchestratorPanel('push-to-talk');
    if (voiceIn) voiceIn.hold(down);
    else get().setVoice(down ? 'listening' : null);
  },
  setNextPresentation: (p) => set({ nextPresentation: p }),
  driveAction: async (action) => {
    // `pause` is only the person's input while it drives; Show me again only while they have the window.
    const drive = get().drive;
    if ((action === 'pause' && drive !== 'driving') || (action === 'resume' && drive !== 'paused')) return;
    if (action === 'pause') set({ drive: 'paused' });
    try {
      await oide.invoke('orchestrator.drive', { action });
    } catch (err) {
      if (action !== 'pause') toast(`Could not reach the orchestrator: ${ipcErrorMessage(err)}`, 'error');
    }
  },
  send: async (text) => {
    const words = text.trim();
    if (!words) return false;
    const status = get().status;
    const next = get().nextPresentation;
    const phrase = next && next !== status?.presentation ? PRESENTATION_PHRASE[next] : null;
    set({ turnedOn: false });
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
  setDraft: (draft) => set({ draft }),
  sendDraft: async () => {
    const sent = get().draft;
    if (get().sendingDraft || !sent.trim()) return;
    set({ sendingDraft: true });
    const ok = await get().send(sent);
    const { draft: now, returned } = get();
    set({ sendingDraft: false, returned: [], ...(ok && now.startsWith(sent) ? { draft: now.slice(sent.length) } : {}) });
    if (returned.length) get().takeBack(returned);
  },
  takeBack: (texts) => {
    if (get().sendingDraft) {
      set({ returned: [...texts, ...get().returned] });
      return;
    }
    const typed = texts.map(asTyped);
    const { draft, nextPresentation } = get();
    set({
      draft: [...typed.map((t) => t.words), ...(draft.trim() ? [draft] : [])].join('\n\n'),
      nextPresentation: nextPresentation ?? typed.findLast((t) => t.presentation)?.presentation ?? null,
    });
  },
  startAgain: async () => {
    trackOrchestratorPanel('start-again');
    try {
      get().setStatus(await oide.invoke('orchestrator.start', undefined));
    } catch (err) {
      toast(`Could not start the orchestrator: ${ipcErrorMessage(err)}`, 'error');
    }
  },
  stop: async (by = 'button') => {
    // Not gated on the state here: the caller (Stop shows only while a turn runs; Esc twice while it works or speaks)
    // may already have silenced the window, and main must still drop its queued lines. Main's interrupt never starts
    // an orchestrator that is off; idle, it only stops speaking (and closes the cloud realtime voice).
    trackOrchestratorPanel('stop');
    try {
      await oide.invoke('orchestrator.interrupt', { by });
    } catch (err) {
      toast(`Could not stop the orchestrator: ${ipcErrorMessage(err)}`, 'error');
    }
  },
  refresh: async () => {
    try {
      get().setStatus(await oide.invoke('orchestrator.status', undefined));
    } catch {
      // Main without the service: no status, the button shows off.
    }
  },
}));

/** True while a turn runs (Stop shows). */
export function orchestratorBusy(status: OrchestratorStatus | null): boolean {
  return !!status && BUSY.has(status.state);
}

/** What the button shows: a countdown, a waiting dialog or a prompt first, then voice, then the turn. */
export function orchestratorLook(s: Pick<OrchestratorState, 'status' | 'voice' | 'confirms' | 'drove'> & { drive?: OrchestratorDriveState }): OrchestratorLook {
  const state = s.status?.state ?? 'off';
  if (s.confirms.length || s.status?.dialog || state === 'needs-you') return 'confirm';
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
      // The person has the window: it goes on in the background.
      return s.drove && s.drive !== 'paused' ? 'driving' : 'thinking';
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

/**
 * No sidebar on a phone: a window that gets that narrow closes the pinned panel, and shows it again once it is wide. The
 * pin itself stays saved.
 */
function followWidth(): () => void {
  if (typeof globalThis.matchMedia !== 'function') return () => undefined;
  const narrow = globalThis.matchMedia(PHONE_QUERY);
  const follow = () => {
    if (!narrow.matches) {
      if (readPinned()) useOrchestrator.setState({ panel: 'pinned' });
    } else if (useOrchestrator.getState().panel === 'pinned') useOrchestrator.setState({ panel: 'closed' });
  };
  narrow.addEventListener('change', follow);
  return () => narrow.removeEventListener('change', follow);
}

/** How long after its last second a countdown whose end was missed is taken away. */
const MISSED_END_GRACE_MS = 1_000;

/**
 * Subscribe to main's orchestrator pushes and load its status. In web mode it loads again each time a dropped event
 * stream is back (the drop itself ended a drive of this tab), with the agents list (its own waiting prompt); the open panel's thread does so itself (thread.ts).
 */
export function connectOrchestrator(): () => void {
  /** When each running countdown is over: its `confirm-ended` may be among the missed events. */
  const endsAt = new Map<string, number>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const offs = [
    oide.on('orchestrator.event', (e) => {
      if (e.kind === 'confirm') endsAt.set(e.id, Date.now() + e.seconds * 1000);
      else if (e.kind === 'confirm-ended') endsAt.delete(e.id);
      useOrchestrator.getState().apply(e);
    }),
    oide.on('ui.open', () => useOrchestrator.getState().noteUiOpen()),
    // The server ends a drive when the driven tab disconnects, and can no longer tell this one.
    onWebConnectionChange((s) => {
      if (s !== 'live') useOrchestrator.setState({ drive: 'off', drove: false });
    }),
    onWebResumed(() => {
      void useOrchestrator.getState().refresh();
      void useOrchestrator.getState().loadPlans();
      void useAgents.getState().load();
      for (const [id, at] of endsAt) {
        const timer = setTimeout(() => {
          timers.delete(timer);
          endsAt.delete(id);
          useOrchestrator.setState((s) => (s.confirms.includes(id) ? { confirms: s.confirms.filter((c) => c !== id) } : s));
        }, Math.max(0, at - Date.now()) + MISSED_END_GRACE_MS);
        timers.add(timer);
      }
    }),
    () => timers.forEach(clearTimeout),
    followWidth(),
  ];
  void useOrchestrator.getState().refresh();
  void useOrchestrator.getState().loadPlans();
  return () => offs.forEach((off) => off());
}
