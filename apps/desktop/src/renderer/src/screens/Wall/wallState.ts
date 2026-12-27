import { create } from 'zustand';

/**
 * Wall-only UI state: the filter chip, the search text (`query`), the focused tile (J / K / N, Y / D act on it), tiles to
 * highlight after a spawn, and the agent whose "Compact this session?" confirm is open.
 * Agent data itself lives in stores/agents; this store never copies it.
 */
export type WallFilter = 'all' | 'needs' | 'running' | 'review';
/**
 * Line: five columns of one-line agents, by the step their work is in (ADR 0067). Active ("Tiles" on screen): the tile
 * grid. Archived: finished, merged, discarded and hand-archived agents (a list).
 */
export type WallView = 'line' | 'active' | 'archived';
/** The views that show live agents. */
export type LiveView = Exclude<WallView, 'archived'>;

export const HIGHLIGHT_MS = 6000;

interface WallState {
  view: WallView;
  /** The live view shown before Archived: what `showLive` goes back to. */
  lastLive: LiveView;
  /** Search text of the Archived view. */
  archiveQuery: string;
  filter: WallFilter;
  /** Search text of the Line and the tiles (title, branch, project, latest activity); empty = no search. */
  query: string;
  /** Set by the "Search agents" command: the Wall focuses its search box once it shows. */
  searchFocusPending: boolean;
  focusedId: string | null;
  highlighted: Record<string, true>;
  compactFor: string | null;
  setView(view: WallView): void;
  /** Leave Archived for the live view the person last used; the Line and Tiles stay as they are. */
  showLive(): void;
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

/** The live view to be in: the one on screen, or from Archived the one before it. */
const liveView = (s: Pick<WallState, 'view' | 'lastLive'>): LiveView => (s.view === 'archived' ? s.lastLive : s.view);

export const useWall = create<WallState>()((set, get) => ({
  view: 'active',
  lastLive: 'active',
  archiveQuery: '',
  filter: 'all',
  query: '',
  searchFocusPending: false,
  focusedId: null,
  highlighted: {},
  compactFor: null,
  setView: (view) => set((s) => (s.view === view ? s : { view, lastLive: liveView(s), focusedId: null })),
  showLive: () => get().setView(liveView(get())),
  setArchiveQuery: (archiveQuery) => set({ archiveQuery }),
  setFilter: (filter) => set({ filter }),
  setQuery: (query) => set({ query }),
  requestSearchFocus: (searchFocusPending = true) => set({ searchFocusPending }),
  setFocused: (focusedId) => set((s) => (s.focusedId === focusedId ? s : { focusedId })),
  highlight: (ids) => {
    if (highlightTimer) clearTimeout(highlightTimer);
    set((s) => ({ highlighted: Object.fromEntries(ids.map((id) => [id, true as const])), focusedId: ids[0] ?? null, filter: 'all', query: '', view: liveView(s) }));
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
