import { create } from 'zustand';

/**
 * Wall-only UI state: the filter chip, the search text (`query`), the focused tile (J / K / N, Y / D act on it), tiles to
 * highlight after a spawn, and the agent whose "Compact this session?" confirm is open.
 * Agent data itself lives in stores/agents; this store never copies it.
 */
export type WallFilter = 'all' | 'needs' | 'running' | 'review';
/** Active: the tile grid. Archived: finished, merged, discarded and hand-archived agents (a list). */
export type WallView = 'active' | 'archived';

export const HIGHLIGHT_MS = 6000;

interface WallState {
  view: WallView;
  /** Search text of the Archived view. */
  archiveQuery: string;
  filter: WallFilter;
  /** Search text of the tile grid (title, branch, project, latest activity); empty = no search. */
  query: string;
  /** Set by the "Search agents" command: the Wall focuses its search box once it shows. */
  searchFocusPending: boolean;
  focusedId: string | null;
  highlighted: Record<string, true>;
  compactFor: string | null;
  setView(view: WallView): void;
  setArchiveQuery(query: string): void;
  setFilter(filter: WallFilter): void;
  setQuery(query: string): void;
  requestSearchFocus(pending?: boolean): void;
  setFocused(id: string | null): void;
  /** Highlight tiles (new agents from Spawn); the first one gets focus. Clears after HIGHLIGHT_MS. */
  highlight(ids: string[]): void;
  clearHighlight(): void;
  openCompact(agentId: string): void;
  closeCompact(): void;
}

let highlightTimer: ReturnType<typeof setTimeout> | undefined;

export const useWall = create<WallState>()((set) => ({
  view: 'active',
  archiveQuery: '',
  filter: 'all',
  query: '',
  searchFocusPending: false,
  focusedId: null,
  highlighted: {},
  compactFor: null,
  setView: (view) => set((s) => (s.view === view ? s : { view, focusedId: null })),
  setArchiveQuery: (archiveQuery) => set({ archiveQuery }),
  setFilter: (filter) => set({ filter }),
  setQuery: (query) => set({ query }),
  requestSearchFocus: (searchFocusPending = true) => set({ searchFocusPending }),
  setFocused: (focusedId) => set((s) => (s.focusedId === focusedId ? s : { focusedId })),
  highlight: (ids) => {
    if (highlightTimer) clearTimeout(highlightTimer);
    set({ highlighted: Object.fromEntries(ids.map((id) => [id, true as const])), focusedId: ids[0] ?? null, filter: 'all', query: '', view: 'active' });
    highlightTimer = setTimeout(() => set({ highlighted: {} }), HIGHLIGHT_MS);
  },
  clearHighlight: () => set({ highlighted: {} }),
  openCompact: (compactFor) => set({ compactFor }),
  closeCompact: () => set({ compactFor: null }),
}));

/** Non-hook helper for Spawn: highlight the new tiles on the Wall. */
export function highlightTiles(ids: string[]): void {
  useWall.getState().highlight(ids);
}
