import type { ArtifactMeta, MessageAttachment } from '@oide/protocol';
import type { SketchScene } from '../../lib/sketch';
import { useAgents } from '../../stores/agents';

/**
 * Unsent composer text per agent. The Composer remounts when the user switches agents or leaves
 * Focus, so what they typed would be lost; keeping it here (in memory, renderer lifetime) lets it
 * come back. Empty text is never stored.
 */
const drafts = new Map<string, string>();
/** Composers showing an agent's draft, told when it changes from outside (a send that finished after a remount). */
const listeners = new Set<(agentId: string, text: string) => void>();

export function onDraftChange(fn: (agentId: string, text: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getDraft(agentId: string): string {
  return drafts.get(agentId) ?? '';
}

export function setDraft(agentId: string, text: string, notify = false): void {
  if (text === '') drafts.delete(agentId);
  else drafts.set(agentId, text);
  if (notify) for (const fn of listeners) fn(agentId, text);
}

export function clearDraft(agentId: string, notify = false): void {
  setDraft(agentId, '', notify);
}

/**
 * The first message to an artifact's agent before a conversation exists (the Agent panel's start
 * composer): its text, attachments and attached artifacts, per artifact, so switching artifact or screen keeps a long brief
 * and its sketches. In memory only (renderer lifetime), like the agents' drafts; attachments (image
 * bytes, picked paths) and sketch scenes are never written anywhere. An empty draft is never stored.
 */
export interface FirstMessageDraft {
  text: string;
  items: ReadonlyArray<{ key: string; attachment: MessageAttachment }>;
  sketches: Readonly<Record<string, SketchScene>>;
  /** Other artifacts picked with Attach artifact (they go as the start's `context`). */
  artifacts?: ReadonlyArray<ArtifactMeta>;
}
const firstMessages = new Map<string, FirstMessageDraft>();

export function getFirstMessageDraft(artifactId: string): FirstMessageDraft | undefined {
  return firstMessages.get(artifactId);
}

export function setFirstMessageDraft(artifactId: string, draft: FirstMessageDraft): void {
  if (draft.text === '' && draft.items.length === 0 && !draft.artifacts?.length) firstMessages.delete(artifactId);
  else firstMessages.set(artifactId, draft);
}

export function clearFirstMessageDraft(artifactId: string): void {
  firstMessages.delete(artifactId);
}

/** Forget every draft (tests: the map is module-level and outlives each render). */
export function resetDrafts(): void {
  drafts.clear();
  firstMessages.clear();
  listeners.clear();
}

// An agent that is removed or archived leaves the store; its draft goes with it.
useAgents.subscribe((state, prev) => {
  if (drafts.size === 0 || state.byId === prev.byId) return;
  for (const id of Object.keys(prev.byId)) if (!state.byId[id]) drafts.delete(id);
});
