import type { z } from 'zod';
import { Schedule } from '@oide/protocol';
import { fromJson, type Database } from '../db.js';
import { newId, type Row } from '../util.js';

/**
 * Schedules (ADR 0039, Schedules): saved Spawns with a time rule, in oIDE's own database only. A row
 * that no longer parses (an older or hand-edited file) is skipped, never trusted.
 */
export class SchedulesRepo {
  constructor(private readonly d: Database) {}

  private parse(r: Row | undefined): Schedule | undefined {
    if (!r) return undefined;
    const parsed = Schedule.safeParse(fromJson(r.data));
    return parsed.success ? parsed.data : undefined;
  }

  list(): Schedule[] {
    return (this.d.db.prepare('SELECT data FROM schedules ORDER BY created_at, id').all() as Row[]).flatMap(
      (r) => this.parse(r) ?? [],
    );
  }

  get(id: string): Schedule | undefined {
    return this.parse(
      this.d.db.prepare('SELECT data FROM schedules WHERE id = ?').get(id) as Row | undefined,
    );
  }

  /** Schedules that parse (what the person sees and can delete). */
  count(): number {
    return this.list().length;
  }

  /** Insert or replace a whole schedule (validated). A new one gets an id. */
  put(input: Omit<z.input<typeof Schedule>, 'id'> & { id?: string }): Schedule {
    const s = Schedule.parse({ ...input, id: input.id ?? `sch-${newId()}` });
    this.d.db
      .prepare(
        `INSERT INTO schedules (id, project_id, enabled, next_run_at, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, enabled = excluded.enabled, next_run_at = excluded.next_run_at, data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(
        s.id,
        s.spec.projectId,
        s.enabled ? 1 : 0,
        s.nextRunAt ?? null,
        JSON.stringify(s),
        s.createdAt,
        s.updatedAt,
      );
    return s;
  }

  remove(id: string): boolean {
    return this.d.db.prepare('DELETE FROM schedules WHERE id = ?').run(id).changes > 0;
  }
}
