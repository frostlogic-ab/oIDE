import { z } from 'zod';
import type { GhIssue, IssueListResult } from '@oide/git';
import {
  BOARD_LIMITS,
  BOARD_OIDE_AUTHOR,
  BOARD_OIDE_AUTHOR_NAME,
  ISSUE_CHANGED_COMMENT,
  ISSUE_CHANGED_PLAIN_COMMENT,
  ISSUE_CLOSED_COMMENT,
  ISSUE_IMPORTED_PREFIX,
  ISSUE_PROPERTY,
  ISSUE_SYNC_MIN_MS,
  ISSUE_SYNC_REASON_TEXT,
  cardIssueUrl,
  issueProperty,
  IssueSyncResult,
  countBucket,
  parseIssueUrl,
  resolveRoles,
  sha256Hex,
  type ArtifactMeta,
  type BoardCard,
  type BoardOp,
  type BoardOpContext,
  type BoardSource,
  type CountBucket,
  type IssueSyncReason,
  type IssueSyncStatus,
  type KanbanBoard,
} from '@oide/protocol';

/**
 * GitHub issues as a source of board cards (kanban-boards.md › Sources). A board's sources name a label;
 * each sync reads the open (and recently closed) issues with that label in the GitHub repository of the
 * board's project, through the user's own `gh` (never a token, never GitHub's API from oIDE), and:
 *
 * - a new issue becomes one card in the source's column (never the queue: issue text is written by
 *   strangers, so a person decides what an agent works on), linked by the `Issue` url property;
 * - an issue that changed after import gets one oIDE comment per change; the card's body changes only
 *   when the user clicks Refresh from issue;
 * - a closed issue gets one oIDE comment; the card does not move.
 *
 * The rules of the PR watcher apply: trusted projects only, only when gh is installed and signed in,
 * never offline, a back-off after errors. At most one sync per board every ISSUE_SYNC_MIN_MS (the timer
 * after each background fetch, and Sync now). All board writes are one batch per sync, author `oide`.
 *
 * What oIDE remembers per board (this machine only, never in board.json): the issues it imported or
 * found linked (a hash of their title and body, closed, changed since the body was taken), so a second
 * sync adds nothing twice and a card the user deleted does not come back.
 */

export const ISSUE_SYNC_KV_PREFIX = 'issue-sync:';
/** Issues remembered per board at most (entries without a card go first). */
export const ISSUE_MEMORY_MAX = 2000;
/** How many issues one `gh issue list` asks for (open, then closed, per source). */
export const ISSUE_SYNC_LIMIT = 100;
export const ISSUE_SYNC_MAX_BACKOFF_MS = 2 * 60 * 60_000;
/** What an imported body says when the issue is longer than a card holds. */
export const ISSUE_CUT_NOTE = '[…the issue is longer on GitHub]';

const IssueMemory = z.object({
  /** sha256 of the issue's title and body as last seen. */
  hash: z.string().max(64),
  /** Seen closed (its comment was written). */
  closed: z.boolean().optional(),
  /** Changed on GitHub since the card's body was taken (Refresh from issue). */
  changed: z.boolean().optional(),
  /**
   * The card oIDE made for the issue. Only this card closes the issue in a pull request and can be
   * refreshed from it: an agent that sets another card's Issue link (or this card's to another issue)
   * does not choose what a pull request closes. Missing for a card found linked (by hand, or imported
   * on another machine): it is matched, but never closes or refreshes.
   */
  cardId: z.string().max(64).optional(),
});
type IssueMemory = z.infer<typeof IssueMemory>;

const BoardSyncState = z.object({
  last: IssueSyncResult.optional(),
  issues: z.record(z.string().max(2000), IssueMemory).default({}),
});
type BoardSyncState = z.infer<typeof BoardSyncState>;

export interface IssueSyncKv {
  get<T>(key: string, schema: z.ZodType<T>): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): boolean;
  keys(): string[];
}

