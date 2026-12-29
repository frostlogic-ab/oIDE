import { basename } from 'node:path';
import { ORCHESTRATOR_HOME_ID, Project } from '@oide/protocol';
import type { Database } from '../db.js';
import { newId, num, pathKey, str, type Row } from '../util.js';

function toProject(r: Row): Project {
  return Project.parse({ id: r.id, name: r.name, path: r.path, trusted: num(r.trusted) === 1, createdAt: num(r.created_at) });
}

/** Every read and write of the person's projects leaves out the orchestrator's home. */
const OWN = `id <> '${ORCHESTRATOR_HOME_ID}'`;
/** `path_key` of the home: no folder's key, so opening a project never finds it or collides with it. */
const HOME_KEY = 'oide:orchestrator';

/**
 * The person's projects. The table also holds one reserved row, the orchestrator's home (`orchestratorHome`): only that
 * method answers with it, so nothing that lists, counts, trusts or removes projects can reach it.
 */
export class ProjectsRepo {
  constructor(private readonly d: Database) {}

  list(): Project[] {
    return (this.d.db.prepare(`SELECT * FROM projects WHERE ${OWN} ORDER BY COALESCE(last_opened_at, created_at) DESC`).all() as Row[]).map(toProject);
  }

  get(id: string): Project | undefined {
    const r = this.d.db.prepare(`SELECT * FROM projects WHERE id = ? AND ${OWN}`).get(id) as Row | undefined;
    return r ? toProject(r) : undefined;
  }

  byPath(path: string): Project | undefined {
    const r = this.d.db.prepare(`SELECT * FROM projects WHERE path_key = ? AND ${OWN}`).get(pathKey(path)) as Row | undefined;
    return r ? toProject(r) : undefined;
  }

  /** Add a project, or return the existing one for the same folder (and mark it opened). */
  open(path: string, opts: { name?: string; trusted?: boolean; now?: number } = {}): Project {
    const now = opts.now ?? Date.now();
    const existing = this.byPath(path);
    if (existing) {
      this.d.db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(now, existing.id);
      return existing;
    }
    const id = newId();
    this.d.db
      .prepare('INSERT INTO projects (id, name, path, path_key, trusted, created_at, last_opened_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, opts.name ?? basename(path), path, pathKey(path), opts.trusted ? 1 : 0, now, now);
    return this.get(id)!;
  }

  setTrusted(id: string, trusted: boolean): Project {
    const r = this.d.db.prepare(`UPDATE projects SET trusted = ? WHERE id = ? AND ${OWN}`).run(trusted ? 1 : 0, id);
    if (!r.changes) throw new Error(`Unknown project ${id}`);
    return this.get(id)!;
  }

  rename(id: string, name: string): Project {
    this.d.db.prepare(`UPDATE projects SET name = ? WHERE id = ? AND ${OWN}`).run(name, id);
    const p = this.get(id);
    if (!p) throw new Error(`Unknown project ${id}`);
    return p;
  }

  /** Removes the project and (cascade) its agents, events and review threads. Files on disk are untouched. */
  remove(id: string): boolean {
    return this.d.db.prepare(`DELETE FROM projects WHERE id = ? AND ${OWN}`).run(id).changes > 0;
  }

  lastOpenedAt(id: string): number | undefined {
    const r = this.d.db.prepare(`SELECT last_opened_at FROM projects WHERE id = ? AND ${OWN}`).get(id) as Row | undefined;
    return r ? num(r.last_opened_at) : undefined;
  }

  pathOf(id: string): string | undefined {
    const r = this.d.db.prepare(`SELECT path FROM projects WHERE id = ? AND ${OWN}`).get(id) as Row | undefined;
    return r ? str(r.path) : undefined;
  }

  /** The orchestrator's home (ADR 0059), on its scratch folder: made when needed, never trusted. */
  orchestratorHome(path: string): Project {
    this.d.db
      .prepare(
        `INSERT INTO projects (id, name, path, path_key, trusted, created_at) VALUES (?, 'Orchestrator', ?, ?, 0, ?)
         ON CONFLICT (id) DO UPDATE SET path = excluded.path, trusted = 0`,
      )
      .run(ORCHESTRATOR_HOME_ID, path, HOME_KEY, Date.now());
    return toProject(this.d.db.prepare('SELECT * FROM projects WHERE id = ?').get(ORCHESTRATOR_HOME_ID) as Row);
  }
}
