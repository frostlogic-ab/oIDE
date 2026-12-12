/**
 * More actions › Move to repository… / Move to Personal… (screen-artifacts.md › Move between Personal
 * and the repository): the menu item of the Viewer and the BoardViewer. The dialog is
 * `MoveArtifactDialog` (Dialogs.tsx); main does the move (`artifacts.move`).
 */
import type { AgentStatus, AgentSummary, ArtifactMeta } from '@oide/protocol';
import type { MenuItem } from '@oide/ui';

export type MoveTarget = 'repo' | 'app-data';

/** Where the item moves the artifact: a repo artifact to Personal, anything else into the repository. */
export const moveTarget = (meta: Pick<ArtifactMeta, 'location'>): MoveTarget => (meta.location === 'repo' ? 'app-data' : 'repo');

export const moveLabel = (meta: Pick<ArtifactMeta, 'location'>): string => (moveTarget(meta) === 'repo' ? 'Move to repository…' : 'Move to Personal…');

/** An agent that may still write to the artifact's folder (main's `WORKING`, services/artifact-agent.ts). */
const WORKING: ReadonlySet<AgentStatus> = new Set(['queued', 'starting', 'running', 'needs-permission']);

/** Why the move cannot go now (main refuses it with `busy` too), or undefined. */
export function moveBlocked(meta: Pick<ArtifactMeta, 'id' | 'title' | 'retrieval'>, agents: Iterable<AgentSummary>): string | undefined {
  if (meta.retrieval?.status === 'retrieving') return `${meta.title} is being retrieved. Move it once the retrieval ends.`;
  for (const a of agents) {
    if (a.artifactId === meta.id && !a.archived && WORKING.has(a.status)) return `${a.title} is still working on this artifact. Move it once its turn ends.`;
  }
  return undefined;
}

/**
 * The More actions item, or none: a linked artifact with no files yet (version 0, its retrieval not
 * done) has nothing to move. Disabled, with the reason as its title, while it cannot go.
 */
export function moveMenuItems(meta: ArtifactMeta, agents: Iterable<AgentSummary>, onMove: () => void): MenuItem[] {
  if (meta.version === 0 && (meta.importedFrom || meta.retrieval)) return [];
  const blocked = moveBlocked(meta, agents);
  return [{ id: 'move', label: moveLabel(meta), disabled: blocked !== undefined, ...(blocked ? { title: blocked } : {}), onSelect: onMove }];
}

/** Where it lives, as the headers and the grid say it: "in the repo" or "personal". */
export const whereLabel = (meta: Pick<ArtifactMeta, 'location'>): string => (meta.location === 'repo' ? 'in the repo' : 'personal');

/** A header's or a card's "<project> · in the repo", or "Personal" for an artifact with no project. */
export const placeLabel = (meta: Pick<ArtifactMeta, 'location'>, projectName: string): string => (projectName ? `${projectName} · ${whereLabel(meta)}` : 'Personal');
