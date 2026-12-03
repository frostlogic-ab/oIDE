/**
 * Found on the way (kanban-boards.md › Found on the way): an agent started for a board card that finds a
 * problem its card did not cause (a flaky test, a bug elsewhere, a slow suite) files it with
 * `propose_card` instead of fixing it in its own branch. The card lands where a person reads it before
 * approving (the plan column: Proposed on a new board), never in the queue, linked to the card it came
 * from (`BoardCard.foundOn`). A title close to an open card's title becomes a comment on that card when
 * it is still a proposal (a column without a role); a card in the queue, in progress or in review is
 * already tracked and gets nothing (an agent never writes, unasked, where approved or running work reads).
 * Pure: main runs `planProposal` under the board's lock (`ArtifactStore.updateBoardFrom`).
 */
import { z } from 'zod';
import { boardPlanColumn } from './board-plan.js';
import { BOARD_LIMITS, BoardOpError, resolveRoles, type BoardCard, type BoardOp, type KanbanBoard } from './board.js';

export const PROPOSE_CARD_LIMITS = {
  title: 200,
  why: 4000,
  evidence: 8000,
  /** Proposals one agent may make (cards and comments together): a builder files a few, never a flood. */
  perAgent: 10,
} as const;

/** The highest priority a proposal may carry: a person raises it when they approve the card. */
export const PROPOSE_CARD_PRIORITIES = ['P2', 'P3'] as const;

export const ProposeCardInput = z.object({
  title: z.string().trim().min(3).max(PROPOSE_CARD_LIMITS.title),
  why: z.string().trim().min(1).max(PROPOSE_CARD_LIMITS.why),
  evidence: z.string().trim().min(1).max(PROPOSE_CARD_LIMITS.evidence),
  /** Only P2 or P3, and only when the board has a Priority select with that option (never a new option). */
  priority: z.enum(PROPOSE_CARD_PRIORITIES).optional(),
});
export type ProposeCardInput = z.infer<typeof ProposeCardInput>;

/** Who proposed (telemetry `card_proposed.by`): the card's builder, or the reviewer of its work. */
export type ProposedBy = 'builder' | 'reviewer';

/* ---------------------------------------------------------------- near-duplicates */

const STOP_WORDS = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'to', 'for', 'is', 'are', 'was', 'be', 'being', 'been', 'and', 'or', 'with', 'when', 'at', 'by', 'from', 'it', 'its', 'as', 'into', 'that', 'this']);

/** A title's words for comparison: lower case, no accents or punctuation, no stop words, a plural `s` dropped. */
export function titleWords(title: string): string[] {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP_WORDS.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

function bigrams(words: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of words) {
    if (w.length === 1) out.set(w, (out.get(w) ?? 0) + 1);
    for (let i = 0; i < w.length - 1; i++) {
      const g = w.slice(i, i + 2);
      out.set(g, (out.get(g) ?? 0) + 1);
    }
  }
  return out;
}

/**
 * How close two titles are, 0 to 1: the larger of the word overlap (Jaccard over `titleWords`) and the
 * letter-pair overlap (Dice over the words' bigrams), so a reworded title and a small typo both count.
 */
export function titleSimilarity(a: string, b: string): number {
  const wa = titleWords(a);
  const wb = titleWords(b);
  if (!wa.length || !wb.length) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0;
  const sa = new Set(wa);
  const sb = new Set(wb);
  let both = 0;
  for (const w of sa) if (sb.has(w)) both++;
  const jaccard = both / (sa.size + sb.size - both);
  const ga = bigrams(wa);
  const gb = bigrams(wb);
  let common = 0;
  let total = 0;
  for (const [g, n] of ga) {
    common += Math.min(n, gb.get(g) ?? 0);
    total += n;
  }
  for (const n of gb.values()) total += n;
  const dice = total ? (2 * common) / total : 0;
  return Math.max(jaccard, dice);
}

/** At or above this, a proposed title is the same problem as the open card's (a comment, not a card). */
export const NEAR_DUPLICATE = 0.8;

/** The open card (outside the done columns) whose title is closest to `title`, when it is a near-duplicate. */
export function nearDuplicate(board: KanbanBoard, title: string): BoardCard | undefined {
  const done = new Set(resolveRoles(board).done);
  let best: { card: BoardCard; score: number } | undefined;
  for (const card of board.cards) {
    if (done.has(card.column)) continue;
    const score = titleSimilarity(title, card.title);
    if (score >= NEAR_DUPLICATE && (!best || score > best.score)) best = { card, score };
  }
  return best?.card;
}

