/**
 * Which board columns a person collapsed to a narrow strip (kanban-boards.md › Collapsing columns). A
 * view preference on this computer, never board content: it lives in localStorage keyed by board id and
 * column id, so it survives reopening the board and restarting oIDE, and agents and board versions never
 * see it.
 */
import { create } from 'zustand';

export const COLLAPSED_COLUMNS_KEY = 'oide.board.collapsedColumns';
/** Boards remembered at most (the oldest change goes first). */
const MAX_BOARDS = 200;

/** Board id → the ids of its collapsed columns. */
export type CollapsedColumns = Record<string, string[]>;

export function readCollapsedColumns(): CollapsedColumns {
  try {
    const v: unknown = JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem(COLLAPSED_COLUMNS_KEY)) || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: CollapsedColumns = {};
    for (const [board, cols] of Object.entries(v)) {
      if (!Array.isArray(cols)) continue;
      const ids = cols.filter((c): c is string => typeof c === 'string');
      if (ids.length) out[board] = ids;
    }
    return out;
  } catch {
    return {};
  }
}

export const useCollapsedColumns = create<{
  byBoard: CollapsedColumns;
  setCollapsed(boardId: string, columnId: string, collapsed: boolean): void;
}>((set) => ({
  byBoard: readCollapsedColumns(),
  setCollapsed: (boardId, columnId, collapsed) =>
    set((s) => {
      const cur = s.byBoard[boardId] ?? [];
      if (collapsed === cur.includes(columnId)) return s;
      const next = collapsed ? [...cur, columnId] : cur.filter((id) => id !== columnId);
      // The board changed last goes last, so the oldest drop first when there are too many.
      const byBoard: CollapsedColumns = { ...s.byBoard };
      delete byBoard[boardId];
      if (next.length) byBoard[boardId] = next;
      const keys = Object.keys(byBoard);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_BOARDS))) delete byBoard[k];
      try {
        localStorage.setItem(COLLAPSED_COLUMNS_KEY, JSON.stringify(byBoard));
      } catch {
        // Storage full or unavailable: the column still collapses for this session.
      }
      return { byBoard };
    }),
}));

const NONE: readonly string[] = [];
/** The collapsed column ids of one board. */
export function useCollapsedOf(boardId: string): readonly string[] {
  return useCollapsedColumns((s) => s.byBoard[boardId] ?? NONE);
}
