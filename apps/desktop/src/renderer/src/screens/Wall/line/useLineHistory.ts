/**
 * What the line reads from the past (docs/wiki/pages/screen-wall.md › What landed and how long steps take): the agents
 * that merged today and the runs of the last 7 days, in the project scope. The Wall's bar mounts the loader while the Line
 * is open. It reads on events only, never on a timer. A read that fails leaves its part null, and the line shows nothing for it.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { AgentSummary, LineRun, Scope } from '@oide/protocol';
import { oide } from '../../../lib/bridge';
import { lineStepOf, sortStep } from '../../../lib/line';
import { agentsInScope, useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { useNow } from '../actions';
import { inWallView, queryWords } from '../logic';

/** Several agents often land or finish together: one read for all of them. */
export const RELOAD_DEBOUNCE_MS = 500;
/** The most `agents.listArchived` gives at once. */
const PAGE = 200;

interface LineHistory {
  /** What the numbers are about; null before the first read. */
  scope: Scope | null;
  /** The local midnight `landed` starts at. */
  day: number;
  /** Merged today, newest first. Null: not read, or the read failed. */
  landed: AgentSummary[] | null;
  /** Null: not read, or the read failed. */
  runs: LineRun[] | null;
  load(scope: Scope): Promise<void>;
  /** Drop everything, also what a read under way will bring. */
  clear(): void;
  /** An agent is no longer archived, or deleted. */
  drop(agentId: string): void;
}

const EMPTY = { scope: null, day: 0, landed: null, runs: null };

export function startOfDay(at: number): number {
  return new Date(at).setHours(0, 0, 0, 0);
}

type InProject = { projectId?: string };

/** Archived agents come newest first, so the pages end where yesterday begins. */
async function readLanded(project: InProject, midnight: number): Promise<AgentSummary[]> {
  const today: AgentSummary[] = [];
  let cursor: { at: number; id: string } | undefined;
  do {
    const page = await oide.invoke('agents.listArchived', { ...project, limit: PAGE, ...(cursor ? { cursor } : {}) });
    today.push(...page.items.filter((a) => (a.archived?.at ?? 0) >= midnight));
    cursor = page.nextCursor;
  } while (cursor && cursor.at >= midnight);
  // Only merged work has the step `landed`.
  return sortStep('landed', today);
}

async function readRuns(project: InProject): Promise<LineRun[]> {
  return (await oide.invoke('autopilot.runs', { range: '7d', startedBy: 'any', ...project })).runs;
}

let generation = 0;

export const useLineHistory = create<LineHistory>()((set, get) => ({
  ...EMPTY,
  load: async (scope) => {
    const gen = ++generation;
    const day = startOfDay(Date.now());
    // Another project's or yesterday's numbers never stay up while the new ones load.
    if (get().scope !== scope) set({ ...EMPTY, scope });
    if (get().day !== day) set({ day, landed: null });
    const project = scope === 'all' ? {} : { projectId: scope };
    const [landed, runs] = await Promise.all([readLanded(project, day).catch(() => null), readRuns(project).catch(() => null)]);
    if (gen === generation) set({ landed, runs });
  },
  clear: () => {
    generation++;
    set(EMPTY);
  },
  drop: (agentId) => {
    const { landed } = get();
    if (landed?.some((a) => a.id === agentId)) set({ landed: landed.filter((a) => a.id !== agentId) });
  },
}));

const readyIds = (scope: Scope): Set<string> => {
  const { byId, order } = useAgents.getState();
  return new Set(agentsInScope(byId, order, scope).flatMap((a) => (lineStepOf(a) === 'ready' ? [a.id] : [])));
};

/**
 * Keeps `useLineHistory` current while mounted. Reads at once when the Line opens; after that, debounced, when the scope
 * changes, an agent is archived, or one finishes (its wait begins, which only the runs know); and at midnight.
 */
export function useLineHistoryLoader(scope: Scope): void {
  useEffect(() => () => useLineHistory.getState().clear(), []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => void useLineHistory.getState().load(scope);
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(load, RELOAD_DEBOUNCE_MS);
    };
    if (useLineHistory.getState().scope === null) load();
    else soon();

    let ready = readyIds(scope);
    const offs = [
      oide.on('agents.archived', (a) => {
        if (scope === 'all' || a.projectId === scope) soon();
      }),
      oide.on('agents.summary', (a) => {
        if (!a.archived) useLineHistory.getState().drop(a.id);
      }),
      oide.on('agents.removed', ({ agentId }) => useLineHistory.getState().drop(agentId)),
      useAgents.subscribe(() => {
        const before = ready;
        ready = readyIds(scope);
        if ([...ready].some((id) => !before.has(id))) soon();
      }),
    ];
    return () => {
      clearTimeout(timer);
      offs.forEach((off) => off());
    };
  }, [scope]);

  const today = startOfDay(useNow());
  useEffect(() => {
    // The clock can still hold an old time on the first render, so ask for the day itself.
    const { day, load } = useLineHistory.getState();
    if (day !== 0 && day !== startOfDay(Date.now())) void load(scope);
  }, [today, scope]);
}

/** What merged today in the project scope and the search, newest first; null while that is not known. */
export function useLandedShown(scope: Scope, query: string): AgentSummary[] | null {
  const projects = useProjects((s) => s.list);
  const landed = useLineHistory((s) => s.landed);
  const words = queryWords(query);
  return landed && landed.filter((a) => inWallView(a, { scope, words, projects }));
}

const NO_RUNS: LineRun[] = [];

/** The runs of this scope; none while they load or after a failed read. */
export function useLineRuns(scope: Scope): LineRun[] {
  return useLineHistory((s) => (s.scope === scope && s.runs) || NO_RUNS);
}
