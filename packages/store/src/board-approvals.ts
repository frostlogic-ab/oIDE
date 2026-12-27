import { z } from 'zod';
import { cardContentHash, resolveRoles, type BoardCard, type BoardCardMove, type KanbanBoard } from '@oide/protocol';
import type { KvRepo } from './repos/misc.js';

/**
 * A person's approval of a kanban card (ADR 0037). Kept in oIDE's own database (`ui_state`), never in
 * `board.json`: a board is a file an agent can edit in its branch and a teammate's copy arrives by
 * `git pull`, so nothing in the file may count as approval (SEC-26).
 *
 * - Written by main only, in the user's path: `artifacts.boardApply` (a card the user moved or added
 *   into the queue column) and `artifacts.boardApprove` (the Approve button).
 * - Dropped whenever the card leaves the queue column, whoever moved it, and when it is deleted: one
 *   approval is good for one stay in the queue.
 * - Tied to the card's content: `contentHash` covers its title, body and blockers. An edit after the
 *   approval makes it "changed" until the person approves again.
 * - Autopilot triage (ADR 0057): the board's triage agent may edit an approved card of its round without
 *   voiding the approval (`afterTriage`, called by main only for that agent's batches), and records a
 *   verdict on it (`setTriage`). `triage.approvedVersion` keeps the board version that shows the card as
 *   the person approved it, so the screen can show what triage changed.
 * - `approvedVersion` and `approvedHash` say where the text the person approved can still be read, so the
 *   screen can show what changed since. Main sets them, never the board file. The hash is checked against
 *   that version when it is shown: a repo board's snapshots arrive by `git pull` too.
 */
export const TRIAGE_VERDICTS = ['ready', 'needs_person'] as const;
export type TriageVerdict = (typeof TRIAGE_VERDICTS)[number];
/** A triage verdict's note is untrusted text from an agent: capped, and shown as plain text. */
export const TRIAGE_NOTE_MAX = 500;

export const BoardTriageRecord = z.object({
  /** When triage last edited the card or gave its verdict. */
  at: z.number(),
  /** Unset while triage edited the card but has not decided yet (`triageOf`: `pending`). */
  verdict: z.enum(TRIAGE_VERDICTS).optional(),
  note: z.string().max(TRIAGE_NOTE_MAX).optional(),
  /** The board version that shows the card as the person approved it (before triage's first edit). */
  approvedVersion: z.number().int().nonnegative(),
});
export type BoardTriageRecord = z.infer<typeof BoardTriageRecord>;

export const BoardApprovalRecord = z.object({
  /** The queue column the card was approved in. */
  columnId: z.string().min(1).max(64),
  /** sha256 of `cardApprovalContent(card)` when it was approved. */
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  approvedAt: z.number(),
  /** A board version that shows the card as the person approved it. Missing on records from older builds. */
  approvedVersion: z.number().int().nonnegative().optional(),
  /** sha256 of the card in that version. Differs from `contentHash` once triage edited the card. */
  approvedHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** Autopilot triage of this approval (ADR 0057). A fresh approval has none. */
  triage: BoardTriageRecord.optional(),
});
export type BoardApprovalRecord = z.infer<typeof BoardApprovalRecord>;
const Records = z.record(z.string().max(64), BoardApprovalRecord);

export type BoardApprovalState = 'approved' | 'changed' | 'none';
/** What the window gets about a queue card's approval (`artifacts.boardApprovals`). */
export interface BoardApprovalInfo {
  at: number;
  state: 'approved' | 'changed';
  approvedVersion?: number;
  approvedHash?: string;
  triage?: BoardTriageRecord;
}
/** Where triage stands on an approved card: no verdict yet, or its verdict. */
export type BoardTriageState = 'pending' | TriageVerdict;

const KEY_PREFIX = 'boardapproval:';
const keyOf = (boardId: string) => `${KEY_PREFIX}${boardId}`;

export class BoardApprovals {
  constructor(
    private readonly kv: KvRepo,
    private readonly now: () => number = Date.now,
  ) {}

  /** The records of a board, by card id (records that don't parse are ignored). */
  records(boardId: string): Record<string, BoardApprovalRecord> {
    return { ...(this.kv.get(keyOf(boardId), Records) ?? {}) };
  }

  private write(boardId: string, records: Record<string, BoardApprovalRecord>): void {
    if (Object.keys(records).length) this.kv.set(keyOf(boardId), records, this.now());
    else this.kv.delete(keyOf(boardId));
  }

  /** Boards that have records (for pruning after a rescan). */
  boardIds(): string[] {
    return this.kv
      .keys()
      .filter((k) => k.startsWith(KEY_PREFIX))
      .map((k) => k.slice(KEY_PREFIX.length));
  }

  /**
   * Whether the card holds a person's approval: in the queue column, with a record for that column,
   * and the content unchanged since (`changed` when the title, body or blockers differ).
   */
  stateOf(boardId: string, board: KanbanBoard, card: BoardCard, records = this.records(boardId)): BoardApprovalState {
    const queue = resolveRoles(board).queue;
    if (!queue || card.column !== queue) return 'none';
    const r = records[card.id];
    if (!r || r.columnId !== queue) return 'none';
    return r.contentHash === cardContentHash(card) ? 'approved' : 'changed';
  }

