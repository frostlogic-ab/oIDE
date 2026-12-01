/**
 * Pure helpers for kanban boards (artifact kind `board`, ADR 0022): colours on the dark UI, the chips a
 * card shows, search, and the goal an agent started from a card gets. No React, no bridge.
 */
import { acceptanceCriteria, applyBoardOps, BOARD_OIDE_AUTHOR, BOARD_OIDE_AUTHOR_NAME, displayValue, hasAcceptanceCriteriaHeading, resolveRoles, type BoardCard, type BoardCardMove, type BoardOp, type BoardPropertyType, type BoardColor, type BoardColumn, type BoardProperty, type BoardRole, type KanbanBoard } from '@oide/protocol';

/**
 * Base hues on the oIDE palette: gray, yellow, green, blue, purple and red are design tokens (ink-3,
 * warn, ok, accent, the violet accent option, bad); brown, orange and pink are board-only hues of the
 * same lightness (design-system.md › Board colours). Chips and column headers use the hue as text on a
 * ~15% tint of itself over the dark surface (at least 4.5:1).
 */
export const BOARD_HUE: Record<BoardColor, string> = {
  gray: '#9AA3AE',
  brown: '#C4A484',
  orange: '#EDA86A',
  yellow: '#F2C078',
  green: '#7FC8A9',
  blue: '#7AA2F7',
  purple: '#C4A7E7',
  pink: '#E79AC0',
  red: '#F08A8A',
};

export const COLOR_LABEL: Record<BoardColor, string> = {
  gray: 'Gray',
  brown: 'Brown',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
  pink: 'Pink',
  red: 'Red',
};

/** Inline styles for a coloured chip or column label. */
export function chipStyle(color: BoardColor): { color: string; background: string; borderColor: string } {
  const hue = BOARD_HUE[color];
  return { color: hue, background: `${hue}26`, borderColor: `${hue}40` };
}

/** A column's lane background: a faint tint of its colour. */
export function laneStyle(color: BoardColor): { background: string } {
  return { background: `${BOARD_HUE[color]}0D` };
}

/** A card in a column: the card surface with a little of the column's colour. */
export function cardStyle(color: BoardColor): { background: string } {
  return { background: `color-mix(in srgb, ${BOARD_HUE[color]} 7%, var(--color-card))` };
}

export const PROPERTY_TYPE_LABEL: Record<BoardProperty['type'], string> = {
  select: 'Select',
  multi_select: 'Multi-select',
  text: 'Text',
  number: 'Number',
  date: 'Date',
  checkbox: 'Checkbox',
  url: 'Link',
};

export interface Chip {
  key: string;
  label: string;
  /** Option colour; plain chips (text, numbers, dates) have none. */
  color?: BoardColor;
  /** "Priority: P1", for screen readers and the tooltip. */
  title: string;
}

/** The chips a card shows: every property marked "show on card" that has a value, in property order. */
export function cardChips(board: KanbanBoard, card: BoardCard): Chip[] {
  const out: Chip[] = [];
  for (const p of board.properties) {
    if (!p.showOnCard) continue;
    const v = card.props[p.id];
    if (v === undefined) continue;
    if (p.type === 'select' || p.type === 'multi_select') {
      for (const id of Array.isArray(v) ? v : [String(v)]) {
        const o = p.options?.find((x) => x.id === id);
        if (o) out.push({ key: `${p.id}:${o.id}`, label: o.name, color: o.color, title: `${p.name}: ${o.name}` });
      }
    } else if (p.type === 'checkbox') {
      if (v === true) out.push({ key: p.id, label: p.name, title: `${p.name}: yes` });
    } else {
      const text = String(v);
      out.push({ key: p.id, label: text.length > 40 ? `${text.slice(0, 39)}…` : text, title: `${p.name}: ${text}` });
    }
  }
  return out;
}

/** Cards of each column, in board order. */
export function cardsByColumn(board: KanbanBoard, cards: readonly BoardCard[] = board.cards): Map<string, BoardCard[]> {
  const m = new Map<string, BoardCard[]>(board.columns.map((c) => [c.id, []]));
  for (const c of cards) m.get(c.column)?.push(c);
  return m;
}

/** Cards matching a search: the title, the body and property values (case-insensitive). */
export function filterCards(board: KanbanBoard, query: string): BoardCard[] {
  const q = query.trim().toLowerCase();
  if (!q) return board.cards;
  return board.cards.filter((c) => {
    if (c.title.toLowerCase().includes(q) || c.body.toLowerCase().includes(q)) return true;
    return board.properties.some((p) => {
      const v = displayValue(p, c.props[p.id]);
      return v !== undefined && String(Array.isArray(v) ? v.join(' ') : v).toLowerCase().includes(q);
    });
  });
}

/** The column a role points at (`resolveRoles`: the board's roles, then the name patterns for in progress and in review). */
function roleColumn(board: KanbanBoard, role: 'inProgress' | 'inReview'): BoardColumn | undefined {
  const id = resolveRoles(board)[role];
  return id ? board.columns.find((c) => c.id === id) : undefined;
}

