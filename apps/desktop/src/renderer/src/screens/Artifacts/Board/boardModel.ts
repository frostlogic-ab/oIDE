/**
 * Pure helpers for kanban boards (artifact kind `board`, ADR 0022): colours on the dark UI, the chips a
 * card shows, search, roles and approvals. No React, no bridge. (The goal of a card's agent,
 * `goalForCard`, lives in @oide/protocol: main builds the same text for Autopilot.)
 */
import { applyBoardOps, BOARD_OIDE_AUTHOR, BOARD_OIDE_AUTHOR_NAME, displayValue, hasAcceptanceCriteriaHeading, MAIN_FIX_APPROVAL_TEXT, resolveRoles, type AgentSummary, type BoardCard, type BoardCardMove, type BoardOp, type BoardPropertyType, type BoardColor, type BoardProperty, type BoardRole, type KanbanBoard } from '@oide/protocol';
import { APPROVAL_TIPS } from '../../../lib/badgeTips';
import { matchesWords, queryWords } from '../../../lib/search';

/**
 * Base hues on the oIDE palette: gray, yellow, green, blue, purple and red are design tokens (ink-3,
 * warn, ok, accent, the violet accent option, bad), and so are brown and pink (also the Board and Design
 * type badges in the Artifacts grid); orange is a board-only hue of the same lightness (design-system.md ›
 * Board colours). Chips and column headers use the hue as text on a ~15% tint of itself over the dark
 * surface (at least 4.5:1).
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

/**
 * Cards matching a search: every word of the query, in any order, in the title, the body or the
 * property values (case-insensitive; `lib/search`).
 */
export function filterCards(board: KanbanBoard, query: string): BoardCard[] {
  const words = queryWords(query);
  if (!words.length) return board.cards;
  return board.cards.filter((c) => {
    const values = board.properties.map((p) => {
      const v = displayValue(p, c.props[p.id]);
      return v === undefined ? '' : String(Array.isArray(v) ? v.join(' ') : v);
    });
    return matchesWords([c.title, c.body, ...values], words);
  });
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

/**
 * When a person approved a card (from `artifacts.boardApprovals`). `by: 'setting'`: oIDE's fixer card for a
 * failing main, approved by Fix main on its own (ADR 0037 amendment 2026-12-07).
 */
/**
 * A queue card's approval as main reports it (`artifacts.boardApprovals`), with Autopilot triage of it (ADR 0057):
 * when triage last edited or decided, its verdict (unset while pending), its note (plain text from the agent) and the
 * board version that shows the card as the person approved it.
 */
export type CardTriage = { at: number; verdict?: 'ready' | 'needs_person'; note?: string; approvedVersion: number };
export type CardApproval = { at: number; state: 'approved' | 'changed'; by?: 'person' | 'setting'; approvedVersion?: number; approvedHash?: string; triage?: CardTriage };

/**
 * Where triage stands on a queue card while it gates dispatch (Autopilot on for the board and the setting on):
 * `pending` (approved, no verdict yet: the Triaging chip), `ready`, `needs_person` (the Needs you chip), or
 * undefined when triage has nothing to say (not approved, changed since, oIDE's own fixer card, or triage off).
 */
export function triageStateOf(a: CardApproval | null | undefined, triageOn: boolean): 'pending' | 'ready' | 'needs_person' | undefined {
  if (!triageOn || !a || a.state !== 'approved' || a.by === 'setting') return undefined;
  return a.triage?.verdict ?? 'pending';
}

/**
 * The cards in the queue column that no person's approval covers (never approved, or changed since), in board order:
 * the ones with Approve in their menu, and the list of the Approve cards dialog. None while approvals load (null).
 */
export function cardsToApprove(board: KanbanBoard, approvals: Record<string, CardApproval> | null): BoardCard[] {
  const queue = resolveRoles(board).queue;
  if (!queue || !approvals) return [];
  return board.cards.filter((c) => c.column === queue && approvals[c.id]?.state !== 'approved');
}

/** The title main gives a proposed-cards triage (`boardTriageTitle(n, 'proposed')`: "Triage: 3 proposed cards"). */
const PROPOSED_TRIAGE_TITLE = /^Triage: \d+ proposed cards?$/;

/**
 * The proposed-cards triage live on this board (kanban-boards.md › Triage proposed cards), for the plan column's
 * Start triage button: a board triage conversation (`boardTriage`, not archived) that this screen started
 * (`startedId`) or that carries main's proposed-triage title. Main keeps the round's scope to itself, so a
 * renamed one started elsewhere is missed here; main still refuses a second one with `busy`, and says which.
 */
export function liveProposedTriage(agents: Iterable<AgentSummary | undefined>, boardId: string, startedId?: string | null): AgentSummary | undefined {
  let found: AgentSummary | undefined;
  for (const a of agents) {
    if (!a || a.artifactId !== boardId || !a.boardTriage || a.archived) continue;
    if (a.id !== startedId && !PROPOSED_TRIAGE_TITLE.test(a.title)) continue;
    if (!found || a.createdAt > found.createdAt) found = a;
  }
  return found;
}

/** One line of a line diff: kept, removed (only in the approved version) or added (only now). */
export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string };

