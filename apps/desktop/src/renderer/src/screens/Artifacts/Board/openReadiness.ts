import { create } from 'zustand';
import { navigate } from '../../../stores/router';

/** Where outside the board its readiness panel was opened from. */
export type ReadinessFrom = 'autopilot_screen' | 'orchestrator';

/**
 * Which board's readiness panel is open. Kept outside the board view so a trip to Settings and Back finds it open.
 * `from`: opened from outside the board and not counted yet; the board counts it once its stations are read.
 */
export const useReadinessPanel = create<{ boardId: string | null; from: ReadinessFrom | null; open(boardId: string, from?: ReadinessFrom): void; close(): void }>()((set) => ({
  boardId: null,
  from: null,
  open: (boardId, from) => set((s) => (s.boardId === boardId ? s : { boardId, from: from ?? null })),
  close: () => set({ boardId: null, from: null }),
}));

/** Open a board with its Autopilot readiness panel (ReadinessPanel.tsx), from outside the board. */
export function openBoardReadiness(boardId: string, from: ReadinessFrom): void {
  useReadinessPanel.getState().open(boardId, from);
  navigate('artifacts', { artifactId: boardId, open: true });
}
