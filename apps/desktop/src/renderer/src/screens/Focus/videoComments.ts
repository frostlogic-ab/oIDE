import { create } from 'zustand';
import type { ImageAttachment } from '@oide/protocol';
import { useAgents } from '../../stores/agents';

/**
 * Comments on a video take (Focus › the player under `video_export_finish`) that are not sent yet, per agent id,
 * in memory for the renderer's lifetime (like planComments.ts): switching agents or screens keeps them; Send to
 * agent removes the take's comments. Each is pinned to a moment of one take (`atSec`) and may carry the frame that
 * was on screen then (a JPEG image attachment) and the scene it is in. Kept in time order: by take, then by moment.
 */
export interface VideoComment {
  id: string;
  /** The take's number (take 1, take 2, …). */
  take: number;
  /** The moment in the take, in seconds. */
  atSec: number;
  body: string;
  /** The frame on screen at `atSec`, when it could be grabbed. */
  frame?: ImageAttachment;
  /**
   * The id of the take's scene (`video/scenes.json`) the comment is in: every comment made inside a scene (Comment
   * here while in one, or a scene's row in the Scenes view) carries it.
   */
  sceneId?: string;
}

export type VideoCommentPatch = Partial<Pick<VideoComment, 'body' | 'atSec' | 'frame'>>;

interface VideoCommentsState {
  byAgent: Record<string, VideoComment[]>;
  /** The optional overall note that goes with the comments. */
  notes: Record<string, string>;
  add: (agentId: string, c: Omit<VideoComment, 'id'>) => VideoComment;
  update: (agentId: string, id: string, patch: VideoCommentPatch) => void;
  remove: (agentId: string, id: string) => void;
  setNote: (agentId: string, note: string) => void;
  /** Forget an agent's comments (only take `take`'s, when given) and its note: after they were sent, or Discard. */
  clear: (agentId: string, take?: number) => void;
  reset: () => void;
}

const NONE: VideoComment[] = [];
let seq = 0;

function without<T>(rec: Record<string, T>, key: string): Record<string, T> {
  if (!(key in rec)) return rec;
  const { [key]: _gone, ...rest } = rec;
  return rest;
}

function inTimeOrder(list: VideoComment[]): VideoComment[] {
  // A stable sort: two comments at the same moment stay in the order they were written.
  return [...list].sort((a, b) => a.take - b.take || a.atSec - b.atSec);
}

function withList(byAgent: Record<string, VideoComment[]>, agentId: string, list: VideoComment[]): Record<string, VideoComment[]> {
  return list.length ? { ...byAgent, [agentId]: list } : without(byAgent, agentId);
}

export const useVideoComments = create<VideoCommentsState>((set, get) => ({
  byAgent: {},
  notes: {},
  add: (agentId, c) => {
    const next: VideoComment = { ...c, id: `video-comment-${++seq}` };
    const list = inTimeOrder([...(get().byAgent[agentId] ?? NONE), next]);
    set((s) => ({ byAgent: { ...s.byAgent, [agentId]: list } }));
    return next;
  },
  update: (agentId, id, patch) =>
    set((s) => {
      const list = s.byAgent[agentId];
      if (!list) return s;
      return { byAgent: { ...s.byAgent, [agentId]: inTimeOrder(list.map((c) => (c.id === id ? { ...c, ...patch } : c))) } };
    }),
  remove: (agentId, id) =>
    set((s) => {
      const list = s.byAgent[agentId];
      if (!list) return s;
      return { byAgent: withList(s.byAgent, agentId, list.filter((c) => c.id !== id)) };
    }),
  setNote: (agentId, note) => set((s) => ({ notes: note ? { ...s.notes, [agentId]: note } : without(s.notes, agentId) })),
  clear: (agentId, take) =>
    set((s) => {
      const list = s.byAgent[agentId] ?? NONE;
      const byAgent = take === undefined ? without(s.byAgent, agentId) : withList(s.byAgent, agentId, list.filter((c) => c.take !== take));
      return { byAgent, notes: without(s.notes, agentId) };
    }),
  reset: () => set({ byAgent: {}, notes: {} }),
}));

/** An agent's unsent video comments, every take, in time order (a stable empty list when there are none). */
export function useAgentVideoComments(agentId: string): VideoComment[] {
  return useVideoComments((s) => s.byAgent[agentId] ?? NONE);
}

// An agent that is removed or archived leaves the store; its comments go with it.
useAgents.subscribe((state, prev) => {
  if (state.byId === prev.byId) return;
  const { byAgent, notes, clear } = useVideoComments.getState();
  for (const id of new Set([...Object.keys(byAgent), ...Object.keys(notes)])) if (!state.byId[id]) clear(id);
});
