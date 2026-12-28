import { create } from 'zustand';
import { mainUnknownText, type AutopilotBoardStatus, type AutopilotStatus, type MainCheckOutcome } from '@oide/protocol';
import { invokeOr, ipcErrorMessage, oide } from '../lib/bridge';
import { toast } from './ui';

/**
 * Autopilot (ADR 0039): which boards have it on (on this machine), what each one starts next or why it
 * holds back, and the global Pause. Main evaluates and pushes `autopilot.changed`; the switch and Pause
 * go through `autopilot.setEnabled` and `autopilot.pause` (main asks the person the first time).
 */
interface AutopilotState {
  /** Main has said which boards are on (before that, no board on means not known yet). */
  loaded: boolean;
  paused: boolean;
  boards: Record<string, AutopilotBoardStatus>;
  apply(status: AutopilotStatus): void;
  refresh(boardId?: string): Promise<void>;
  setEnabled(boardId: string, enabled: boolean): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
  /** Boards whose Check main again runs now ("Checking main…"). */
  checkingMain: Record<string, true>;
  /** Check main again for a board's project (the hold on main): says what the checks said in a toast. */
  checkMain(boardId: string): Promise<void>;
  /** Boards whose Triage again is on its way to main. */
  triagingAgain: Record<string, true>;
  /** Triage again (a triage problem, ADR 0057): main forgets the problem and its wait and triages now. */
  triageAgain(boardId: string): Promise<void>;
}

/** What Check main again found, in a toast. */
export function mainCheckText(o: MainCheckOutcome): string {
  switch (o.state) {
    case 'passing':
      return `Main passes its checks now${o.sha ? ` (${o.sha.slice(0, 7)})` : ''}. Autopilot starts again.`;
    case 'failing':
      return `Main still fails ${o.check || 'a check'}${o.sha ? ` on ${o.sha.slice(0, 7)}` : ''}. Autopilot keeps holding.`;
    case 'unknown':
      return `oIDE could not run ${o.check || 'the check'} on main: ${mainUnknownText(o.why ?? 'error')}. Autopilot keeps holding.`;
    case 'none':
      return 'Main is not held any more.';
  }
}

export const useAutopilot = create<AutopilotState>()((set, get) => ({
  loaded: false,
  paused: false,
  boards: {},
  apply: (status) => set({ loaded: true, paused: status.paused, boards: Object.fromEntries(status.boards.map((b) => [b.boardId, b])) }),
  refresh: async (boardId) => {
    const out = await invokeOr('autopilot.status', boardId ? { boardId } : undefined, null);
    if (out) {
      // A board asked for by id that is off stays known, so its header can show the switch.
      const keep = boardId && !out.boards.some((b) => b.boardId === boardId) ? get().boards[boardId] : undefined;
      get().apply(keep ? { ...out, boards: [...out.boards, keep] } : out);
    }
  },
  setEnabled: async (boardId, enabled) => get().apply(await oide.invoke('autopilot.setEnabled', { boardId, enabled })),
  setPaused: async (paused) => get().apply(await oide.invoke('autopilot.pause', { paused })),
  checkingMain: {},
  triagingAgain: {},
  triageAgain: async (boardId) => {
    if (get().triagingAgain[boardId]) return;
    set((s) => ({ triagingAgain: { ...s.triagingAgain, [boardId]: true } }));
    try {
      get().apply(await oide.invoke('autopilot.triageAgain', { boardId }));
    } catch (err) {
      toast(`Could not start triage again: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      set((s) => {
        const { [boardId]: _, ...rest } = s.triagingAgain;
        return { triagingAgain: rest };
      });
    }
  },
  checkMain: async (boardId) => {
    if (get().checkingMain[boardId]) return;
    set((s) => ({ checkingMain: { ...s.checkingMain, [boardId]: true } }));
    try {
      const { status, outcome } = await oide.invoke('autopilot.checkMain', { boardId });
      get().apply(status);
      toast(mainCheckText(outcome), outcome.state === 'passing' || outcome.state === 'none' ? 'success' : 'warning');
    } catch (err) {
      toast(`Could not check main again: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      set((s) => {
        const { [boardId]: _, ...rest } = s.checkingMain;
        return { checkingMain: rest };
      });
    }
  },
}));

/** Pause or Resume every board from a click; a refusal or failure is said in a toast. Answers whether it worked. */
export async function pauseAutopilot(paused: boolean): Promise<boolean> {
  try {
    await useAutopilot.getState().setPaused(paused);
    return true;
  } catch (err) {
    toast(`Could not ${paused ? 'pause' : 'resume'} Autopilot: ${ipcErrorMessage(err)}`, 'error');
    return false;
  }
}

/** Boards with Autopilot on. */
export function enabledBoards(boards: Record<string, AutopilotBoardStatus>): AutopilotBoardStatus[] {
  return Object.values(boards).filter((b) => b.enabled);
}

export function connectAutopilot(): () => void {
  return oide.on('autopilot.changed', (status) => {
    // Keep boards the screen asked about that are off (the event lists only the ones that are on).
    const cur = useAutopilot.getState().boards;
    const extra = Object.values(cur).filter((b) => !b.enabled && !status.boards.some((x) => x.boardId === b.boardId));
    useAutopilot.getState().apply({ ...status, boards: [...status.boards, ...extra] });
  });
}