export interface IssueSyncDeps {
  boards: () => Promise<ArtifactMeta[]>;
  metaOf: (id: string) => ArtifactMeta | undefined;
  readBoard: (id: string) => Promise<{ board: KanbanBoard }>;
  /** `ArtifactStore.updateBoardFrom`: the batch decided under the artifact's lock; null when there is none. */
  updateBoardFrom: (id: string, make: (board: KanbanBoard) => BoardOp[], ctx: BoardOpContext) => Promise<{ board: KanbanBoard; results: ReadonlyArray<{ cardId?: string }> } | null>;
  /** The board's project: its folder (gh runs there) and whether the user trusts it. */
  project: (id: string) => { path: string; trusted: boolean } | undefined;
  /** False for a project without a git remote (cached by the git service). */
  hasRemote?: (projectId: string) => Promise<boolean>;
  gh: {
    available(): Promise<boolean>;
    issueList(cwd: string, opts: { label: string; limit?: number; state?: 'open' | 'closed' }): Promise<IssueListResult>;
    issueView(cwd: string, url: string): Promise<{ issue?: GhIssue; error?: string; unavailable?: boolean }>;
  };
  isOnline?: () => boolean;
  /** Settings › Agents › Fetch interval in minutes (the base of the back-off). */
  intervalMinutes: () => number;
  kv: IssueSyncKv;
  emit?: (status: IssueSyncStatus) => void;
  track?: (props: { outcome: 'ok' | 'error' | 'unavailable'; added: CountBucket }) => void;
  log?: (message: string, detail?: unknown) => void;
  now?: () => number;
}

/** Thrown to the user's path (Sync now, Refresh from issue) with a reason they can act on. */
export class IssueSyncError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid_input' | 'unavailable' | 'conflict' | 'not_found' = 'invalid_input',
  ) {
    super(message);
    this.name = 'IssueSyncError';
  }
}

/** sha256 of what an issue says (title and body): a change of either is a change. */
export function issueHash(issue: Pick<GhIssue, 'title' | 'body'>): string {
  return sha256Hex(JSON.stringify([issue.title, issue.body.replace(/\r\n/g, '\n')]));
}

/** The title of an imported card: the issue's title on one line, cut to the board's limit. */
export function issueCardTitle(issue: Pick<GhIssue, 'title' | 'number'>): string {
  const t = issue.title.replace(/\s+/g, ' ').trim();
  if (!t) return `Issue #${issue.number}`;
  return t.length > BOARD_LIMITS.title ? `${t.slice(0, BOARD_LIMITS.title - 1)}…` : t;
}

/**
 * The body of an imported card: one line "Imported from <url> · opened by @login", a blank line, then the
 * issue's body, cut to the board's body limit. Rendered as Markdown like every card body (no HTML trusted).
 */
export function issueCardBody(issue: Pick<GhIssue, 'url' | 'author' | 'body'>): string {
  const head = `${ISSUE_IMPORTED_PREFIX}${issue.url}${issue.author ? ` · opened by @${issue.author}` : ''}`;
  const body = issue.body.replace(/\r\n/g, '\n').trim();
  if (!body) return head;
  const full = `${head}\n\n${body}`;
  if (full.length <= BOARD_LIMITS.body) return full;
  const room = BOARD_LIMITS.body - head.length - ISSUE_CUT_NOTE.length - 4;
  return `${head}\n\n${body.slice(0, Math.max(0, room)).trimEnd()}\n\n${ISSUE_CUT_NOTE}`;
}

/**
 * Where a source's new issues go: its column, else a column named Proposed, else the first column that
 * is not the queue. Never the queue (undefined when every column is the queue).
 */
