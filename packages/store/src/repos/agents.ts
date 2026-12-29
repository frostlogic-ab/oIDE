import { z } from 'zod';
import { AgentSpec, AgentStatus, AgentSummary, ArchiveReason, Id, MessageAttachment, ORCHESTRATOR_HOME_ID, SubagentInfo, UserMessage, repairAgentSummary, type AgentKind, type AgentSpecInput } from '@oide/protocol';
import { cachedStatement, fromJson, toJson, type Database } from '../db.js';
import { num, opt, type Row } from '../util.js';

/** One row of `agents`: the spec it was spawned with plus where it runs and its latest summary. */
export const AgentRecord = z.object({
  id: Id,
  projectId: Id,
  title: z.string(),
  spec: AgentSpec,
  status: AgentStatus,
  branch: z.string().optional(),
  worktreePath: z.string().optional(),
  baseRef: z.string().optional(),
  sessionId: z.string().optional(),
  attemptGroup: Id.optional(),
  summary: AgentSummary.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  endedAt: z.number().optional(),
  /** Set while the agent is in the Archived view (migration 3). */
  archivedAt: z.number().optional(),
  archiveReason: ArchiveReason.optional(),
  mergeCommit: z.string().optional(),
});
export type AgentRecord = z.infer<typeof AgentRecord>;
export type NewAgent = Omit<z.input<typeof AgentRecord>, 'spec' | 'createdAt' | 'updatedAt' | 'title'> & {
  spec: AgentSpecInput;
  title?: string;
  createdAt?: number;
  updatedAt?: number;
};
export type AgentPatch = Partial<Omit<AgentRecord, 'id' | 'projectId' | 'createdAt' | 'spec'>>;

const ENDED: ReadonlySet<AgentStatus> = new Set(['stopped', 'error', 'done']);

/** A row that could not be read (bad spec JSON, a spec from a newer build, …); `list()` skips it. */
export interface SkippedAgentRow {
  id: string;
  error: string;
}

/** A row whose stored summary no longer matched the contract and was repaired on read. */
export interface RepairedAgentRow {
  id: string;
  dropped: string[];
  issues: string[];
}

function toRecord(r: Row, onRepair?: (rep: RepairedAgentRow) => void): AgentRecord {
  let summary: unknown = fromJson(r.summary);
  if (summary !== undefined) {
    const rep = repairAgentSummary(summary);
    if (rep.issues.length) onRepair?.({ id: String(r.id), dropped: rep.dropped, issues: rep.issues });
    // Unrepairable: keep the row (spec and columns) without its summary rather than lose the agent.
    summary = rep.summary;
  }
  return AgentRecord.parse({
    id: r.id,
    projectId: r.project_id,
    title: r.title,
    spec: fromJson(r.spec),
    status: r.status,
    branch: opt(r.branch),
    worktreePath: opt(r.worktree_path),
    baseRef: opt(r.base_ref),
    sessionId: opt(r.session_id),
    attemptGroup: opt(r.attempt_group),
    summary,
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
    endedAt: opt(num(r.ended_at)),
    archivedAt: opt(num(r.archived_at)),
    archiveReason: opt(r.archive_reason),
    mergeCommit: opt(r.merge_commit),
  });
}

const COLS: Record<keyof AgentPatch, string> = {
  title: 'title',
  status: 'status',
  branch: 'branch',
  worktreePath: 'worktree_path',
  baseRef: 'base_ref',
  sessionId: 'session_id',
  attemptGroup: 'attempt_group',
  summary: 'summary',
  updatedAt: 'updated_at',
  endedAt: 'ended_at',
  archivedAt: 'archived_at',
  archiveReason: 'archive_reason',
  mergeCommit: 'merge_commit',
};

/** Escape `%`, `_` and `!` for a LIKE pattern with ESCAPE '!'. */
function likeEscape(s: string): string {
  return s.replace(/[!%_]/g, (c) => `!${c}`);
}

export interface ArchivedPage {
  records: AgentRecord[];
  /** Matching archived agents in all pages. */
  total: number;
  nextCursor?: { at: number; id: string };
}

export class AgentsRepo {
  /** Rows the last `list()` / `listArchived()` could not read, and summaries it had to repair. */
  skipped: SkippedAgentRow[] = [];
  repaired: RepairedAgentRow[] = [];

  constructor(private readonly d: Database) {}

