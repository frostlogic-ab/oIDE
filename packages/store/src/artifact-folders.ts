import { ARTIFACT_FOLDER_LIMITS, type ArtifactFolder, type ArtifactFolders } from '@oide/protocol';
import type { Database } from './db.js';
import { newId, type Row } from './util.js';

/** Why a folder change was refused (telemetry reason; the message is what the person reads). */
export type ArtifactFolderRefusal = 'bad_name' | 'name_taken' | 'cycle' | 'too_deep' | 'too_many' | 'unknown_folder' | 'unknown_artifact';

export class ArtifactFolderError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid_input' | 'not_found' | 'conflict',
    readonly reason: ArtifactFolderRefusal,
  ) {
    super(message);
    this.name = 'ArtifactFolderError';
  }
}

interface FolderRow {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
}

const key = (name: string) => name.normalize('NFC').toLowerCase();

/**
 * Artifact folders (ADR 0053): the person's own organisation of the artifact library, in oIDE's database only.
 * Never in `artifact.json` or under `.oide/artifacts/`: a repo artifact travels by git, its folder does not (the
 * same reasoning as comment pins, `artifact-pins.ts`). Library-wide, nested at most 8 deep, at most 500 folders.
 * An artifact sits in at most one folder (no row: the root); its row goes with it (`ON DELETE CASCADE`).
 */
export class ArtifactFoldersRepo {
  constructor(
    private readonly d: Database,
    private readonly now: () => number = Date.now,
  ) {}

  /** Every folder (by name, case-insensitively) and the folder of each filed artifact. */
  list(): ArtifactFolders {
    const folders = [...this.rows().values()]
      .sort((a, b) => key(a.name).localeCompare(key(b.name)) || a.createdAt - b.createdAt)
      .map(toFolder);
    const placement: Record<string, string> = {};
    for (const r of this.d.db.prepare('SELECT artifact_id, folder_id FROM artifact_folder_items').all() as Row[]) placement[String(r.artifact_id)] = String(r.folder_id);
    return { folders, placement };
  }

  get(id: string): ArtifactFolder | undefined {
    const r = this.rows().get(id);
    return r ? toFolder(r) : undefined;
  }

