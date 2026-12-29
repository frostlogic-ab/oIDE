import { create } from 'zustand';
import { oide } from '../lib/bridge';
import { showMainChanges } from '../lib/showChanges';
import { navigate } from './router';

export type ToastLevel = 'info' | 'success' | 'warning' | 'error';

/** What a toast announces, so it can be retired when that thing is over. */
export type ToastKind = 'needs-permission' | 'ready-for-review' | 'agent-error' | 'has-question' | 'turn-ended';

export interface Toast {
  id: number;
  level: ToastLevel;
  message: string;
  agentId?: string;
  action?: { label: string; run: () => void };
  /**
   * A second answer (a question's "No"); closes the toast too. It takes Dismiss's place on a toast
   * that times out; a sticky one (duration 0) keeps Dismiss after it, so closing is never an answer.
   */
  secondary?: { label: string; run: () => void };
  /** ms; 0 = sticky (closed with its button). Defaults: `TOAST_DURATION`. */
  duration?: number;
  /** Toasts with the same key are one toast: a repeat refreshes it instead of stacking. */
  key?: string;
  kind?: ToastKind;
  /** Shows over an open dialog, for a toast about what was just done in it. Not on a phone, where it would cover the dialog's buttons. */
  overDialog?: boolean;
  /** The permission request a `needs-permission` toast is for. */
  requestId?: string;
  /** How many times the same toast was raised (shown as "×2"). */
  count?: number;
}

/** Info and success go quickly, warnings stay longer, errors stay until closed. */
export const TOAST_DURATION: Readonly<Record<ToastLevel, number>> = { info: 5000, success: 5000, warning: 10000, error: 0 };
/** At most this many toasts are on screen; the oldest non-error one gives way first. */
export const MAX_TOASTS = 3;

export type CommandBarMode = 'commands' | 'sessions';
export type HeaderSlotName = 'title' | 'actions';

interface UiState {
  toasts: Toast[];
  /** Adds (or refreshes a duplicate of) a toast; returns its id. */
  pushToast(t: Omit<Toast, 'id' | 'count'>): number;
  dismissToast(id: number): void;
  /** Hover or focus holds a toast on screen; leaving restarts its timer. */
  holdToast(id: number): void;
  releaseToast(id: number): void;

  commandBar: { open: boolean; mode: CommandBarMode; query: string };
  openCommandBar(mode?: CommandBarMode, query?: string): void;
  closeCommandBar(): void;
  setCommandQuery(query: string): void;

  /** DOM nodes of the header slots, registered by the Header (see components/frame/HeaderSlot). */
  headerSlots: Partial<Record<HeaderSlotName, HTMLElement | null>>;
  setHeaderSlot(name: HeaderSlotName, el: HTMLElement | null): void;
}

let nextToastId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

const toastKey = (t: Omit<Toast, 'id' | 'count'>) => t.key ?? `${t.level}|${t.agentId ?? ''}|${t.message}`;
/** How long a toast stays, in ms (0: sticky until closed). */
export const durationOf = (t: Pick<Toast, 'duration' | 'level'>): number => t.duration ?? TOAST_DURATION[t.level];

function clearTimer(id: number): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
}

export const useUi = create<UiState>()((set, get) => {
  const arm = (t: Toast) => {
    clearTimer(t.id);
    const ms = durationOf(t);
    if (ms > 0) timers.set(t.id, setTimeout(() => get().dismissToast(t.id), ms));
  };
  return {
    toasts: [],
    pushToast: (input) => {
      const key = toastKey(input);
      const list = get().toasts;
      const same = list.find((t) => toastKey(t) === key);
      let toast: Toast;
      if (same) {
        // Dedupe: refresh the existing toast (newest text, timer restarted) and make it the newest.
        toast = { ...same, ...input, id: same.id, count: same.message === input.message ? (same.count ?? 1) + 1 : 1 };
      } else {
        toast = { ...input, id: nextToastId++, count: 1 };
      }
      let next = [...list.filter((t) => t.id !== toast.id), toast];
      while (next.length > MAX_TOASTS) {
        const drop = next.find((t) => t.level !== 'error' && t.id !== toast.id) ?? next[0]!;
        clearTimer(drop.id);
        next = next.filter((t) => t !== drop);
      }
      set({ toasts: next });
      arm(toast);
      return toast.id;
    },
    dismissToast: (id) => {
      clearTimer(id);
      if (!get().toasts.some((t) => t.id === id)) return;
      set({ toasts: get().toasts.filter((t) => t.id !== id) });
    },
    holdToast: (id) => clearTimer(id),
    releaseToast: (id) => {
      const t = get().toasts.find((x) => x.id === id);
      if (t) arm(t);
    },

    commandBar: { open: false, mode: 'commands', query: '' },
    openCommandBar: (mode = 'commands', query = '') => set({ commandBar: { open: true, mode, query } }),
    closeCommandBar: () => set({ commandBar: { open: false, mode: 'commands', query: '' } }),
    setCommandQuery: (query) => set({ commandBar: { ...get().commandBar, query } }),

    headerSlots: {},
    setHeaderSlot: (name, el) => {
      if (get().headerSlots[name] === el) return;
      set({ headerSlots: { ...get().headerSlots, [name]: el } });
    },
  };
});