  /** The cards in the queue that have a record: when it was approved, whether it still holds, and where the approved text is. */
  states(boardId: string, board: KanbanBoard): Record<string, BoardApprovalInfo> {
    const records = this.records(boardId);
    const out: Record<string, BoardApprovalInfo> = {};
    for (const card of board.cards) {
      const state = this.stateOf(boardId, board, card, records);
      if (state === 'none') continue;
      const { approvedAt: at, approvedVersion, approvedHash } = records[card.id]!;
      out[card.id] = { at, state, ...(approvedVersion !== undefined && approvedHash ? { approvedVersion, approvedHash } : {}) };
    }
    return out;
  }

  /**
   * Where triage stands on a card (ADR 0057): its verdict, or `pending` when there is none yet (also for a
   * card that holds no valid approval: only an `approved` card can get one).
   */
  triageOf(boardId: string, board: KanbanBoard, card: BoardCard, records = this.records(boardId)): BoardTriageState {
    if (this.stateOf(boardId, board, card, records) !== 'approved') return 'pending';
    return records[card.id]?.triage?.verdict ?? 'pending';
  }

  /** The triage records of the approvals in the queue (cards without one are left out). */
  triages(boardId: string, board: KanbanBoard): Record<string, BoardTriageRecord> {
    const records = this.records(boardId);
    const out: Record<string, BoardTriageRecord> = {};
    for (const card of board.cards) {
      const t = records[card.id]?.triage;
      if (t && this.stateOf(boardId, board, card, records) !== 'none') out[card.id] = t;
    }
    return out;
  }

