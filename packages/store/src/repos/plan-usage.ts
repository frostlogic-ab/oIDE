import { z } from 'zod';
import { cachedStatement, type Database } from '../db.js';
import { num, type Row } from '../util.js';

/**
 * One reading of a plan window (`plan_usage_samples`, migration 17): when, for which subscription (Autopilot's
 * `poolMemberKey`: `claude:default`, `claude:acc-…`, `codex`), which window (`five_hour`, `seven_day`, `10080m`…),
 * how much of it was used (0..1, a little over 1 when over the limit) and when it resets. Nothing else: no agent
 * ids, no paths. Local only.
 */
export const PlanUsageSample = z.object({
  ts: z.number().nonnegative().transform(Math.round),
  subscription: z.string().regex(/^(claude:[\w-]{1,64}|codex)$/),
  window: z.string().min(1).max(64),
  utilization: z.number().finite().min(0).max(10),
  resetsAt: z.number().nonnegative().transform(Math.round).optional(),
});
export type PlanUsageSample = z.infer<typeof PlanUsageSample>;

/** A reading equal to the last one of its subscription and window within this long is not stored again. */
export const PLAN_USAGE_REPEAT_MS = 10 * 60_000;

export class PlanUsageRepo {
  constructor(private readonly d: Database) {}

  /** Store a reading. Returns false when it repeats the last one of its subscription and window within 10 minutes. */
  add(sample: z.input<typeof PlanUsageSample>): boolean {
    const s = PlanUsageSample.parse(sample);
    const last = cachedStatement(
      this.d.db,
      'SELECT ts, utilization, resets_at FROM plan_usage_samples WHERE subscription = ? AND window = ? ORDER BY ts DESC, rowid DESC LIMIT 1',
    ).get(s.subscription, s.window) as Row | undefined;
    if (last && num(last.utilization) === s.utilization && num(last.resets_at) === s.resetsAt && s.ts - (num(last.ts) ?? 0) < PLAN_USAGE_REPEAT_MS) {
      return false;
    }
    cachedStatement(this.d.db, 'INSERT INTO plan_usage_samples (ts, subscription, window, utilization, resets_at) VALUES (?, ?, ?, ?, ?)').run(
      s.ts,
      s.subscription,
      s.window,
      s.utilization,
      s.resetsAt ?? null,
    );
    return true;
  }

  /** Readings from `ts` on, oldest first, optionally for one subscription and/or window. */
  since(ts: number, opts: { subscription?: string; window?: string } = {}): PlanUsageSample[] {
    const where: string[] = ['ts >= ?'];
    const args: Array<string | number> = [ts];
    if (opts.subscription !== undefined) {
      where.push('subscription = ?');
      args.push(opts.subscription);
    }
    if (opts.window !== undefined) {
      where.push('window = ?');
      args.push(opts.window);
    }
    const rows = this.d.db
      .prepare(`SELECT ts, subscription, window, utilization, resets_at FROM plan_usage_samples WHERE ${where.join(' AND ')} ORDER BY ts, rowid`)
      .all(...args) as Row[];
    return rows.map((r) => {
      const resetsAt = num(r.resets_at);
      return {
        ts: num(r.ts) ?? 0,
        subscription: String(r.subscription),
        window: String(r.window),
        utilization: num(r.utilization) ?? 0,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      };
    });
  }

  /** Delete readings older than `ts` (housekeeping keeps 90 days). Returns how many went. */
  deleteOlderThan(ts: number): number {
    return Number(cachedStatement(this.d.db, 'DELETE FROM plan_usage_samples WHERE ts < ?').run(ts).changes);
  }
}