/** A small line diff (longest common subsequence): enough for a card's description. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  // Too long for the table (a card body is at most a few hundred lines): all removed, then all added.
  if (a.length * b.length > 400_000) return [...a.map((text) => ({ kind: 'removed' as const, text })), ...b.map((text) => ({ kind: 'added' as const, text }))];
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: 'removed', text: a[i++]! });
    else out.push({ kind: 'added', text: b[j++]! });
  }
  while (i < n) out.push({ kind: 'removed', text: a[i++]! });
  while (j < m) out.push({ kind: 'added', text: b[j++]! });
  return out;
}

/**
 * What changed in a card since the person approved it (by triage, or by anyone when the approval no longer holds): its
 * title, description and blockers (by title), and how many linked designs came or went, when they differ.
 */
export interface CardChanges {
  title?: { before: string; after: string };
  body?: DiffLine[];
  blockers?: { added: string[]; removed: string[] };
  designs?: { added: number; removed: number };
}

/**
 * The card as the person approved it (`before`, from the board version `approvedVersion`) against the card now:
 * undefined when the title, body, blockers and designs are the same. Blockers are named by their title on the board now (or
 * then, for one that is gone), never by id.
 */
export function cardChanges(before: { board: KanbanBoard; card: BoardCard }, after: { board: KanbanBoard; card: BoardCard }): CardChanges | undefined {
  const out: CardChanges = {};
  if (before.card.title !== after.card.title) out.title = { before: before.card.title, after: after.card.title };
  if (before.card.body !== after.card.body) out.body = diffLines(before.card.body, after.card.body);
  const was = new Set(before.card.blockedBy ?? []);
  const now = new Set(after.card.blockedBy ?? []);
  const name = (id: string) => after.board.cards.find((c) => c.id === id)?.title ?? before.board.cards.find((c) => c.id === id)?.title ?? id;
  const added = [...now].filter((id) => !was.has(id)).map(name);
  const removed = [...was].filter((id) => !now.has(id)).map(name);
  if (added.length || removed.length) out.blockers = { added, removed };
  const designsWas = before.card.designs ?? [];
  const designsNow = after.card.designs ?? [];
  const designs = { added: designsNow.filter((id) => !designsWas.includes(id)).length, removed: designsWas.filter((id) => !designsNow.includes(id)).length };
  if (designs.added || designs.removed) out.designs = designs;
  return out.title || out.body || out.blockers || out.designs ? out : undefined;
}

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
  if (!a) return APPROVAL_TIPS.none.chip;
  if (a.by === 'setting') return a.state === 'approved' ? MAIN_FIX_APPROVAL_TEXT : 'Changed since oIDE wrote it: approve it yourself';
  return a.state === 'approved' ? `Approved by you · ${date(a.at)}` : APPROVAL_TIPS.changed.chip;
}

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

/** Who wrote a comment, as the card shows it: You, oIDE, or the agent (its live title, else the name it had). */
export function commentAuthorLabel(author: string, name: string | undefined, agentTitle: (id: string) => string | undefined): string {
  if (author === 'user') return 'You';
  if (author === BOARD_OIDE_AUTHOR) return BOARD_OIDE_AUTHOR_NAME;
  const id = author.startsWith('agent:') ? author.slice(6) : author;
  return agentTitle(id) ?? name ?? 'An agent';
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
