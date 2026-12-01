import { create } from 'zustand';
import type { AutopilotBoardStatus, AutopilotStatus } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';

/**
 * Autopilot (ADR 0039): which boards have it on (on this machine), what each one starts next or why it
 * holds back, and the global Pause. Main evaluates and pushes `autopilot.changed`; the switch and Pause
 * go through `autopilot.setEnabled` and `autopilot.pause` (main asks the person the first time).
 */
interface AutopilotState {
  paused: boolean;
  boards: Record<string, AutopilotBoardStatus>;
  apply(status: AutopilotStatus): void;
  refresh(boardId?: string): Promise<void>;
  setEnabled(boardId: string, enabled: boolean): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
}

export const useAutopilot = create<AutopilotState>()((set, get) => ({
  paused: false,
  boards: {},
  apply: (status) => set({ paused: status.paused, boards: Object.fromEntries(status.boards.map((b) => [b.boardId, b])) }),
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
}));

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