export const ROLE_LABEL: Record<BoardRole, string> = { queue: 'Queue', inProgress: 'In progress', inReview: 'In review', done: 'Done' };

/**
 * The role a column has, as Board settings shows and sets it: the queue, in progress and in review
 * from `board.roles` only; Done as in effect (`resolveRoles`: without `roles.done`, columns named
 * like Shipped or Won't do), so a column that already closes cards says so.
 */
export function roleOfColumn(board: KanbanBoard, columnId: string): BoardRole | null {
  const r = board.roles;
  if (r?.queue === columnId) return 'queue';
  if (r?.inProgress === columnId) return 'inProgress';
  if (r?.inReview === columnId) return 'inReview';
  if (resolveRoles(board).done.includes(columnId)) return 'done';
  return null;
}

/**
 * The `set_roles` operation that gives `columnId` the role `role` (null: none). A single role moves
 * here from the column that had it; the column's old role is cleared.
 */
export function setRoleOp(board: KanbanBoard, columnId: string, role: BoardRole | null): Extract<BoardOp, { op: 'set_roles' }> {
  const had = roleOfColumn(board, columnId);
  // The Done columns in effect (the name fallback included), so changing one keeps the others.
  const done = resolveRoles(board).done;
  const op: Extract<BoardOp, { op: 'set_roles' }> = { op: 'set_roles' };
  if (had === 'done' && role !== 'done') op.done = done.filter((x) => x !== columnId);
  else if (had && had !== 'done' && had !== role) op[had] = null;
  if (role === 'done') {
    if (had !== 'done') op.done = [...done, columnId];
  } else if (role) op[role] = columnId;
  return op;
}

/** When a person approved a card (from `artifacts.boardApprovals`). */
export type CardApproval = { at: number; state: 'approved' | 'changed' };

/**
 * The approvals as main will have them after the user's own batch (shown at once, replaced by main's
 * answer): cards that left the queue lose theirs, cards this batch put into the queue are approved.
 */
export function approvalsAfterUserMove(prev: Record<string, CardApproval>, board: KanbanBoard, moves: readonly BoardCardMove[], now = Date.now()): Record<string, CardApproval> {
  const queue = resolveRoles(board).queue;
  const next: Record<string, CardApproval> = {};
  for (const [id, a] of Object.entries(prev)) {
    const card = board.cards.find((c) => c.id === id);
    if (card && queue && card.column === queue && !moves.some((m) => m.cardId === id && m.from === queue)) next[id] = a;
  }
  for (const m of moves) {
    if (queue && m.to === queue && board.cards.find((c) => c.id === m.cardId)?.column === queue) next[m.cardId] = { at: now, state: 'approved' };
  }
  return next;
}

/**
 * Cards `card` may wait for (the Blocked by search): on the board, not itself, not already a blocker,
 * and not one that already waits for it, directly or through others (that would make a loop). Matched
 * on the title (case-insensitive), at most `limit`.
 */
export function blockerCandidates(board: KanbanBoard, card: BoardCard, query: string, limit = 8): BoardCard[] {
  const waiting = new Set<string>([card.id]);
  // Everything that waits for `card`, through any chain.
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of board.cards) {
      if (!waiting.has(c.id) && c.blockedBy?.some((id) => waiting.has(id))) {
        waiting.add(c.id);
        grew = true;
      }
    }
  }
  const have = new Set(card.blockedBy ?? []);
  const q = query.trim().toLowerCase();
  return board.cards.filter((c) => !waiting.has(c.id) && !have.has(c.id) && (!q || c.title.toLowerCase().includes(q))).slice(0, limit);
}

/** What a card's approval reads like, for a card in the queue column. */
export function approvalText(a: CardApproval | undefined, date: (ts: number) => string): string {
  if (!a) return 'Not approved by a person';
  return a.state === 'approved' ? `Approved by you · ${date(a.at)}` : 'Changed since you approved it';
}

/** Biggest goal a card hands to Spawn (the protocol allows 100 000 characters). */
const MAX_GOAL = 60_000;

/**
 * "Add acceptance criteria": `body` with an `## Acceptance criteria` heading and one empty item
 * appended, and where the cursor goes (the end of that item). A body that already has the heading
 * comes back unchanged, with the cursor at its end.
 */
export function withAcceptanceCriteria(body: string): { body: string; cursor: number } {
  if (hasAcceptanceCriteriaHeading(body)) return { body, cursor: body.length };
  const before = body.trimEnd();
  const next = `${before}${before ? '\n\n' : ''}## Acceptance criteria\n\n- [ ] `;
  return { body: next, cursor: next.length };
}

/**
 * Whether the board has column roles for agents' work (Board settings > Columns: In progress, In
 * review or Done). Then main moves a card after its agent and comments on it (kanban-boards.md › Cards
 * follow their agents), so the goal no longer asks the agent to.
 */
