import { createHash } from 'node:crypto';
import { z } from 'zod';
import { cardApprovalContent, resolveRoles, type BoardCard, type BoardCardMove, type KanbanBoard } from '@oide/protocol';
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
 */
export const BoardApprovalRecord = z.object({
  /** The queue column the card was approved in. */
  columnId: z.string().min(1).max(64),
  /** sha256 of `cardApprovalContent(card)` when it was approved. */
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  approvedAt: z.number(),
});
export type BoardApprovalRecord = z.infer<typeof BoardApprovalRecord>;
const Records = z.record(z.string().max(64), BoardApprovalRecord);

export type BoardApprovalState = 'approved' | 'changed' | 'none';

const KEY_PREFIX = 'boardapproval:';
const keyOf = (boardId: string) => `${KEY_PREFIX}${boardId}`;

export function cardContentHash(card: Pick<BoardCard, 'title' | 'body' | 'blockedBy'>): string {
  return createHash('sha256').update(cardApprovalContent(card), 'utf8').digest('hex');
}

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

  /** The cards in the queue that have a record: when it was approved, and whether it still holds. */
  states(boardId: string, board: KanbanBoard): Record<string, { at: number; state: 'approved' | 'changed' }> {
    const records = this.records(boardId);
    const out: Record<string, { at: number; state: 'approved' | 'changed' }> = {};
    for (const card of board.cards) {
      const state = this.stateOf(boardId, board, card, records);
      if (state !== 'none') out[card.id] = { at: records[card.id]!.approvedAt, state };
    }
    return out;
  }

  /**
   * Record that a person approved `cardId` as it is now. Main calls this only in the user's path;
   * refused unless the card is in the board's queue column.
   */
  approve(boardId: string, board: KanbanBoard, cardId: string): BoardApprovalRecord {
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) throw new Error(`No card with id ${cardId}.`);
    const queue = resolveRoles(board).queue;
    if (!queue) throw new Error('This board has no queue column: choose one in Board settings > Columns.');
    if (card.column !== queue) throw new Error('Only a card in the queue column can be approved.');
    const records = this.records(boardId);
    const record: BoardApprovalRecord = { columnId: queue, contentHash: cardContentHash(card), approvedAt: this.now() };
    records[cardId] = record;
    this.write(boardId, records);
    return record;
  }

  /** Use up an approval (Autopilot starting an agent on the card). True when there was one. */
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
   */
  prune(boardId: string, board: KanbanBoard, moves: readonly BoardCardMove[] = []): void {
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
      }
    }
    if (changed) this.write(boardId, records);
  }

  /**
   * The user's own batch (`artifacts.boardApply`): prune, then approve every card this batch put into
   * the queue column (moved or added there) that is still there. Returns the approved card ids.
   */
  afterUserApply(boardId: string, board: KanbanBoard, moves: readonly BoardCardMove[]): string[] {
    this.prune(boardId, board, moves);
    const queue = resolveRoles(board).queue;
    if (!queue) return [];
    const entered = [...new Set(moves.filter((m) => m.to === queue).map((m) => m.cardId))];
    const approved = entered.filter((id) => board.cards.find((c) => c.id === id)?.column === queue);
    if (!approved.length) return [];
    const records = this.records(boardId);
    const at = this.now();
    for (const id of approved) records[id] = { columnId: queue, contentHash: cardContentHash(board.cards.find((c) => c.id === id)!), approvedAt: at };
    this.write(boardId, records);
    return approved;
  }

  /** The board is gone: drop its records. */
  forget(boardId: string): void {
    this.kv.delete(keyOf(boardId));
  }
}