  /** A new folder in `parentId` (else at the top). A name taken among its siblings gets ` 2`, ` 3`, …. */
  create(name: string, parentId?: string): ArtifactFolder {
    const clean = checkName(name);
    return this.d.transaction(() => {
      const rows = this.rows();
      if (rows.size >= ARTIFACT_FOLDER_LIMITS.folders) {
        throw new ArtifactFolderError(`The library has ${ARTIFACT_FOLDER_LIMITS.folders} folders, the most it can hold. Delete one first.`, 'invalid_input', 'too_many');
      }
      const parent = parentId === undefined ? null : this.require(rows, parentId).id;
      if (parent && depthOf(rows, parent) + 1 > ARTIFACT_FOLDER_LIMITS.depth) {
        throw new ArtifactFolderError(`Folders nest at most ${ARTIFACT_FOLDER_LIMITS.depth} deep.`, 'invalid_input', 'too_deep');
      }
      const row: FolderRow = { id: newId(), name: freeName(siblingKeys(rows, parent), clean), parentId: parent, createdAt: this.now() };
      this.d.db
        .prepare('INSERT INTO artifact_folders (id, name, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(row.id, row.name, row.parentId, row.createdAt, row.createdAt);
      return toFolder(row);
    });
  }

  /** A new name; one taken among its siblings (compared without case) is refused. */
  rename(id: string, name: string): ArtifactFolder {
    const clean = checkName(name);
    return this.d.transaction(() => {
      const rows = this.rows();
      const row = this.require(rows, id);
      if (siblingKeys(rows, row.parentId, id).has(key(clean))) throw taken(clean);
      this.d.db.prepare('UPDATE artifact_folders SET name = ?, updated_at = ? WHERE id = ?').run(clean, this.now(), id);
      return toFolder({ ...row, name: clean });
    });
  }

  /** Into `parentId` (`null`: the top). Refused for a cycle, past the depth limit, or onto a taken name. */
  move(id: string, parentId: string | null): ArtifactFolder {
    return this.d.transaction(() => {
      const rows = this.rows();
      const row = this.require(rows, id);
      const parent = parentId === null ? null : this.require(rows, parentId).id;
      if (parent === row.parentId) return toFolder(row);
      if (parent && (parent === id || ancestorsOf(rows, parent).includes(id))) {
        throw new ArtifactFolderError(`"${row.name}" cannot go inside itself.`, 'invalid_input', 'cycle');
      }
      if ((parent ? depthOf(rows, parent) : 0) + heightOf(rows, id) > ARTIFACT_FOLDER_LIMITS.depth) {
        throw new ArtifactFolderError(`Folders nest at most ${ARTIFACT_FOLDER_LIMITS.depth} deep: "${row.name}" and its folders would go deeper.`, 'invalid_input', 'too_deep');
      }
      if (siblingKeys(rows, parent, id).has(key(row.name))) throw taken(row.name);
      this.d.db.prepare('UPDATE artifact_folders SET parent_id = ?, updated_at = ? WHERE id = ?').run(parent, this.now(), id);
      return toFolder({ ...row, parentId: parent });
    });
  }

  /**
   * A folder and every folder under it, deepest first (the folder itself last), and the artifacts placed in any of
   * them, in every project (ADR 0053, amendment 2026-12-15: deleting a folder deletes what is in it).
   */
  subtree(id: string): { folders: string[]; artifacts: string[] } {
    const rows = this.rows();
    this.require(rows, id);
    const folders = subtreeOf(rows, id);
    const inTree = new Set(folders);
    const artifacts: string[] = [];
    for (const r of this.d.db.prepare('SELECT artifact_id, folder_id FROM artifact_folder_items').all() as Row[]) {
      if (inTree.has(String(r.folder_id))) artifacts.push(String(r.artifact_id));
    }
    return { folders, artifacts };
  }

  /**
   * Delete a folder's subtree once its artifacts are gone (main deletes them first, `ArtifactStore.delete`): deepest
   * first, in one transaction, keeping every folder that still holds an artifact or a kept folder (an artifact that
   * could not be deleted keeps its folder and the folders above it). The number of folders deleted.
   */
  deleteEmpty(id: string): number {
    return this.d.transaction(() => {
      const rows = this.rows();
      this.require(rows, id);
      const holds = this.d.db.prepare('SELECT 1 FROM artifact_folder_items WHERE folder_id = ? LIMIT 1');
      const hasChild = this.d.db.prepare('SELECT 1 FROM artifact_folders WHERE parent_id = ? LIMIT 1');
      const remove = this.d.db.prepare('DELETE FROM artifact_folders WHERE id = ?');
      let deleted = 0;
      for (const f of subtreeOf(rows, id)) {
        if (holds.get(f) || hasChild.get(f)) continue;
        remove.run(f);
        deleted++;
      }
      return deleted;
    });
  }

  /** File artifacts into a folder (`null`: back to the root). An id the library does not know refuses the lot. */
  place(artifactIds: readonly string[], folderId: string | null): void {
    const ids = [...new Set(artifactIds)];
    this.d.transaction(() => {
      if (folderId !== null) this.require(this.rows(), folderId);
      const known = this.d.db.prepare('SELECT 1 FROM artifacts WHERE id = ?');
      const unknown = ids.filter((x) => !known.get(x));
      if (unknown.length) {
        throw new ArtifactFolderError(unknown.length === 1 ? `Unknown artifact ${unknown[0]}` : `${unknown.length} unknown artifacts`, 'invalid_input', 'unknown_artifact');
      }
      if (folderId === null) {
        const out = this.d.db.prepare('DELETE FROM artifact_folder_items WHERE artifact_id = ?');
        for (const x of ids) out.run(x);
        return;
      }
      const put = this.d.db.prepare('INSERT INTO artifact_folder_items (artifact_id, folder_id) VALUES (?, ?) ON CONFLICT (artifact_id) DO UPDATE SET folder_id = excluded.folder_id');
      for (const x of ids) put.run(x, folderId);
    });
  }

  /** The folder an artifact sits in (`undefined`: the root). */
  folderOf(artifactId: string): string | undefined {
    const r = this.d.db.prepare('SELECT folder_id FROM artifact_folder_items WHERE artifact_id = ?').get(artifactId) as Row | undefined;
    return r ? String(r.folder_id) : undefined;
  }

  /**
   * The folder at a path of names from the top (`["Clients", "Acme"]`), made where missing (an agent's
   * `artifacts_create` with `folder`). Each name follows the store's rules and matches an existing sibling
   * without case; the limits (depth, count) hold. All or nothing, in one transaction. `created`: folders made.
   */
  ensurePath(names: readonly string[]): { id: string; created: number } {
    if (!names.length) throw new ArtifactFolderError('Give at least one folder name.', 'invalid_input', 'bad_name');
    if (names.length > ARTIFACT_FOLDER_LIMITS.depth) throw new ArtifactFolderError(`Folders nest at most ${ARTIFACT_FOLDER_LIMITS.depth} deep.`, 'invalid_input', 'too_deep');
    const clean = names.map(checkName);
    return this.d.transaction(() => {
      const rows = this.rows();
      let parent: string | null = null;
      let created = 0;
      for (const name of clean) {
        const found = [...rows.values()].find((r) => r.parentId === parent && key(r.name) === key(name));
        if (found) {
          parent = found.id;
          continue;
        }
        if (rows.size >= ARTIFACT_FOLDER_LIMITS.folders) {
          throw new ArtifactFolderError(`The library has ${ARTIFACT_FOLDER_LIMITS.folders} folders, the most it can hold.`, 'invalid_input', 'too_many');
        }
        const at = this.now();
        const row: FolderRow = { id: newId(), name, parentId: parent, createdAt: at };
        this.d.db.prepare('INSERT INTO artifact_folders (id, name, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(row.id, row.name, row.parentId, at, at);
        rows.set(row.id, row);
        parent = row.id;
        created++;
      }
      return { id: parent!, created };
    });
  }

  /** Names from the top down to `folderId` (`[]` for an unknown folder). */
  pathOf(folderId: string): string[] {
    return pathIn(this.rows(), folderId);
  }

  /** The path of names of every filed artifact's folder (artifacts at the root are left out). */
  artifactPaths(): Record<string, string[]> {
    const rows = this.rows();
    const out: Record<string, string[]> = {};
    for (const r of this.d.db.prepare('SELECT artifact_id, folder_id FROM artifact_folder_items').all() as Row[]) {
      const path = pathIn(rows, String(r.folder_id));
      if (path.length) out[String(r.artifact_id)] = path;
    }
    return out;
  }

  private rows(): Map<string, FolderRow> {
    const out = new Map<string, FolderRow>();
    for (const r of this.d.db.prepare('SELECT id, name, parent_id, created_at FROM artifact_folders').all() as Row[]) {
      out.set(String(r.id), { id: String(r.id), name: String(r.name), parentId: r.parent_id === null ? null : String(r.parent_id), createdAt: Number(r.created_at) });
    }
    return out;
  }

  private require(rows: Map<string, FolderRow>, id: string): FolderRow {
    const r = rows.get(id);
    if (!r) throw new ArtifactFolderError(`Unknown folder ${id}`, 'not_found', 'unknown_folder');
    return r;
  }
}

function toFolder(r: FolderRow): ArtifactFolder {
  return { id: r.id, name: r.name, ...(r.parentId ? { parentId: r.parentId } : {}), createdAt: r.createdAt };
}

function checkName(name: string): string {
  const clean = name.trim();
  if (!clean || clean.length > ARTIFACT_FOLDER_LIMITS.name) {
    throw new ArtifactFolderError(`A folder name has 1 to ${ARTIFACT_FOLDER_LIMITS.name} characters.`, 'invalid_input', 'bad_name');
  }
  return clean;
}

function taken(name: string): ArtifactFolderError {
  return new ArtifactFolderError(`There is already a folder named "${name}" here.`, 'conflict', 'name_taken');
}

/** Names (case-folded) of the folders in `parent`, leaving out `except`. */
function siblingKeys(rows: Map<string, FolderRow>, parent: string | null, except?: string): Set<string> {
  const out = new Set<string>();
  for (const r of rows.values()) if (r.parentId === parent && r.id !== except) out.add(key(r.name));
  return out;
}

/** `name`, else `name 2`, `name 3`, … (the base shortened so the whole stays within the limit). */
function freeName(taken: Set<string>, name: string): string {
  if (!taken.has(key(name))) return name;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const candidate = `${name.slice(0, ARTIFACT_FOLDER_LIMITS.name - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(key(candidate))) return candidate;
  }
}

/** Ancestors of `id`, nearest first (bounded, so a damaged table cannot loop). */
function ancestorsOf(rows: Map<string, FolderRow>, id: string): string[] {
  const out: string[] = [];
  let cur = rows.get(id)?.parentId ?? null;
  while (cur && out.length <= ARTIFACT_FOLDER_LIMITS.folders && !out.includes(cur)) {
    out.push(cur);
    cur = rows.get(cur)?.parentId ?? null;
  }
  return out;
}

/** Names from the top down to `id` (`[]` when unknown). */
function pathIn(rows: Map<string, FolderRow>, id: string): string[] {
  const row = rows.get(id);
  if (!row) return [];
  return [...ancestorsOf(rows, id).reverse().map((a) => rows.get(a)?.name ?? ''), row.name];
}

/** `id` and every folder under it, deepest first (children before their parent, `id` last; bounded against a damaged table). */
function subtreeOf(rows: Map<string, FolderRow>, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (f: string) => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const r of rows.values()) if (r.parentId === f) walk(r.id);
    out.push(f);
  };
  walk(id);
  return out;
}

/** Depth of a folder: 1 at the top. */
function depthOf(rows: Map<string, FolderRow>, id: string): number {
  return ancestorsOf(rows, id).length + 1;
}

/** Levels of the subtree under and including `id`: 1 for a folder with no subfolders. */
function heightOf(rows: Map<string, FolderRow>, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0;
  seen.add(id);
  let deepest = 0;
  for (const r of rows.values()) if (r.parentId === id) deepest = Math.max(deepest, heightOf(rows, r.id, seen));
  return deepest + 1;
}
