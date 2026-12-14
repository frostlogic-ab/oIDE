/**
 * Drag and drop inside the Artifacts grid (screen-artifacts.md › Folders › Drag and drop): artifact cards and folder
 * tiles drag onto a folder tile, a breadcrumb segment or the "Up to <parent>" zone. The drag carries
 * `application/x-oide-artifacts` (`{ artifacts, folders }`), which the file drop (`drop.ts`) ignores. Pure helpers;
 * the screen (index.tsx) holds the drag and calls `artifacts.place` / `artifacts.folderMove`.
 */
import type { ArtifactFolders } from '@oide/protocol';
import { isDescendant } from './folders';

/** The internal drag's MIME type: never a file drop. */
export const ARTIFACTS_MIME = 'application/x-oide-artifacts';

/** How long a drag hovers a folder tile or a breadcrumb segment before it opens. */
export const AUTO_OPEN_MS = 700;

/** What one drag carries: artifact ids and folder ids. */
export interface DragItems {
  artifacts: string[];
  folders: string[];
}

const ids = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null);

/** The internal drag's data, or null when it is not one (a drop from elsewhere, a broken payload). */
export function parseDragItems(data: string | undefined): DragItems | null {
  if (!data) return null;
  try {
    const v = JSON.parse(data) as { artifacts?: unknown; folders?: unknown };
    const artifacts = ids(v.artifacts ?? []);
    const folders = ids(v.folders ?? []);
    return artifacts && folders && artifacts.length + folders.length > 0 ? { artifacts, folders } : null;
  } catch {
    return null;
  }
}

/** True when a drag carries the internal type (types are readable during the whole drag, data only on drop). */
export const isInternalDrag = (types: Iterable<string> | undefined | null): boolean => Array.from(types ?? []).includes(ARTIFACTS_MIME);

/** The folder an artifact sits in (undefined: the root; a folder that is gone is the root). */
export function folderOfArtifact(lib: ArtifactFolders, id: string): string | undefined {
  const at = lib.placement[id];
  return at !== undefined && lib.folders.some((f) => f.id === at) ? at : undefined;
}

/** The folder a folder sits in (undefined: the top). */
export const parentOfFolder = (lib: ArtifactFolders, id: string): string | undefined => lib.folders.find((f) => f.id === id)?.parentId ?? undefined;

/**
 * What would move onto `target` (undefined: the root), or null when the drop is refused: a folder onto itself or one
 * of its descendants, or nothing that is not already there.
 */
export function movesOnto(items: DragItems, target: string | undefined, lib: ArtifactFolders): DragItems | null {
  if (target !== undefined && !lib.folders.some((f) => f.id === target)) return null;
  if (target !== undefined && items.folders.some((f) => f === target || isDescendant(lib.folders, target, f))) return null;
  const artifacts = items.artifacts.filter((a) => folderOfArtifact(lib, a) !== target);
  const folders = items.folders.filter((f) => lib.folders.some((x) => x.id === f) && parentOfFolder(lib, f) !== target);
  return artifacts.length + folders.length > 0 ? { artifacts, folders } : null;
}

/** Where each moved thing was, so Undo can put it back. */
export interface MoveOrigin {
  artifacts: Array<{ id: string; folderId: string | undefined }>;
  folders: Array<{ id: string; parentId: string | undefined }>;
}

export const originOf = (moves: DragItems, lib: ArtifactFolders): MoveOrigin => ({
  artifacts: moves.artifacts.map((id) => ({ id, folderId: folderOfArtifact(lib, id) })),
  folders: moves.folders.map((id) => ({ id, parentId: parentOfFolder(lib, id) })),
});

/** The library after moving `moves` into `target` (undefined: the root), shown before main answers. */
export function applyMove(lib: ArtifactFolders, moves: DragItems, target: string | undefined): ArtifactFolders {
  const placement = { ...lib.placement };
  for (const id of moves.artifacts) {
    if (target === undefined) delete placement[id];
    else placement[id] = target;
  }
  const moving = new Set(moves.folders);
  const folders = lib.folders.map((f) => {
    if (!moving.has(f.id)) return f;
    const { parentId: _was, ...rest } = f;
    return target === undefined ? rest : { ...rest, parentId: target };
  });
  return { folders, placement };
}

/** The library after putting things back where `origin` says they were. */
export function applyOrigin(lib: ArtifactFolders, origin: MoveOrigin): ArtifactFolders {
  let next = lib;
  for (const a of origin.artifacts) next = applyMove(next, { artifacts: [a.id], folders: [] }, a.folderId);
  for (const f of origin.folders) next = applyMove(next, { artifacts: [], folders: [f.id] }, f.parentId);
  return next;
}

/** Artifact ids grouped by the folder they go back to (one `artifacts.place` each). */
export function placeGroups(origin: MoveOrigin): Array<{ ids: string[]; folderId: string | null }> {
  const by = new Map<string | null, string[]>();
  for (const a of origin.artifacts) {
    const key = a.folderId ?? null;
    by.set(key, [...(by.get(key) ?? []), a.id]);
  }
  return [...by].map(([folderId, ids]) => ({ ids, folderId }));
}

/** "Checkout", or "3 items". */
export function dragLabel(count: number, title: string | undefined): string {
  return count === 1 && title ? title : `${count} items`;
}

/**
 * The drag image: a small chip with the title or "N items" (design tokens: card, accent border). Removed once the
 * browser has taken its picture.
 */
export function setDragChip(dt: DataTransfer, label: string): void {
  if (typeof dt.setDragImage !== 'function' || typeof document === 'undefined') return;
  const chip = document.createElement('div');
  chip.textContent = label;
  Object.assign(chip.style, {
    position: 'fixed',
    top: '-1000px',
    left: '-1000px',
    maxWidth: '260px',
    padding: '6px 10px',
    borderRadius: '8px',
    border: '1px solid #7AA2F7',
    background: '#15181D',
    color: '#E6E8EB',
    font: '600 12.5px Inter, system-ui, sans-serif',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  });
  document.body.appendChild(chip);
  dt.setDragImage(chip, 12, 12);
  setTimeout(() => chip.remove(), 0);
}