export const toast = (message: string, level: ToastLevel = 'info', extra: Partial<Omit<Toast, 'id' | 'message' | 'level' | 'count'>> = {}) =>
  useUi.getState().pushToast({ message, level, ...extra });

const afterCommandBar: Array<() => void> = [];

/**
 * Run `fn` once the command bar has closed and given focus back to where it came from; at once when
 * it is not open. For commands that move focus themselves (Rename agent), which would otherwise
 * lose it to the closing bar. The bar calls `flushAfterCommandBar` from its unmount cleanup.
 */
export function afterCommandBarCloses(fn: () => void): void {
  if (useUi.getState().commandBar.open) afterCommandBar.push(fn);
  else fn();
}

export function flushAfterCommandBar(): void {
  for (const fn of afterCommandBar.splice(0)) fn();
}

/** Where the user is looking, for `promptOnScreen`. */
export interface ToastView {
  route: { screen: string; params?: { agentId?: string; artifactId?: string } };
  scope: string;
  /** The agent's project, when the agent is known. */
  projectId?: string;
  /** The Agents screen shows the tiles. The line and Archived do not show an agent's prompt. */
  tiles?: boolean;
  /** Set for an artifact agent: its prompt shows only in that artifact's Agent panel, never on the Wall. */
  artifactId?: string;
  /** Set for the orchestrator only (ADR 0059): whether its panel is open or pinned, the one place its prompt shows. */
  orchestratorPanel?: boolean;
}

/**
 * True when an artifact agent's report is already on screen: the open view of its artifact, where its
 * Agent panel shows the turn as it ends. Its ready-for-review toast would only repeat it.
 */
export function artifactReportOnScreen(artifactId: string | undefined, v: Pick<ToastView, 'route'>): boolean {
  return artifactId !== undefined && v.route.screen === 'artifacts' && v.route.params?.artifactId === artifactId;
}

/**
 * True when the agent's permission prompt is already on screen: its tile on the Agents screen (in scope) or
 * its own Focus view. A toast would only repeat it, and at small sizes it covered the tile's buttons.
 * A row of the line has only a mark, and its answer card says how many ask, not who: there the toast shows.
 * An artifact agent's prompt is in its artifact's Agent panel only (it has no tile), and the orchestrator's in its
 * own panel only, whatever the screen.
 */
export function promptOnScreen(agentId: string, v: ToastView): boolean {
  if (v.orchestratorPanel !== undefined) return v.orchestratorPanel;
  if (v.route.screen === 'focus') return v.route.params?.agentId === agentId;
  if (v.artifactId !== undefined) return artifactReportOnScreen(v.artifactId, v);
  if (v.route.screen === 'wall') return !!v.tiles && (v.scope === 'all' || (v.projectId !== undefined && v.scope === v.projectId));
  return false;
}

/**
 * Render main's `notify` events as toasts. One needs-permission toast per agent (a newer prompt
 * replaces it); none while that prompt is already on screen (`onScreen`), and no ready-for-review,
 * question or turn-ended toast while the turn it announces is on screen (`reviewOnScreen`: an artifact agent's own
 * open view, whose Agent panel shows it). `openFor` gives an agent's toasts an Open action: an
 * artifact agent has no tile on the Wall, so Open is the way to its artifact's Agent panel (the
 * orchestrator's to its own panel).
 */