/* ---------------------------------------------------------------- the batch */

export type ProposalPlan =
  | { kind: 'card'; ops: BoardOp[]; column: string }
  | { kind: 'comment'; ops: BoardOp[]; cardId: string; title: string }
  /** A near-duplicate in the queue, in progress or in review: already tracked, nothing is written. */
  | { kind: 'existing'; ops: []; cardId: string; title: string; column: string };

const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 12).trimEnd()}\n\n[…cut]`);

/** How the proposer came across the problem: building the source card, or reviewing the work on it. */
const doing = (by: ProposedBy) => (by === 'reviewer' ? 'reviewing the work on' : 'working on');

/** The new card's body: why, the evidence, and where it was found. */
export function proposalBody(input: Pick<ProposeCardInput, 'why' | 'evidence'>, source: Pick<BoardCard, 'id' | 'title'>, by: ProposedBy = 'builder'): string {
  return cut(`## Why\n\n${input.why}\n\n## Evidence\n\n${input.evidence}\n\n---\nFound on the way while ${doing(by)} "${source.title}" (card ${source.id}); that card did not cause it.`, BOARD_LIMITS.body);
}

/** The comment a near-duplicate gets instead of a new card. */
export function proposalComment(input: ProposeCardInput, source: Pick<BoardCard, 'id' | 'title'>, by: ProposedBy = 'builder'): string {
  return cut(`Found on the way again, while ${doing(by)} "${source.title}" (card ${source.id}): ${input.title}\n\nWhy: ${input.why}\n\nEvidence: ${input.evidence}`, BOARD_LIMITS.comment);
}

/**
 * The batch for one proposal, from the board as it is under the lock. A near-duplicate of an open card
 * becomes one `add_comment` on it when it sits in a column without a role (a proposal nobody approved
 * yet); one in the queue, in progress or in review is `existing` (no write: approved or running work
 * never gets an agent's text it did not ask for). Else one `add_card` in the plan column (never the queue), linked to
 * the source card, with Priority P2 or P3 only when asked and the board has that option. Throws a
 * `BoardOpError` the agent can act on when the source card is gone or no column can take the card.
 */
export function planProposal(board: KanbanBoard, sourceCardId: string, input: ProposeCardInput, by: ProposedBy = 'builder'): ProposalPlan {
  const source = board.cards.find((c) => c.id === sourceCardId);
  if (!source) throw new BoardOpError('The card you were started for is no longer on its board, so oIDE cannot link a proposal to it. Mention the problem in your summary instead.');
  const dup = nearDuplicate(board, input.title);
  if (dup) {
    const r = resolveRoles(board);
    if (dup.column === r.queue || dup.column === r.inProgress || dup.column === r.inReview) {
      return { kind: 'existing', cardId: dup.id, title: dup.title, column: board.columns.find((c) => c.id === dup.column)?.name ?? dup.column, ops: [] };
    }
    return { kind: 'comment', cardId: dup.id, title: dup.title, ops: [{ op: 'add_comment', cardId: dup.id, text: proposalComment(input, source, by) }] };
  }
  const column = boardPlanColumn(board);
  const queue = resolveRoles(board).queue;
  if (!column || column.id === queue) throw new BoardOpError('This board has no column for proposed cards (every column is the queue or done). Mention the problem in your summary instead.');
  const priority = input.priority ? priorityProp(board, input.priority) : undefined;
  return {
    kind: 'card',
    column: column.id,
    ops: [{ op: 'add_card', title: input.title, column: column.id, body: proposalBody(input, source, by), foundOn: source.id, ...(priority ? { props: priority } : {}) }],
  };
}

/** `{ <Priority property id>: <option id> }` when the board has a Priority select with that option. */
function priorityProp(board: KanbanBoard, priority: (typeof PROPOSE_CARD_PRIORITIES)[number]): Record<string, string> | undefined {
  const p = board.properties.find((x) => x.type === 'select' && x.name.trim().toLowerCase() === 'priority');
  const o = p?.options?.find((x) => x.name.trim().toLowerCase() === priority.toLowerCase());
  return p && o ? { [p.id]: o.id } : undefined;
}