export function boardHasWorkRoles(board: KanbanBoard): boolean {
  const r = board.roles;
  return !!r && (r.inProgress !== undefined || r.inReview !== undefined || (r.done?.length ?? 0) > 0);
}

/** Who wrote a comment, as the card shows it: You, oIDE, or the agent (its live title, else the name it had). */
export function commentAuthorLabel(author: string, name: string | undefined, agentTitle: (id: string) => string | undefined): string {
  if (author === 'user') return 'You';
  if (author === BOARD_OIDE_AUTHOR) return BOARD_OIDE_AUTHOR_NAME;
  const id = author.startsWith('agent:') ? author.slice(6) : author;
  return agentTitle(id) ?? name ?? 'An agent';
}

/** The line a goal gets after the ticket when the card has acceptance criteria. */
export const CRITERIA_LINE = 'The acceptance criteria above are how this work will be judged.';

/**
 * The goal of an agent started from a card ("Start an agent"): the ticket (title, properties, body,
 * the latest comments), a line saying the acceptance criteria are how the work will be judged (when
 * the card has some) and how to read the card with the board tools. On a board without work roles
 * (`boardHasWorkRoles`) it also asks the agent to move the card and comment on it; with roles, main
 * does both (kanban-boards.md › Cards follow their agents).
 */
export function goalForCard(board: KanbanBoard, card: BoardCard, ids: { boardId: string; boardTitle: string }): string {
  const props = board.properties
    .map((p) => {
      const v = displayValue(p, card.props[p.id]);
      return v === undefined ? null : `${p.name}: ${Array.isArray(v) ? v.join(', ') : String(v)}`;
    })
    .filter((x): x is string => x !== null);
  // The board's roles first (Board settings > Columns), then a column named like one.
  const doing = roleColumn(board, 'inProgress');
  const review = roleColumn(board, 'inReview');
  const comments = card.comments.slice(-5).map((m) => `- ${m.authorName ?? (m.author === 'user' ? 'User' : m.author)}: ${m.text}`);
  const ticket = [`# ${card.title}`, props.length ? props.join(' · ') : '', card.body.trim(), comments.length ? `Latest comments:\n${comments.join('\n')}` : '']
    .filter(Boolean)
    .join('\n\n');
  // oIDE's tools by their own names (board_read, board_update): the goal is written before the agent CLI is picked,
  // and each CLI prefixes them its own way (Claude Code `mcp__oide__board_read`, Antigravity `mcp_oide_board_read`).
  const steps = [
    `This task is a ticket on the oIDE kanban board "${ids.boardTitle}" (board id ${ids.boardId}, card id ${card.id}). Read the card in full with oIDE's board_read tool {"id":"${ids.boardId}","cardId":"${card.id}"}.`,
    // With roles, oIDE moves the card and comments on it as the agent works: no board_update (and no permission prompt) needed.
    ...(boardHasWorkRoles(board)
      ? []
      : [
          doing ? `When you start, move the card to "${doing.name}" with oIDE's board_update tool (op move_card).` : "When you start, move the card to the column that means work is in progress with oIDE's board_update tool (op move_card), if there is one.",
          `When you finish, add a comment on the card (op add_comment) with what you did${review ? `, and move it to "${review.name}" when you submit for review` : ''}.`,
        ]),
  ];
  // The card's acceptance criteria (kanban-boards.md › Acceptance criteria) are what the reviewer will judge.
  const judged = acceptanceCriteria(card.body).length ? `\n\n${CRITERIA_LINE}` : '';
  const text = `${ticket}${judged}\n\n---\n${steps.join('\n')}`;
  return text.length > MAX_GOAL ? `${ticket.slice(0, MAX_GOAL - 2000)}\n\n[…the card is longer: read it with board_read]${judged}\n\n---\n${steps.join('\n')}` : text;
}

/**
 * How many cards would lose all or part of their value if `property` became `to` (a dry run of the
 * same conversion main does). 0 when nothing is lost or the change can't apply.
 */
export function typeChangeLoss(board: KanbanBoard, propertyId: string, to: BoardPropertyType): number {
  let after: KanbanBoard;
  try {
    after = applyBoardOps(board, [{ op: 'update_property', property: propertyId, type: to }], { author: 'user' }).board;
  } catch {
    return 0;
  }
  let lost = 0;
  board.cards.forEach((c, i) => {
    const was = c.props[propertyId];
    const now = after.cards[i]?.props[propertyId];
    if (was === undefined) return;
    if (now === undefined || (Array.isArray(was) && (Array.isArray(now) ? now.length : 1) < was.length)) lost++;
  });
  return lost;
}

/** The index a dragged card lands at in a column, from the pointer's Y and the cards' boxes. */
export function dropIndex(pointerY: number, boxes: ReadonlyArray<{ top: number; height: number }>): number {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    if (pointerY < b.top + b.height / 2) return i;
  }
  return boxes.length;
}