export function connectNotifications(
  onScreen: (agentId: string) => boolean = () => false,
  reviewOnScreen: (agentId: string) => boolean = () => false,
  openFor: (agentId: string) => (() => void) | undefined = () => undefined,
): () => void {
  return oide.on('notify', ({ level, message, agentId, kind, requestId, url, revert, showChanges, openArtifact }) => {
    if ((kind === 'needs-permission' || kind === 'has-question' || kind === 'turn-ended') && agentId && onScreen(agentId)) return;
    if ((kind === 'ready-for-review' || kind === 'has-question' || kind === 'turn-ended') && agentId && reviewOnScreen(agentId)) return;
    const open = kind && agentId ? openFor(agentId) : undefined;
    useUi.getState().pushToast({
      level,
      message,
      ...(agentId ? { agentId } : {}),
      ...(kind ? { kind } : {}),
      ...(requestId ? { requestId } : {}),
      ...(open ? { action: { label: 'Open', run: open } } : {}),
      // A pull request page (landing, ADR 0038): View opens it in the system browser.
      ...(url ? { action: { label: 'View', run: () => void oide.invoke('shell.openExternal', { url }).catch(() => undefined) } } : {}),
      // A merge the local merge queue made (ADR 0038): undone with a revert commit, never a reset.
      ...(revert ? { action: { label: 'Revert this merge', run: () => void revertLocalMerge(revert.mergeId) }, duration: 15000 } : {}),
      // A landing hold on the main checkout (said once a hold): Show changes opens Source control on the project.
      ...(showChanges ? { action: { label: 'Show changes', run: () => showMainChanges(showChanges.projectId) }, duration: 30000, key: `landing-hold:${showChanges.projectId}` } : {}),
      // Approved cards on a board wait too long (once per board and reason): the newest text replaces an older one.
      ...(openArtifact ? { action: { label: 'Open board', run: () => navigate('artifacts', { artifactId: openArtifact.id, open: true }) }, duration: 30000, key: `open-artifact:${openArtifact.id}` } : {}),
      ...(kind && agentId ? { key: `${kind}:${agentId}` } : {}),
    });
  });
}

/** Revert this merge (local landing): main reverts it and pushes the revert when the merge was pushed. */
async function revertLocalMerge(mergeId: string): Promise<void> {
  try {
    const r = await oide.invoke('landing.revert', { mergeId });
    toast(r.pushed ? 'Reverted the merge and pushed the revert.' : 'Reverted the merge.', 'success');
  } catch (err) {
    toast(`Could not revert the merge: ${(err as Error).message}`, 'warning');
  }
}

/** Drop an agent's needs-permission toast: its prompt just came on screen (the orchestrator's panel opened). */
export function dismissPromptToasts(agentId: string): void {
  const { toasts, dismissToast } = useUi.getState();
  for (const t of toasts) if (t.kind === 'needs-permission' && t.agentId === agentId) dismissToast(t.id);
}

/** The part of an agent summary that decides whether its toasts still apply. */
export interface ToastAgentState {
  status: string;
  pendingPermission?: { requestId: string };
}

/**
 * Retire toasts whose subject is over: a needs-permission toast goes when its prompt is answered
 * (or replaced, or the agent is removed); a ready-for-review, has-question or turn-ended toast goes when the agent starts working again.
 * `loaded` is false while the agents list is still loading, so unknown agents are not taken as removed.
 */
export function retireStaleToasts(byId: Readonly<Record<string, ToastAgentState | undefined>>, loaded = true): void {
  const { toasts, dismissToast } = useUi.getState();
  for (const t of toasts) {
    if (!t.kind || !t.agentId) continue;
    const a = byId[t.agentId];
    if (!a) {
      if (loaded) dismissToast(t.id);
      continue;
    }
    if (t.kind === 'needs-permission') {
      const pending = a.pendingPermission?.requestId;
      if (t.requestId ? pending !== t.requestId : a.status !== 'needs-permission') dismissToast(t.id);
    } else if (t.kind === 'ready-for-review' && a.status !== 'ready-for-review') {
      dismissToast(t.id);
    } else if ((t.kind === 'has-question' || t.kind === 'turn-ended') && a.status !== t.kind) {
      dismissToast(t.id);
    }
  }
}