export function importColumn(board: KanbanBoard, source: BoardSource): string | undefined {
  const queue = resolveRoles(board).queue;
  const ok = (id: string | undefined) => (id && id !== queue && board.columns.some((c) => c.id === id) ? id : undefined);
  return ok(source.column) ?? ok(board.columns.find((c) => /^proposed$/i.test(c.name.trim()))?.id) ?? board.columns.find((c) => c.id !== queue)?.id;
}

interface Fetched {
  source: BoardSource;
  open: GhIssue[];
  closed: GhIssue[];
}

/** What one sync decided, before it is written. */
interface Plan {
  ops: BoardOp[];
  issues: Record<string, IssueMemory>;
  added: number;
  changed: number;
  closed: number;
  /** The add_card ops (index in `ops`) and their issue: the new card's id is kept once written. */
  imported: Array<{ op: number; url: string }>;
}

/**
 * The batch for one sync, from the board as it is under the lock. Pure: `memory` is not changed; the
 * returned `issues` is the memory to keep once the batch is written.
 */
export function planSync(board: KanbanBoard, fetched: readonly Fetched[], memory: Readonly<Record<string, IssueMemory>>): Plan {
  const issues: Record<string, IssueMemory> = Object.fromEntries(Object.entries(memory).map(([k, v]) => [k, { ...v }]));
  const ops: BoardOp[] = [];
  let added = 0;
  let changed = 0;
  let closed = 0;
  const prop = issueProperty(board);
  if (prop && prop.type !== 'url' && prop.type !== 'text') {
    throw new IssueSyncError(`This board has a property named "${prop.name}" that is not a link, so oIDE cannot link cards to their issues. Rename it or change its type to Link.`);
  }
  // Cards already linked to an issue (the first one wins if two share a link).
  const byUrl = new Map<string, BoardCard>();
  if (prop) {
    for (const c of board.cards) {
      const v = c.props[prop.id];
      if (typeof v === 'string' && parseIssueUrl(v) && !byUrl.has(v.trim())) byUrl.set(v.trim(), c);
    }
  }
  // Comments already planned per card (a card holds at most BOARD_LIMITS.comments).
  const comments = new Map<string, number>();
  const room = () => ops.length < BOARD_LIMITS.ops;
  const comment = (card: BoardCard, text: string): boolean => {
    const n = comments.get(card.id) ?? card.comments.length;
    if (n >= BOARD_LIMITS.comments || !room()) return false;
    comments.set(card.id, n + 1);
    ops.push({ op: 'add_comment', cardId: card.id, text });
    return true;
  };
  /** The card of an issue: the one oIDE made for it while it still links there, else the first card linking there. */
  const cardOf = (url: string, had: IssueMemory | undefined): BoardCard | undefined => {
    const own = had?.cardId ? board.cards.find((c) => c.id === had.cardId) : undefined;
    return own && cardIssueUrl(board, own) === url ? own : byUrl.get(url);
  };
  const imported: Plan['imported'] = [];
  let needProperty = !prop;
  const seen = new Set<string>();
  for (const f of fetched) {
    const column = importColumn(board, f.source);
    for (const issue of f.open) {
      const url = issue.url.trim();
      if (seen.has(url)) continue; // the same issue under two sources' labels
      seen.add(url);
      const hash = issueHash(issue);
      const had = issues[url];
      const card = cardOf(url, had);
      if (card) {
        if (!had) {
          // Linked by hand, or imported on another machine: remember it as it is now, say nothing.
          issues[url] = { hash };
          continue;
        }
        const mem: IssueMemory = { ...had };
        // Reopened: a later close is noted again.
        delete mem.closed;
        if (had.hash !== hash) {
          // Only the card oIDE made for the issue offers Refresh from issue; a card linked another way just hears of it.
          if (!comment(card, had.cardId === card.id ? ISSUE_CHANGED_COMMENT : ISSUE_CHANGED_PLAIN_COMMENT)) continue; // no room: noted on the next sync
          mem.hash = hash;
          mem.changed = true;
          changed++;
        }
        issues[url] = mem;
        continue;
      }
      if (had) {
        // Imported before and the card is gone: the user deleted it, so it does not come back.
        issues[url] = { ...had, hash };
        continue;
      }
      if (!column || board.cards.length + added >= BOARD_LIMITS.cards) continue;
      // The property first (one op), then the card; both must fit in this batch.
      if (ops.length + (needProperty ? 2 : 1) > BOARD_LIMITS.ops) continue;
      if (needProperty) {
        ops.push({ op: 'add_property', name: ISSUE_PROPERTY, type: 'url', showOnCard: true });
        needProperty = false;
      }
      imported.push({ op: ops.length, url });
      ops.push({ op: 'add_card', title: issueCardTitle(issue), column, body: issueCardBody(issue), props: { [ISSUE_PROPERTY]: url } });
      issues[url] = { hash };
      added++;
    }
  }
  for (const f of fetched) {
    for (const issue of f.closed) {
      const url = issue.url.trim();
      if (seen.has(url)) continue;
      seen.add(url);
      const had = issues[url];
      if (!had || had.closed) continue;
      const card = cardOf(url, had);
      if (card && !comment(card, ISSUE_CLOSED_COMMENT)) continue;
      issues[url] = { ...had, closed: true };
      if (card) closed++;
    }
  }
  return { ops, issues: pruneMemory(issues, byUrl), added, changed, closed, imported };
}

