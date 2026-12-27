import { create } from 'zustand';
import type { RowLight } from '../../components/rowLight';
import type { ChipMark, LineMark } from '../../lib/line';

/**
 * Wall-only UI state: the filter chip, the search text (`query`), the focused tile (J / K / N, Y / D act on it), tiles to
 * highlight after a spawn, the group of rows lit on the line, and the agent whose "Compact this session?" confirm is open.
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

/** The agents that light up on the line while the other rows are dimmed: all with one mark, or these ids. */
export type LitGroup = LineMark | readonly string[];

/** A request whose whole text was on screen: it fits on its tile, or the person opened all of it there (Show all, Y). */
export interface SeenRequest {
  requestId: string;
  how: 'fits' | 'opened';
}

export const HIGHLIGHT_MS = 6000;

interface WallState {
  view: WallView;
  /** The live view shown before Archived: what `showLive` goes back to. `startView.ts` sets the first one. */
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
  /** The highlight is for new agents: the first one takes the focus. */
  highlightTakesFocus: boolean;
  /** What the pointer or the keyboard is on (a status chip, an answer card). It lights up before `pinned`. */
  pointed: LitGroup | null;
  /** The status chip a click keeps lit. */
  pinned: ChipMark | null;
  compactFor: string | null;
  /** By agent id, for the tiles. A tile offers to allow only the request that is here, so a new one starts unseen. */
  seen: Record<string, SeenRequest>;
  /** The request open in the Line's dialog (WholeRequest.tsx). */
  reading: { agentId: string; requestId: string } | null;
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
  /** Highlight agents that just got an answer, for as long, and leave the focus, the filter and the search alone. */
  flash(ids: string[]): void;
  clearHighlight(): void;
  point(group: LitGroup): void;
  /** The pointer or the focus left `group`; nothing happens when another group is pointed at by now. */
  unpoint(group: LitGroup): void;
  pin(mark: ChipMark | null): void;
  openCompact(agentId: string): void;
  closeCompact(): void;
  setSeen(agentId: string, seen: SeenRequest | null): void;
  read(reading: WallState['reading']): void;
}

let highlightTimer: ReturnType<typeof setTimeout> | undefined;

/** The live view to be in: the one on screen, or from Archived the one before it. */
export const liveView = (s: Pick<WallState, 'view' | 'lastLive'>): LiveView => (s.view === 'archived' ? s.lastLive : s.view);

/** Highlight these agents, and no others, for HIGHLIGHT_MS. */
function highlightFor(ids: string[]): Pick<WallState, 'highlighted'> {
  if (highlightTimer) clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => useWall.setState({ highlighted: {} }), HIGHLIGHT_MS);
  return { highlighted: Object.fromEntries(ids.map((id) => [id, true as const])) };
}

export const useWall = create<WallState>()((set, get) => ({
  view: 'line',
  lastLive: 'line',
  archiveQuery: '',
  filter: 'all',
  query: '',
  searchFocusPending: false,
  focusedId: null,
  highlighted: {},
  highlightTakesFocus: false,
  pointed: null,
  pinned: null,
  compactFor: null,
  seen: {},
  reading: null,
  setView: (view) => set((s) => (s.view === view ? s : { view, lastLive: liveView(s), focusedId: null })),
  showLive: () => get().setView(liveView(get())),
  setArchiveQuery: (archiveQuery) => set({ archiveQuery }),
  setFilter: (filter) => set({ filter }),
  setQuery: (query) => set({ query }),
  requestSearchFocus: (searchFocusPending = true) => set({ searchFocusPending }),
  setFocused: (focusedId) => set((s) => (s.focusedId === focusedId ? s : { focusedId })),
  highlight: (ids) => {
    set((s) => ({ ...highlightFor(ids), highlightTakesFocus: true, focusedId: ids[0] ?? null, filter: 'all', query: '', view: liveView(s) }));
  },
  flash: (ids) => set({ ...highlightFor(ids), highlightTakesFocus: false }),
  clearHighlight: () => set({ highlighted: {} }),
  point: (pointed) => set({ pointed }),
  unpoint: (group) => set((s) => (s.pointed === group ? { pointed: null } : s)),
  pin: (pinned) => set({ pinned }),
  openCompact: (compactFor) => set({ compactFor }),
  closeCompact: () => set({ compactFor: null }),
  setSeen: (agentId, request) =>
    set((s) => {
      const { [agentId]: _, ...others } = s.seen;
      return { seen: request ? { ...others, [agentId]: request } : others };
    }),
  read: (reading) => set({ reading }),
}));

/** Whether an agent's row is lit or dimmed; undefined while no group is lit. */
export function rowLight(s: Pick<WallState, 'pointed' | 'pinned'>, agentId: string, mark: LineMark): RowLight | undefined {
  const group = s.pointed ?? s.pinned;
  if (group === null) return undefined;
  return (typeof group === 'string' ? group === mark : group.includes(agentId)) ? 'lit' : 'dimmed';
}

/** What the tile has shown in full of this request, if it has. */
export const seenOf = (s: Pick<WallState, 'seen'>, agentId: string, requestId: string): SeenRequest['how'] | undefined => {
  const seen = s.seen[agentId];
  return seen?.requestId === requestId ? seen.how : undefined;
};

/** Non-hook helper for Spawn: highlight the new tiles on the Wall. */
export function highlightTiles(ids: string[]): void {
  useWall.getState().highlight(ids);
}