  /**
   * Record that a person approved `cardId` as it is now. Main calls this only in the user's path;
   * refused unless the card is in the board's queue column. `version` is the version of `board`.
   */
  approve(boardId: string, board: KanbanBoard, cardId: string, version?: number): BoardApprovalRecord {
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) throw new Error(`No card with id ${cardId}.`);
    const queue = resolveRoles(board).queue;
    if (!queue) throw new Error('This board has no queue column: choose one in Board settings > Columns.');
    if (card.column !== queue) throw new Error('Only a card in the queue column can be approved.');
    const records = this.records(boardId);
    const hash = cardContentHash(card);
    const record: BoardApprovalRecord = { columnId: queue, contentHash: hash, approvedAt: this.now(), ...(version !== undefined ? { approvedVersion: version, approvedHash: hash } : {}) };
    records[cardId] = record;
    this.write(boardId, records);
    return record;
  }

  /** Drop a card's record (whatever its state). `ArtifactStore.consumeBoardApproval` checks it first. */
  consume(boardId: string, cardId: string): boolean {
    const records = this.records(boardId);
    if (!records[cardId]) return false;
    delete records[cardId];
    this.write(boardId, records);
    return true;
  }

  /**
   * After any change of the board (by anyone, through any path): drop the records of cards that are
   * gone, that are not in the column they were approved in, whose column is no longer the queue, or
   * that left that column during this change (`moves`), even if they came back.
   *
   * `version` is the version this change made. While a card still reads as the person approved it, its
   * `approvedVersion` follows, so the approved text is not lost when old versions are removed (ADR 0051).
   */
  prune(boardId: string, board: KanbanBoard, moves: readonly BoardCardMove[] = [], version?: number): void {
    const records = this.records(boardId);
    const ids = Object.keys(records);
    if (!ids.length) return;
    const queue = resolveRoles(board).queue;
    let changed = false;
    for (const id of ids) {
      const r = records[id]!;
      const card = board.cards.find((c) => c.id === id);
      const left = moves.some((m) => m.cardId === id && m.from === r.columnId);
      if (!card || card.column !== r.columnId || r.columnId !== queue || left) {
        delete records[id];
        changed = true;
        continue;
      }
      if (version === undefined || r.approvedVersion === version) continue;
      // A record from an older build has no `approvedHash`: without triage, `contentHash` is what the person approved.
      const approvedHash = r.approvedHash ?? (r.triage ? undefined : r.contentHash);
      if (approvedHash !== cardContentHash(card)) continue;
      records[id] = { ...r, approvedVersion: version, approvedHash };
      changed = true;
    }
    if (changed) this.write(boardId, records);
  }

  /**
   * The user's own batch (`artifacts.boardApply`), from `before` to `board`:
   * 1. a card that held a valid approval before the batch and stays in the queue keeps it, with its
   *    new content (the user's own edit of an approved card does not void the approval);
   * 2. the rest is pruned (`prune`);
   * 3. every card the batch put into the queue column and that is still there is approved, if the
   *    batch added it, or if `seen[cardId]` (the `cardContentHash` of the card as the screen showed
   *    it) matches the card before the batch: a card an agent or a pull changed after the user last
   *    saw it is moved but not approved.
   * Returns the approved card ids. A kept approval keeps its triage verdict; when the batch edited that
   * card, `version` (the board version this batch made) becomes its `approvedVersion` and its
   * `triage.approvedVersion`: the person approved their own edit, so what changed is measured from there.
   */
  afterUserApply(boardId: string, before: KanbanBoard, board: KanbanBoard, moves: readonly BoardCardMove[], seen: Readonly<Record<string, string>>, version: number): string[] {
    const queue = resolveRoles(board).queue;
    const prior = this.records(boardId);
    const kept = this.keptThrough(boardId, before, board, moves, prior, Object.keys(prior));
    this.prune(boardId, board, moves);
    if (!queue) return [];
    const entered = [...new Set(moves.filter((m) => m.to === queue).map((m) => m.cardId))].filter((id) => {
      if (board.cards.find((c) => c.id === id)?.column !== queue) return false;
      const was = before.cards.find((c) => c.id === id);
      return was ? seen[id] === cardContentHash(was) : moves.some((m) => m.cardId === id && m.from === null);
    });
    if (!kept.length && !entered.length) return [];
    const records = this.records(boardId);
    const at = this.now();
    for (const id of kept) {
      const r = prior[id]!;
      const hash = cardContentHash(board.cards.find((c) => c.id === id)!);
      if (hash === r.contentHash) continue;
      records[id] = { ...r, contentHash: hash, approvedVersion: version, approvedHash: hash, ...(r.triage ? { triage: { ...r.triage, approvedVersion: version } } : {}) };
    }
    for (const id of entered) {
      const hash = cardContentHash(board.cards.find((c) => c.id === id)!);
      records[id] = { columnId: queue, contentHash: hash, approvedAt: at, approvedVersion: version, approvedHash: hash };
    }
    this.write(boardId, records);
    return entered;
  }

  /** The cards that held a valid approval in `before` and are still in the queue in `board`, not having left it in `moves`. */
  private keptThrough(boardId: string, before: KanbanBoard, board: KanbanBoard, moves: readonly BoardCardMove[], prior: Record<string, BoardApprovalRecord>, ids: readonly string[]): string[] {
    const queue = resolveRoles(board).queue;
    if (!queue) return [];
    return ids.filter((id) => {
      const was = before.cards.find((c) => c.id === id);
      const now = board.cards.find((c) => c.id === id);
      return !!was && !!now && now.column === queue && !!prior[id] && prior[id].columnId === queue && this.stateOf(boardId, before, was, prior) === 'approved' && !moves.some((m) => m.cardId === id && m.from === queue);
    });
  }

  /**
   * The board's triage agent's batch (ADR 0057), from `before` (board version `beforeVersion`) to `board`;
   * main calls this only for that agent, with the card ids of its round (main's own record, never the
   * agent's word). A card in `cardIds` that held a valid approval before the batch and stays in the queue
   * keeps it with its new content, and its `triage.approvedVersion` (set to `beforeVersion` on triage's
   * first edit, kept after); everything else is pruned as after any change. Approves nothing new.
   */
  afterTriage(boardId: string, before: KanbanBoard, board: KanbanBoard, moves: readonly BoardCardMove[], cardIds: readonly string[], beforeVersion: number): void {
    const prior = this.records(boardId);
    const kept = this.keptThrough(boardId, before, board, moves, prior, [...new Set(cardIds)]);
    this.prune(boardId, board, moves);
    if (!kept.length) return;
    const records = this.records(boardId);
    const at = this.now();
    for (const id of kept) {
      const r = prior[id]!;
      const hash = cardContentHash(board.cards.find((c) => c.id === id)!);
      if (hash === r.contentHash) continue;
      records[id] = { ...r, contentHash: hash, triage: { ...r.triage, at, approvedVersion: r.triage?.approvedVersion ?? beforeVersion } };
    }
    this.write(boardId, records);
  }

  /**
   * Record triage's verdict on a card (ADR 0057; main only, for the triage agent of the card's round).
   * Refused unless the card holds a valid approval. `version` is the board version now: the card reads as
   * approved in it, so it is the `approvedVersion` when triage did not edit the card before.
   */
  setTriage(boardId: string, board: KanbanBoard, cardId: string, verdict: TriageVerdict, note: string | undefined, version: number): BoardTriageRecord {
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) throw new Error(`No card with id ${cardId}.`);
    const records = this.records(boardId);
    if (this.stateOf(boardId, board, card, records) !== 'approved') throw new Error('Only a card a person approved, unchanged since, can be triaged.');
    const text = note?.trim().slice(0, TRIAGE_NOTE_MAX);
    const r = records[cardId]!;
    const triage: BoardTriageRecord = { at: this.now(), verdict, ...(text ? { note: text } : {}), approvedVersion: r.triage?.approvedVersion ?? version };
    records[cardId] = { ...r, triage };
    this.write(boardId, records);
    return triage;
  }

  /** The board is gone: drop its records. */
  forget(boardId: string): void {
    this.kv.delete(keyOf(boardId));
  }
}
