import { z } from 'zod';
import { FlowChecksList, FlowEventKind, FlowOideVersion } from '@oide/protocol';
import { cachedStatement, type Database } from '../db.js';
import { num, opt, type Row } from '../util.js';

/**
 * Moments of an agent's flow (`flow_events`, migration 6): what the Usage screen's Flow section and
 * the board header compute lead time, waiting time, first-pass yield and fix rounds from. Ids, kinds,
 * times and one small number only. Rows go with their agent (foreign key, ON DELETE CASCADE): "Delete
 * permanently" and removing the project drop them; archiving keeps them. Local only.
 */
const RefId = z.string().min(1).max(128);
export const FlowEvent = z.object({
  agentId: RefId,
  projectId: RefId,
  kind: FlowEventKind,
  at: z.number().int().nonnegative(),
  /** Rounds for gate ends, tokens for `merged`. */
  value: z.number().int().nonnegative().optional(),
  boardId: RefId.optional(),
  cardId: RefId.optional(),
  /** Gate ends (migration 10): the oIDE version that ran the gate, and the short hash of the checks list it used. */
  oideVersion: FlowOideVersion.optional(),
  checksList: FlowChecksList.optional(),
});
export type FlowEvent = z.infer<typeof FlowEvent>;

function toEvent(r: Row): FlowEvent | undefined {
  const parsed = FlowEvent.safeParse({
    agentId: r.agent_id,
    projectId: r.project_id,
    kind: r.kind,
    at: num(r.at),
    value: opt(num(r.value)),
    boardId: opt(r.board_id as string | null),
    cardId: opt(r.card_id as string | null),
    oideVersion: opt(r.oide_version as string | null),
    checksList: opt(r.checks_list as string | null),
  });
  return parsed.success ? parsed.data : undefined;
}

const COLUMNS = 'agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list';

export class FlowRepo {
  constructor(private readonly d: Database) {}

  /**
   * Record a moment. Nothing is written for an agent without a row (a removed agent, or one whose row
   * is not written yet), so a late hook never fails. With `once`, nothing is written either when the
   * agent already has an event of that kind (`started`, `card_started` for the same card). True when written.
   */
  add(input: z.input<typeof FlowEvent>, opts: { once?: boolean } = {}): boolean {
    const e = FlowEvent.parse(input);
    const args = [e.agentId, e.projectId, e.kind, e.at, e.value ?? null, e.boardId ?? null, e.cardId ?? null, e.oideVersion ?? null, e.checksList ?? null, e.agentId];
    const once = opts.once ? ' AND NOT EXISTS (SELECT 1 FROM flow_events WHERE agent_id = ? AND kind = ? AND COALESCE(card_id, \'\') = ?)' : '';
    const sql = `INSERT INTO flow_events (${COLUMNS}) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM agents WHERE id = ?)${once}`;
    const run = cachedStatement(this.d.db, sql);
    const res = opts.once ? run.run(...args, e.agentId, e.kind, e.cardId ?? '') : run.run(...args);
    return Number(res.changes) > 0;
  }

  /** Delete an agent's events (all of them, or only these kinds). Returns how many went. */
  deleteAgent(agentId: string, kinds?: readonly FlowEvent['kind'][]): number {
    if (!kinds) return Number(cachedStatement(this.d.db, 'DELETE FROM flow_events WHERE agent_id = ?').run(agentId).changes);
    if (!kinds.length) return 0;
    const list = kinds.map((k) => FlowEventKind.parse(k));
    return Number(this.d.db.prepare(`DELETE FROM flow_events WHERE agent_id = ? AND kind IN (${list.map(() => '?').join(', ')})`).run(agentId, ...list).changes);
  }

  /** An agent's events, oldest first. */
  forAgent(agentId: string): FlowEvent[] {
    const rows = cachedStatement(this.d.db, `SELECT ${COLUMNS} FROM flow_events WHERE agent_id = ? ORDER BY at, id`).all(agentId) as Row[];
    return rows.flatMap((r) => toEvent(r) ?? []);
  }

  /**
   * Whole trails (every event, oldest first) of the agents with any event at or after `since`: a merge
   * in the range needs the start and approval that came before it.
   */
  trailsSince(since: number): FlowEvent[] {
    const rows = cachedStatement(
      this.d.db,
      `SELECT ${COLUMNS} FROM flow_events WHERE agent_id IN (SELECT DISTINCT agent_id FROM flow_events WHERE at >= ?) ORDER BY agent_id, at, id`,
    ).all(since) as Row[];
    return rows.flatMap((r) => toEvent(r) ?? []);
  }

  /** Whole trails of the agents started on a card of `boardId`. */
  trailsForBoard(boardId: string): FlowEvent[] {
    const rows = cachedStatement(
      this.d.db,
      `SELECT ${COLUMNS} FROM flow_events WHERE agent_id IN (SELECT DISTINCT agent_id FROM flow_events WHERE board_id = ?) ORDER BY agent_id, at, id`,
    ).all(boardId) as Row[];
    return rows.flatMap((r) => toEvent(r) ?? []);
  }
}
