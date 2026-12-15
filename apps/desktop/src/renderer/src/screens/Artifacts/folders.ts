/**
 * Artifact folders on the Artifacts screen (ADR 0053, screen-artifacts.md › Folders): pure helpers over the
 * `artifacts.folders` answer. A folder id of `undefined` is the root. `placement` maps an artifact id to its
 * folder; an artifact missing from it (or placed in a folder that is gone) sits at the root.
 */
import type { ArtifactFolder, ArtifactMeta } from '@oide/protocol';

export type FolderPlacement = Record<string, string>;

/** Names in the person's order: without case, and "Sprint 2" before "Sprint 10". */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The folders directly in `parentId` (the root when absent), sorted by name with numbers in order. */
export function childrenOf(folders: readonly ArtifactFolder[], parentId?: string | null): ArtifactFolder[] {
  return folders.filter((f) => (f.parentId ?? undefined) === (parentId ?? undefined)).sort((a, b) => byName.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

/** The folders from the top down to `id` (itself last), for the breadcrumb. Empty for the root or an unknown id. */
export function pathOf(folders: readonly ArtifactFolder[], id: string | null | undefined): ArtifactFolder[] {
  if (!id) return [];
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: ArtifactFolder[] = [];
  const seen = new Set<string>();
  for (let f = byId.get(id); f && !seen.has(f.id); f = f.parentId ? byId.get(f.parentId) : undefined) {
    seen.add(f.id);
    out.unshift(f);
  }
  return out;
}

/** True when folder `a` sits somewhere inside folder `b` (not `b` itself). */
export function isDescendant(folders: readonly ArtifactFolder[], a: string, b: string): boolean {
  if (a === b) return false;
  return pathOf(folders, a).some((f) => f.id === b);
}

/** "Clients › Acme": where an artifact sits (empty at the root). */
export function folderLabel(folders: readonly ArtifactFolder[], id: string | null | undefined): string {
  return pathOf(folders, id)
    .map((f) => f.name)
    .join(' › ');
}

/**
 * How many of `visible` (the artifacts that match the screen's filters) sit in `folderId` or any folder below it.
 * `folders` tells which folders are below; without it, only the folder itself counts.
 */
export function countIn(folderId: string, placement: FolderPlacement, visible: readonly ArtifactMeta[], folders: readonly ArtifactFolder[] = []): number {
  const parent = new Map(folders.map((f) => [f.id, f.parentId]));
  /** Memo of "is this folder `folderId` or inside it", so a deep tree is walked once per folder. */
  const inside = new Map<string, boolean>([[folderId, true]]);
  const within = (id: string | undefined): boolean => {
    const trail: string[] = [];
    let hit = false;
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
      const known = inside.get(cur);
      if (known !== undefined) {
        hit = known;
        break;
      }
      if (trail.includes(cur)) break;
      trail.push(cur);
    }
    for (const t of trail) inside.set(t, hit);
    return hit;
  };
  let n = 0;
  for (const a of visible) {
    const at = placement[a.id];
    if (at !== undefined && within(at)) n++;
  }
  return n;
}

/**
 * The artifacts of `list` placed directly in `folderId` (the root when absent). With `folders`, an artifact placed in
 * a folder that no longer exists counts as at the root.
 */
export function artifactsIn(folderId: string | null | undefined, list: readonly ArtifactMeta[], placement: FolderPlacement, folders?: readonly ArtifactFolder[]): ArtifactMeta[] {
  const known = folders ? new Set(folders.map((f) => f.id)) : null;
  const where = (a: ArtifactMeta): string | undefined => {
    const at = placement[a.id];
    return at !== undefined && (!known || known.has(at)) ? at : undefined;
  };
  return list.filter((a) => where(a) === (folderId ?? undefined));
}

/** "1 artifact", "3 artifacts". */
export function artifactCount(n: number): string {
  return `${n} ${n === 1 ? 'artifact' : 'artifacts'}`;
}

/** The ids of `id` and every folder below it (Move to folder… disables them for a folder: it cannot go into itself). */
export function subtreeOf(folders: readonly ArtifactFolder[], id: string): Set<string> {
  const out = new Set<string>([id]);
  for (const f of folders) if (isDescendant(folders, f.id, id)) out.add(f.id);
  return out;
}

/** One row of Move to folder…'s tree: a folder and how deep it sits (0 at the top). */
export interface FolderRow {
  folder: ArtifactFolder;
  depth: number;
}

/**
 * Every folder as a tree, parents before children, siblings by name (`childrenOf`). With a `query`, only the folders
 * whose name holds it (without case) and their parents, so a match is shown where it sits.
 */
export function folderTree(folders: readonly ArtifactFolder[], query = ''): FolderRow[] {
  const q = query.trim().toLowerCase();
  const keep = new Set<string>();
  if (q) for (const f of folders) if (f.name.toLowerCase().includes(q)) for (const p of pathOf(folders, f.id)) keep.add(p.id);
  const out: FolderRow[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string | undefined, depth: number) => {
    for (const f of childrenOf(folders, parentId)) {
      if (seen.has(f.id) || (q && !keep.has(f.id))) continue;
      seen.add(f.id);
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(undefined, 0);
  return out;
}

/** "3 artifacts and 2 folders", "1 artifact", "2 folders" (what a folder holds, for Delete folder…). */
export function contentsPhrase(artifacts: number, folders: number): string {
  const f = `${folders} ${folders === 1 ? 'folder' : 'folders'}`;
  return artifacts && folders ? `${artifactCount(artifacts)} and ${f}` : artifacts ? artifactCount(artifacts) : f;
}

/**
 * Delete folder…'s text under its title "Delete <name>?" (ADR 0053 amendment 2026-12-15: what is in it is deleted, in
 * every project, not only what the filters show). Nothing for an empty folder: the title alone asks.
 */
export function folderDeleteText(artifacts: number, folders: number): string | undefined {
  if (!artifacts && !folders) return undefined;
  return `This deletes ${contentsPhrase(artifacts, folders)} in it${artifacts ? ', in every project' : ''}. This cannot be undone.`;
}

/** "2 are in a repository: …" when some of what goes are repo artifacts. */
export function repoRemovalNote(repoArtifacts: number): string | undefined {
  if (!repoArtifacts) return undefined;
  return repoArtifacts === 1
    ? '1 is in a repository: its removal waits in Source Control until you commit it.'
    : `${repoArtifacts} are in a repository: their removal waits in Source Control until you commit it.`;
}

/** The danger button: "Delete folder and 3 artifacts", or "Delete folder" when no artifact goes with it. */
export function folderDeleteLabel(artifacts: number): string {
  return artifacts ? `Delete folder and ${artifactCount(artifacts)}` : 'Delete folder';
}