/**
 * At most ISSUE_MEMORY_MAX issues. Closed issues without a card go first (they cannot come back as cards),
 * then other issues without a card (a card the user deleted could then come back, if still open and labelled).
 */
function pruneMemory(issues: Record<string, IssueMemory>, linked: ReadonlyMap<string, BoardCard>): Record<string, IssueMemory> {
  const keys = Object.keys(issues);
  if (keys.length <= ISSUE_MEMORY_MAX) return issues;
  const loose = keys.filter((k) => !linked.has(k));
  const drop = [...loose.filter((k) => issues[k]!.closed), ...loose.filter((k) => !issues[k]!.closed)].slice(0, keys.length - ISSUE_MEMORY_MAX);
  for (const k of drop) delete issues[k];
  return issues;
}

export class IssueSyncService {
  private readonly running = new Set<string>();
  /** Per board: when the last sync started (the 2-minute limit). */
  private readonly lastStart = new Map<string, number>();
  /** Per board: consecutive failures and the back-off. */
  private readonly failures = new Map<string, number>();
  private readonly backoffUntil = new Map<string, number>();

  constructor(private readonly d: IssueSyncDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  private key(boardId: string): string {
    return `${ISSUE_SYNC_KV_PREFIX}${boardId}`;
  }

  private state(boardId: string): BoardSyncState {
    return this.d.kv.get(this.key(boardId), BoardSyncState) ?? { issues: {} };
  }

  /** Keep a board's memory, unless the board was deleted meanwhile (`forget` already ran). */
  private save(boardId: string, state: BoardSyncState): void {
    if (this.d.metaOf(boardId)?.kind === 'board') this.d.kv.set(this.key(boardId), state);
  }

  /** `interval × 2^(n-1)`, at least ISSUE_SYNC_MIN_MS, at most ISSUE_SYNC_MAX_BACKOFF_MS. */
  backoffMs(failures: number): number {
    const base = Math.max(ISSUE_SYNC_MIN_MS, this.d.intervalMinutes() * 60_000);
    return Math.min(ISSUE_SYNC_MAX_BACKOFF_MS, base * 2 ** Math.max(0, failures - 1));
  }

  /** The board is gone: forget what oIDE remembered about its issues. */
  forget(boardId: string): void {
    this.d.kv.delete(this.key(boardId));
    this.lastStart.delete(boardId);
    this.failures.delete(boardId);
    this.backoffUntil.delete(boardId);
  }

  /**
   * The issue this card was imported from, when oIDE made the card for it (on this machine) and the card
   * still links there; else undefined. Closes #n and Refresh from issue trust only this.
   */
  importedIssue(boardId: string, board: KanbanBoard, card: BoardCard): string | undefined {
    const url = cardIssueUrl(board, card);
    if (!url) return undefined;
    const mem = this.state(boardId).issues[url];
    return mem && Object.prototype.hasOwnProperty.call(this.state(boardId).issues, url) && mem.cardId === card.id ? url : undefined;
  }

  /**
   * Why the board cannot sync now (none: it can). What would keep any source from syncing (no project, not
   * trusted, offline, no remote, no gh) comes before "no source", so Board settings › Sources says it before
   * the first source is added. `needSource: false` (Refresh from issue) skips the source check.
   */
  private async reason(meta: ArtifactMeta, board: KanbanBoard, needSource = true): Promise<{ reason?: IssueSyncReason; cwd?: string }> {
    const project = meta.projectId ? this.d.project(meta.projectId) : undefined;
    if (!project || !meta.projectId) return { reason: 'no-project' };
    if (!project.trusted) return { reason: 'untrusted' };
    if (this.d.isOnline && !this.d.isOnline()) return { reason: 'offline' };
    if (this.d.hasRemote && !(await this.d.hasRemote(meta.projectId).catch(() => true))) return { reason: 'no-remote' };
    if (!(await this.d.gh.available().catch(() => false))) return { reason: 'gh-missing' };
    if (needSource && !board.sources?.length) return { reason: 'no-source' };
    return { cwd: project.path };
  }

  private meta(boardId: string): ArtifactMeta {
    const meta = this.d.metaOf(boardId);
    if (!meta || meta.kind !== 'board') throw new IssueSyncError('That is not a kanban board.', 'not_found');
    return meta;
  }

  /** The board's sync as its header and settings show it. */
  async status(boardId: string): Promise<IssueSyncStatus> {
    const meta = this.meta(boardId);
    const { board } = await this.d.readBoard(boardId);
    const { reason } = await this.reason(meta, board);
    return this.statusOf(boardId, board, reason);
  }

  private statusOf(boardId: string, board: KanbanBoard, reason: IssueSyncReason | undefined): IssueSyncStatus {
    const st = this.state(boardId);
    const prop = issueProperty(board);
    let issues = 0;
    const changedCards: string[] = [];
    const importedCards: string[] = [];
    if (prop) {
      for (const c of board.cards) {
        const v = c.props[prop.id];
        if (typeof v !== 'string' || !parseIssueUrl(v)) continue;
        issues++;
        const mem = st.issues[v.trim()];
        if (mem?.cardId !== c.id) continue;
        importedCards.push(c.id);
        if (mem.changed) changedCards.push(c.id);
      }
    }
    const started = this.lastStart.get(boardId);
    // Only the 2-minute limit: Sync now is not held by the back-off after gh errors.
    const nextAt = started !== undefined ? started + ISSUE_SYNC_MIN_MS : 0;
    return {
      boardId,
      sources: board.sources?.length ?? 0,
      ...(reason ? { reason } : {}),
      ...(st.last ? { last: st.last } : {}),
      issues,
      changedCards: changedCards.slice(0, BOARD_LIMITS.cards),
      importedCards: importedCards.slice(0, BOARD_LIMITS.cards),
      ...(nextAt > this.now() ? { nextAt } : {}),
      syncing: this.running.has(boardId),
    };
  }

  /** After each background fetch round: every board with a source, one at a time. Never throws. */
  async syncAll(): Promise<void> {
    let metas: ArtifactMeta[];
    try {
      metas = await this.d.boards();
    } catch (err) {
      this.d.log?.('issue sync: could not list the boards', err);
      return;
    }
    for (const meta of metas) {
      if (meta.kind !== 'board' || !meta.projectId) continue;
      try {
        await this.sync(meta.id, 'timer');
      } catch (err) {
        this.d.log?.('issue sync failed', err instanceof Error ? err.message : err);
      }
    }
  }

  /**
   * One sync of a board. `timer`: skipped quietly while throttled, backing off, or unable to run.
   * `manual` (Sync now): throttled by the 2-minute limit too, but not by the back-off.
   */
  async sync(boardId: string, reason: 'timer' | 'manual'): Promise<IssueSyncStatus> {
    const meta = this.meta(boardId);
    let { board } = await this.d.readBoard(boardId);
    if (!board.sources?.length) return this.statusOf(boardId, board, 'no-source');
    const why = await this.reason(meta, board);
    if (why.reason || !why.cwd) {
      // Nothing to do, or it cannot run here: the board says why. Telemetry only for a click.
      if (reason === 'manual' && why.reason !== 'no-source') this.d.track?.({ outcome: 'unavailable', added: countBucket(0) });
      return this.statusOf(boardId, board, why.reason);
    }
    const now = this.now();
    if (this.running.has(boardId)) return this.statusOf(boardId, board, undefined);
    const started = this.lastStart.get(boardId);
    if (started !== undefined && now - started < ISSUE_SYNC_MIN_MS) return this.statusOf(boardId, board, undefined);
    if (reason === 'timer' && now < (this.backoffUntil.get(boardId) ?? 0)) return this.statusOf(boardId, board, undefined);
    this.running.add(boardId);
    this.lastStart.set(boardId, now);
    this.emit(boardId, board, undefined);
    try {
      const fetched: Fetched[] = [];
      for (const source of board.sources ?? []) {
        const open = await this.d.gh.issueList(why.cwd, { label: source.label, limit: ISSUE_SYNC_LIMIT, state: 'open' });
        const closed = open.issues ? await this.d.gh.issueList(why.cwd, { label: source.label, limit: ISSUE_SYNC_LIMIT, state: 'closed' }) : open;
        const failed = [open, closed].find((r) => !r.issues);
        if (failed) return this.failed(boardId, board, failed);
        fetched.push({ source, open: open.issues!, closed: closed.issues! });
      }
      let plan: Plan | undefined;
      const out = await this.d.updateBoardFrom(
        boardId,
        (current) => {
          // Sources as they are now: a source the user removed meanwhile imports nothing.
          const labels = new Set((current.sources ?? []).map((s) => s.label.toLowerCase()));
          const live = fetched.filter((f) => labels.has(f.source.label.toLowerCase())).map((f) => ({ ...f, source: current.sources!.find((s) => s.label.toLowerCase() === f.source.label.toLowerCase())! }));
          plan = planSync(current, live, this.state(boardId).issues);
          return plan.ops;
        },
        { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
      );
      if (out) board = out.board;
      const p = plan!;
      // The cards oIDE just made: each is bound to its issue (only it closes or refreshes from it).
      for (const { op, url } of p.imported) {
        const cardId = out?.results[op]?.cardId;
        if (cardId && p.issues[url]) p.issues[url] = { ...p.issues[url], cardId };
      }
      const open = new Set(fetched.flatMap((f) => f.open.map((i) => i.url))).size;
      const last: IssueSyncResult = { at: this.now(), outcome: 'ok', added: p.added, changed: p.changed, closed: p.closed, open };
      this.save(boardId, { ...this.state(boardId), issues: p.issues, last });
      this.failures.delete(boardId);
      this.backoffUntil.delete(boardId);
      this.d.track?.({ outcome: 'ok', added: countBucket(p.added) });
      return this.statusOf(boardId, board, undefined);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return this.failed(boardId, board, { error: message });
    } finally {
      this.running.delete(boardId);
      this.emit(boardId, board, undefined);
    }
  }

  /** A gh error (or a board that refused the batch): remember it, back off, tell the board. */
  private failed(boardId: string, board: KanbanBoard, r: { error?: string; unavailable?: boolean }): IssueSyncStatus {
    if (r.unavailable) {
      this.d.track?.({ outcome: 'unavailable', added: countBucket(0) });
      return this.statusOf(boardId, board, 'gh-missing');
    }
    const noRemote = /no git remotes? found/i.test(r.error ?? '');
    const n = (this.failures.get(boardId) ?? 0) + 1;
    if (!noRemote) {
      this.failures.set(boardId, n);
      this.backoffUntil.set(boardId, this.now() + this.backoffMs(n));
    }
    const prev = this.state(boardId);
    const last: IssueSyncResult = { at: this.now(), outcome: noRemote ? 'unavailable' : 'error', added: 0, changed: 0, closed: 0, open: prev.last?.open ?? 0, ...(noRemote ? { reason: 'no-remote' as const } : { error: (r.error ?? 'gh failed').slice(0, 400) }) };
    this.save(boardId, { ...prev, last });
    this.d.log?.('issue sync: gh failed; backing off', { failures: n, retryInMs: this.backoffMs(n), error: r.error });
    this.d.track?.({ outcome: noRemote ? 'unavailable' : 'error', added: countBucket(0) });
    return this.statusOf(boardId, board, noRemote ? 'no-remote' : undefined);
  }

  private emit(boardId: string, board: KanbanBoard, reason: IssueSyncReason | undefined): void {
    try {
      this.d.emit?.(this.statusOf(boardId, board, reason));
    } catch (err) {
      this.d.log?.('issue sync: could not send the status', err);
    }
  }

  /**
   * Refresh from issue (the user's click): the card's body becomes the issue's text as it is on GitHub
   * now. Only the card oIDE made for the issue on this board (on this computer). The card's approval, if
   * it had one, no longer holds (its body changed).
   */
  async refreshCard(boardId: string, cardId: string): Promise<IssueSyncStatus> {
    const meta = this.meta(boardId);
    const { board } = await this.d.readBoard(boardId);
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) throw new IssueSyncError('That card is no longer on the board.', 'not_found');
    const url = this.importedIssue(boardId, board, card);
    if (!url) throw new IssueSyncError('oIDE did not import this card from a GitHub issue on this board (on this computer), so it cannot refresh it.');
    // A board whose sources were removed can still refresh the cards it imported.
    const why = await this.reason(meta, board, false);
    if (why.reason || !why.cwd) throw new IssueSyncError(reasonText(why.reason), 'unavailable');
    const r = await this.d.gh.issueView(why.cwd, url);
    if (r.unavailable) throw new IssueSyncError(reasonText('gh-missing'), 'unavailable');
    if (!r.issue) throw new IssueSyncError(`gh could not read the issue: ${r.error ?? 'no answer'}`, 'unavailable');
    if (r.issue.url.trim() !== url) throw new IssueSyncError('gh answered with another issue than the card links to.', 'conflict');
    const issue = r.issue;
    const out = await this.d.updateBoardFrom(
      boardId,
      (current) => {
        const c = current.cards.find((x) => x.id === cardId);
        if (!c || cardIssueUrl(current, c) !== url) throw new IssueSyncError('The card changed meanwhile: it no longer links to that issue.', 'conflict');
        const body = issueCardBody(issue);
        return c.body === body ? [] : [{ op: 'update_card', cardId, body }];
      },
      { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
    );
    const st = this.state(boardId);
    st.issues[url] = { hash: issueHash(issue), cardId, ...(issue.state === 'closed' || st.issues[url]?.closed ? { closed: true } : {}) };
    this.save(boardId, st);
    const after = out?.board ?? board;
    this.emit(boardId, after, undefined);
    return this.statusOf(boardId, after, undefined);
  }
}

function reasonText(reason: IssueSyncReason | undefined): string {
  return reason ? ISSUE_SYNC_REASON_TEXT[reason] : 'Issues cannot be read now.';
}
