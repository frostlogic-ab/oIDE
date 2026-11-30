import { create } from 'zustand';
import { useAgents } from '../../stores/agents';

/**
 * Comments on an agent's plan (Focus › Plan) that are not sent yet, per agent id, in memory for the
 * renderer's lifetime (like composerDrafts.ts): switching tabs, agents or screens keeps them;
 * sending removes them. Each remembers where its passage sits in the rendered plan (`start`/`end`,
 * text offsets) and which plan text that was (`plan`), so the passage can be highlighted while the
 * plan is unchanged.
 */
export interface PlanComment {
  id: string;
  /** The selected passage, as the user saw it (Selection.toString). */
  quote: string;
  body: string;
  /** Text offsets of the passage in the rendered plan (its text nodes, in order). */
  start: number;
  end: number;
  /** The plan text the offsets belong to. */
  plan: string;
}

interface PlanCommentsState {
  byAgent: Record<string, PlanComment[]>;
  /** The optional overall note that goes with the comments. */
  notes: Record<string, string>;
  add: (agentId: string, c: Omit<PlanComment, 'id'>) => PlanComment;
  update: (agentId: string, id: string, body: string) => void;
  remove: (agentId: string, id: string) => void;
  setNote: (agentId: string, note: string) => void;
  /** Forget an agent's comments and note (after they were sent, or Discard). */
  clear: (agentId: string) => void;
  reset: () => void;
}

const NONE: PlanComment[] = [];
let seq = 0;

function without<T>(rec: Record<string, T>, key: string): Record<string, T> {
  if (!(key in rec)) return rec;
  const { [key]: _gone, ...rest } = rec;
  return rest;
}

export const usePlanComments = create<PlanCommentsState>((set, get) => ({
  byAgent: {},
  notes: {},
  add: (agentId, c) => {
    const next: PlanComment = { ...c, id: `plan-comment-${++seq}` };
    // Kept in plan order (where the passage starts), so they read and send top to bottom.
    const list = [...(get().byAgent[agentId] ?? NONE), next].sort((a, b) => (a.plan === b.plan ? a.start - b.start : 0));
    set((s) => ({ byAgent: { ...s.byAgent, [agentId]: list } }));
    return next;
  },
  update: (agentId, id, body) =>
    set((s) => {
      const list = s.byAgent[agentId];
      if (!list) return s;
      return { byAgent: { ...s.byAgent, [agentId]: list.map((c) => (c.id === id ? { ...c, body } : c)) } };
    }),
  remove: (agentId, id) =>
    set((s) => {
      const list = s.byAgent[agentId];
      if (!list) return s;
      const rest = list.filter((c) => c.id !== id);
      return { byAgent: rest.length ? { ...s.byAgent, [agentId]: rest } : without(s.byAgent, agentId) };
    }),
  setNote: (agentId, note) => set((s) => ({ notes: note ? { ...s.notes, [agentId]: note } : without(s.notes, agentId) })),
  clear: (agentId) => set((s) => ({ byAgent: without(s.byAgent, agentId), notes: without(s.notes, agentId) })),
  reset: () => set({ byAgent: {}, notes: {} }),
}));

/** An agent's unsent plan comments (a stable empty list when there are none). */
export function useAgentPlanComments(agentId: string): PlanComment[] {
  return usePlanComments((s) => s.byAgent[agentId] ?? NONE);
}

// An agent that is removed or archived leaves the store; its comments go with it.
useAgents.subscribe((state, prev) => {
  if (state.byId === prev.byId) return;
  const { byAgent, notes, clear } = usePlanComments.getState();
  for (const id of new Set([...Object.keys(byAgent), ...Object.keys(notes)])) if (!state.byId[id]) clear(id);
});