  /** Read rows one by one: one unreadable agent must never hide the others (2026-11-25). */
  private readRows(rows: Row[]): AgentRecord[] {
    this.skipped = [];
    this.repaired = [];
    const out: AgentRecord[] = [];
    for (const r of rows) {
      try {
        out.push(toRecord(r, (rep) => this.repaired.push(rep)));
      } catch (err) {
        this.skipped.push({ id: String(r.id), error: err instanceof z.ZodError ? err.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : (err as Error).message });
      }
    }
    return out;
  }

  insert(input: NewAgent): AgentRecord {
    const now = Date.now();
    const spec = AgentSpec.parse(input.spec);
    const rec = AgentRecord.parse({ ...input, spec, title: input.title ?? spec.title, attemptGroup: input.attemptGroup ?? spec.attemptGroup, createdAt: input.createdAt ?? now, updatedAt: input.updatedAt ?? now });
    this.d.db
      .prepare(
        `INSERT INTO agents (id, project_id, title, spec, status, branch, worktree_path, base_ref, session_id, attempt_group, summary, created_at, updated_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.id,
        rec.projectId,
        rec.title,
        JSON.stringify(rec.spec),
        rec.status,
        rec.branch ?? null,
        rec.worktreePath ?? null,
        rec.baseRef ?? null,
        rec.sessionId ?? null,
        rec.attemptGroup ?? null,
        toJson(rec.summary),
        rec.createdAt,
        rec.updatedAt,
        rec.endedAt ?? null,
      );
    return rec;
  }

  get(id: string): AgentRecord | undefined {
    const r = cachedStatement(this.d.db, 'SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
    if (!r) return undefined;
    try {
      return toRecord(r);
    } catch {
      return undefined;
    }
  }

  /** `archived`: true = only archived agents, false = only those on the Wall, unset = both. */
  list(filter: { projectId?: string; statuses?: AgentStatus[]; attemptGroup?: string; archived?: boolean } = {}): AgentRecord[] {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (filter.archived !== undefined) where.push(filter.archived ? 'archived_at IS NOT NULL' : 'archived_at IS NULL');
    if (filter.projectId) {
      where.push('project_id = ?');
      args.push(filter.projectId);
    }
    if (filter.attemptGroup) {
      where.push('attempt_group = ?');
      args.push(filter.attemptGroup);
    }
    if (filter.statuses?.length) {
      where.push(`status IN (${filter.statuses.map(() => '?').join(',')})`);
      args.push(...filter.statuses);
    }
    const sql = `SELECT * FROM agents ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at ASC`;
    return this.readRows(this.d.db.prepare(sql).all(...args) as Row[]);
  }

  /** The ids of every agent of a kind, archived ones included, oldest first (`orchestrator.thread`). */
  idsOfKind(kind: AgentKind): string[] {
    const rows = this.d.db.prepare("SELECT id FROM agents WHERE (CASE WHEN json_valid(spec) THEN json_extract(spec, '$.kind') END) = ? ORDER BY created_at ASC").all(kind) as Row[];
    return rows.map((r) => String(r.id));
  }

  /**
   * Archived agents, most recently archived first. `query` matches the title (case-insensitive for
   * ASCII); `cursor` is the last item of the previous page. `artifactAgents: false` leaves out agents
   * that worked on an artifact (`spec.artifactId`): the Wall's Archived view never lists them (ADR 0017,
   * amendment 2026-12-07). `artifactId` lists only that artifact's earlier conversations (its History).
   * A video export session (`spec.purpose: 'video-export'`, ADR 0052) is a Wall session, not a conversation:
   * the Wall's Archived view lists it and its design's History does not. An orchestrator agent is never listed: it
   * belongs to no project, and its thread is in the orchestrator's panel.
   */
  listArchived(opts: { projectId?: string; artifactId?: string; query?: string; limit?: number; cursor?: { at: number; id: string }; artifactAgents?: boolean } = {}): ArchivedPage {
    const where = ['archived_at IS NOT NULL', 'project_id <> ?'];
    const args: Array<string | number> = [ORCHESTRATOR_HOME_ID];
    // CASE: a row whose spec is not JSON stays in (the reader skips it) instead of failing the query.
    const artifactOf = "(CASE WHEN json_valid(spec) THEN json_extract(spec, '$.artifactId') END)";
    const video = "(CASE WHEN json_valid(spec) THEN json_extract(spec, '$.purpose') END) IS 'video-export'";
    if (opts.artifactId) {
      where.push(`${artifactOf} = ?`, `NOT (${video})`);
      args.push(opts.artifactId);
    } else if (opts.artifactAgents === false) where.push(`(${artifactOf} IS NULL OR ${video})`);
    if (opts.projectId) {
      where.push('project_id = ?');
      args.push(opts.projectId);
    }
    const q = opts.query?.trim();
    if (q) {
      where.push("title LIKE ? ESCAPE '!'");
      args.push(`%${likeEscape(q)}%`);
    }
    const total = num((this.d.db.prepare(`SELECT COUNT(*) AS n FROM agents WHERE ${where.join(' AND ')}`).get(...args) as Row).n) ?? 0;
    const pageWhere = [...where];
    const pageArgs = [...args];
    if (opts.cursor) {
      pageWhere.push('(archived_at < ? OR (archived_at = ? AND id < ?))');
      pageArgs.push(opts.cursor.at, opts.cursor.at, opts.cursor.id);
    }
    const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
    const rows = this.d.db.prepare(`SELECT * FROM agents WHERE ${pageWhere.join(' AND ')} ORDER BY archived_at DESC, id DESC LIMIT ?`).all(...pageArgs, limit + 1) as Row[];
    const records = this.readRows(rows.slice(0, limit));
    const last = rows.length > limit ? rows[limit - 1] : undefined;
    return { records, total, ...(last ? { nextCursor: { at: num(last.archived_at)!, id: String(last.id) } } : {}) };
  }

  /** Worktree folders still held by archived agents of a project (not orphans: they can be unarchived). */
  archivedWorktrees(projectId: string): string[] {
    const rows = this.d.db.prepare('SELECT worktree_path FROM agents WHERE project_id = ? AND archived_at IS NOT NULL AND worktree_path IS NOT NULL').all(projectId) as Row[];
    return rows.map((r) => String(r.worktree_path));
  }

  /**
   * Every branch name an agent of the project had, archived ones included. New worktrees never reuse
   * one: a forge still knows the old name's pull request, and finds it for the new agent.
   */
  usedBranches(projectId: string): string[] {
    const rows = this.d.db.prepare('SELECT DISTINCT branch FROM agents WHERE project_id = ? AND branch IS NOT NULL').all(projectId) as Row[];
    return rows.map((r) => String(r.branch));
  }

  /** Archived agents of a project that had a branch or a worktree (Settings › Projects › Agent branches and worktrees). */
  archivedCheckouts(projectId: string): Array<{ id: string; title: string; branch?: string; worktreePath?: string }> {
    const rows = this.d.db
      .prepare('SELECT id, title, branch, worktree_path FROM agents WHERE project_id = ? AND archived_at IS NOT NULL AND (branch IS NOT NULL OR worktree_path IS NOT NULL)')
      .all(projectId) as Row[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      ...(r.branch != null ? { branch: String(r.branch) } : {}),
      ...(r.worktree_path != null ? { worktreePath: String(r.worktree_path) } : {}),
    }));
  }

  update(id: string, patch: AgentPatch): AgentRecord {
    this.write(id, patch);
    return this.get(id)!;
  }

  /**
   * The UPDATE behind `update`, without reading the row back. `summaryParsed`: the patch's summary
   * already went through `AgentSummary.parse` (skip parsing it a second time).
   */
  private write(id: string, patch: AgentPatch, summaryParsed = false): void {
    const p: AgentPatch = { ...patch, updatedAt: patch.updatedAt ?? Date.now() };
    const sets: string[] = [];
    const args: Array<string | number | null> = [];
    // Ending stamps `ended_at` once: a later save of an agent that already ended (a summary refresh,
    // the worktree cleanup) keeps the time it ended. SQLite evaluates SET expressions on the old row.
    if (p.status && ENDED.has(p.status) && p.endedAt === undefined) {
      delete p.endedAt;
      sets.push(`ended_at = CASE WHEN ended_at IS NOT NULL AND status IN (${[...ENDED].map(() => '?').join(', ')}) THEN ended_at ELSE ? END`);
      args.push(...ENDED, p.updatedAt!);
    }
    for (const [k, v] of Object.entries(p) as Array<[keyof AgentPatch, unknown]>) {
      const col = COLS[k];
      if (!col) continue;
      sets.push(`${col} = ?`);
      if (k === 'summary') args.push(v === undefined ? null : JSON.stringify(summaryParsed ? v : AgentSummary.parse(v)));
      else args.push(v === undefined ? null : (v as string | number));
    }
    if (!sets.length) return;
    // The column list comes from a fixed set of patch keys, so the cached statements stay few.
    const r = cachedStatement(this.d.db, `UPDATE agents SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
    if (!r.changes) throw new Error(`Unknown agent ${id}`);
  }

  /** Replace the stored spec (it changed while the agent ran, e.g. it named its task); mirrors the title column. */
  saveSpec(id: string, spec: AgentSpecInput): AgentRecord {
    const { attachments: _, ...s } = AgentSpec.parse(spec);
    const r = this.d.db.prepare('UPDATE agents SET spec = ?, title = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(s), s.title, Date.now(), id);
    if (!r.changes) throw new Error(`Unknown agent ${id}`);
    return this.get(id)!;
  }

  /** Persist the reduced tile state; also mirrors status, session, branch and worktree into columns. */
  saveSummary(summary: z.input<typeof AgentSummary>): AgentRecord {
    const id = this.writeSummary(summary);
    return this.get(id)!;
  }

  /**
   * `saveSummary` without reading the record back (returns the agent id). The live path saves a
   * summary after most agent events; re-reading and re-validating the whole row (spec and summary)
   * each time was work nobody used.
   */
  writeSummary(summary: z.input<typeof AgentSummary>): string {
    const s = AgentSummary.parse(summary);
    // The archive columns follow the summary: set while archived, cleared (NULL) once it is back on the Wall.
    const patch: AgentPatch = { summary: s, status: s.status, updatedAt: s.updatedAt, archivedAt: s.archived?.at, archiveReason: s.archived?.reason, mergeCommit: s.archived?.mergeCommit };
    // Only overwrite columns the summary knows about.
    if (s.title) patch.title = s.title;
    if (s.sessionId !== undefined) patch.sessionId = s.sessionId;
    if (s.branch !== undefined) patch.branch = s.branch;
    if (s.worktreePath !== undefined) patch.worktreePath = s.worktreePath;
    // Recycled for another agent (warm worktrees): the folder is no longer this one's.
    else if (s.archived?.worktreeRemoved) patch.worktreePath = undefined;
    if (s.baseRef !== undefined) patch.baseRef = s.baseRef;
    this.write(s.id, patch, true);
    return s.id;
  }

  /** Replace the messages that wait for the agent to start, oldest first; an empty list deletes them. */
  saveHeld(id: string, messages: readonly UserMessage[]): void {
    if (!messages.length) this.d.db.prepare('DELETE FROM held_messages WHERE agent_id = ?').run(id);
    else this.d.db.prepare('INSERT INTO held_messages (agent_id, data) VALUES (?, ?) ON CONFLICT (agent_id) DO UPDATE SET data = excluded.data').run(id, JSON.stringify(messages));
  }

  /** The messages that wait for the agent to start, oldest first. `unreadable`: how many no longer match the contract (left out). */
  held(id: string): { messages: UserMessage[]; unreadable: number } {
    const r = this.d.db.prepare('SELECT data FROM held_messages WHERE agent_id = ?').get(id) as Row | undefined;
    if (!r) return { messages: [], unreadable: 0 };
    let saved: unknown;
    try {
      saved = fromJson(r.data);
    } catch {
      saved = undefined;
    }
    if (!Array.isArray(saved)) return { messages: [], unreadable: 1 };
    const messages = saved.flatMap((m) => {
      const p = UserMessage.safeParse(m);
      return p.success ? [p.data] : [];
    });
    return { messages, unreadable: saved.length - messages.length };
  }

  /**
   * Replace what was attached to the goal of an agent that has not started; an empty list deletes it. `picked`: path keys
   * of those files that the person picked, the only ones main may copy into the agent's folder after a restart.
   */
  saveGoalAttachments(id: string, attachments: readonly MessageAttachment[], picked: readonly string[]): void {
    if (!attachments.length) this.d.db.prepare('DELETE FROM goal_attachments WHERE agent_id = ?').run(id);
    else
      this.d.db
        .prepare('INSERT INTO goal_attachments (agent_id, data, picked) VALUES (?, ?, ?) ON CONFLICT (agent_id) DO UPDATE SET data = excluded.data, picked = excluded.picked')
        .run(id, JSON.stringify(attachments), JSON.stringify(picked));
  }

  /** What was attached to the goal of an agent that has not started. `unreadable`: how many no longer match the contract (left out). */
  goalAttachments(id: string): { attachments: MessageAttachment[]; picked: string[]; unreadable: number } {
    const r = this.d.db.prepare('SELECT data, picked FROM goal_attachments WHERE agent_id = ?').get(id) as Row | undefined;
    if (!r) return { attachments: [], picked: [], unreadable: 0 };
    let saved: unknown;
    let picked: string[];
    try {
      saved = fromJson(r.data);
      picked = z.array(z.string()).parse(fromJson(r.picked));
    } catch {
      return { attachments: [], picked: [], unreadable: 1 };
    }
    if (!Array.isArray(saved)) return { attachments: [], picked: [], unreadable: 1 };
    const attachments = saved.flatMap((a) => {
      const p = MessageAttachment.safeParse(a);
      return p.success ? [p.data] : [];
    });
    return { attachments, picked, unreadable: saved.length - attachments.length };
  }

  summaries(projectId?: string): AgentSummary[] {
    return this.list({ projectId }).flatMap((a) => (a.summary ? [a.summary] : []));
  }

  remove(id: string): boolean {
    return this.d.db.prepare('DELETE FROM agents WHERE id = ?').run(id).changes > 0;
  }

  /** Light rows of the agents started since `ts` (Usage screen); no spec or summary parsing. */
  sessionsSince(ts: number): AgentSessionRow[] {
    return (this.d.db
      .prepare('SELECT project_id, status, created_at, ended_at, archive_reason, worktree_path, branch, attempt_group FROM agents WHERE created_at >= ? ORDER BY created_at')
      .all(ts) as Row[]).map((r) => ({
      projectId: String(r.project_id),
      status: AgentStatus.catch('stopped').parse(r.status),
      createdAt: num(r.created_at) ?? 0,
      ...(num(r.ended_at) !== undefined ? { endedAt: num(r.ended_at) } : {}),
      ...(r.archive_reason ? { archiveReason: ArchiveReason.catch('archived-by-user').parse(r.archive_reason) } : {}),
      // A recycled worktree's path is another agent's now; the branch says it had one.
      worktree: Boolean(r.worktree_path ?? r.branch),
      ...(r.attempt_group ? { attemptGroup: String(r.attempt_group) } : {}),
    }));
  }
}

/** One agent session as the Usage screen counts it (`AgentsRepo.sessionsSince`). */
export interface AgentSessionRow {
  projectId: string;
  status: AgentStatus;
  createdAt: number;
  endedAt?: number;
  archiveReason?: ArchiveReason;
  worktree: boolean;
  attemptGroup?: string;
}

export class SubagentsRepo {
  constructor(private readonly d: Database) {}

  upsert(info: SubagentInfo): SubagentInfo {
    const s = SubagentInfo.parse(info);
    cachedStatement(
        this.d.db,
        `INSERT INTO subagents (agent_id, id, status, tier, model, started_at, ended_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (agent_id, id) DO UPDATE SET status = excluded.status, tier = excluded.tier, model = excluded.model,
           started_at = excluded.started_at, ended_at = excluded.ended_at, data = excluded.data`,
      ).run(s.agentId, s.id, s.status, s.tier ?? null, s.model ?? null, s.startedAt ?? null, s.endedAt ?? null, JSON.stringify(s));
    return s;
  }

  list(agentId: string): SubagentInfo[] {
    return (this.d.db.prepare('SELECT data FROM subagents WHERE agent_id = ? ORDER BY COALESCE(started_at, 0), id').all(agentId) as Row[]).map((r) => SubagentInfo.parse(fromJson(r.data)));
  }

  get(agentId: string, id: string): SubagentInfo | undefined {
    const r = this.d.db.prepare('SELECT data FROM subagents WHERE agent_id = ? AND id = ?').get(agentId, id) as Row | undefined;
    return r ? SubagentInfo.parse(fromJson(r.data)) : undefined;
  }

  /** Subagents started since `ts` across all agents (Usage screen). */
  countSince(ts: number): number {
    const r = this.d.db.prepare('SELECT COUNT(*) AS n FROM subagents WHERE started_at >= ?').get(ts) as Row;
    return num(r.n) ?? 0;
  }

  /** Subagents currently running across all agents (status bar). */
  activeCount(): number {
    const r = this.d.db.prepare("SELECT COUNT(*) AS n FROM subagents WHERE status IN ('running', 'needs-permission')").get() as Row;
    return num(r.n) ?? 0;
  }
}
