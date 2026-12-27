import { z } from 'zod';
import { sha256Hex } from './sha256.js';
import { cardImageRefs } from './board-images.js';

/**
 * Kanban boards (artifact kind `board`, ADR 0022). A board is one JSON file (`board.json`) in an
 * artifact folder, so it gets versions, history, restore, repo sharing and the artifact agent like
 * every other artifact. Users and agents change it through the same operations (`BoardOp`), applied
 * by main under the artifact's lock (`applyBoardOps`): a drag in the UI and an agent's
 * `board_update` call are the same thing, and neither can lose the other's change.
 *
 * Everything is customisable, as in Notion: the columns (name, colour, order), the card properties
 * (select, multi-select, text, number, date, checkbox, link; options with colours) and which
 * properties show on the cards. Cards have a title, property values, a Markdown body, comments and
 * the oIDE agents working on them.
 */

export const BOARD_FILE = 'board.json';
export const BOARD_FORMAT = 'oide-board';

export const BOARD_LIMITS = {
  columns: 50,
  properties: 40,
  options: 100,
  cards: 2000,
  name: 100,
  title: 500,
  body: 50_000,
  text: 2000,
  comments: 200,
  comment: 5000,
  agents: 20,
  /** Cards one card waits for (`blockedBy`). */
  blockedBy: 20,
  /** Designs (and whiteboards) one card links (`designs`). */
  designs: 10,
  ops: 200,
} as const;

export const BOARD_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;
export const BoardColor = z.enum(BOARD_COLORS);
export type BoardColor = z.infer<typeof BoardColor>;

export const BOARD_PROPERTY_TYPES = ['select', 'multi_select', 'text', 'number', 'date', 'checkbox', 'url'] as const;
export const BoardPropertyType = z.enum(BOARD_PROPERTY_TYPES);
export type BoardPropertyType = z.infer<typeof BoardPropertyType>;

/** Names an object's own machinery: never an id (values are stored in plain objects keyed by id). */
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const BoardId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Ids are 1 to 64 letters, digits, - or _')
  .refine((s) => !RESERVED_IDS.has(s), 'This id is reserved');
const Name = z.string().trim().min(1).max(BOARD_LIMITS.name);
/** An artifact id (a design or whiteboard a card links): the store makes UUIDs. */
const ArtifactRef = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/, 'An artifact id is 1 to 128 letters, digits, ., - or _');
/** A calendar date, `YYYY-MM-DD`. */
const DateValue = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');

export const BoardOption = z.object({ id: BoardId, name: Name, color: BoardColor });
export type BoardOption = z.infer<typeof BoardOption>;

export const BoardProperty = z.object({
  id: BoardId,
  name: Name,
  type: BoardPropertyType,
  /** Choices of a select or multi-select property, in display order. */
  options: z.array(BoardOption).max(BOARD_LIMITS.options).optional(),
  /** Shown as a chip on the card (always shown in the card's detail). */
  showOnCard: z.boolean().default(true),
});
export type BoardProperty = z.infer<typeof BoardProperty>;

export const BoardColumn = z.object({ id: BoardId, name: Name, color: BoardColor });
export type BoardColumn = z.infer<typeof BoardColumn>;

/** A property value: an option id (select), option ids (multi-select), text, a URL, a date, a number or a flag. */
export const BoardValue = z.union([z.string().max(BOARD_LIMITS.text), z.number().finite(), z.boolean(), z.array(BoardId).max(BOARD_LIMITS.options)]);
export type BoardValue = z.infer<typeof BoardValue>;

export const BoardComment = z.object({
  id: BoardId,
  /** `user`, `agent:<agent id>`, or `oide` (main, when a card follows its agent: `BOARD_OIDE_AUTHOR`). */
  author: z.string().max(200),
  /** The agent's title when it wrote the comment (agents come and go; the comment stays readable). */
  authorName: z.string().max(200).optional(),
  ts: z.number(),
  text: z.string().min(1).max(BOARD_LIMITS.comment),
});
export type BoardComment = z.infer<typeof BoardComment>;

export const BoardCard = z.object({
  id: BoardId,
  title: z.string().max(BOARD_LIMITS.title),
  column: BoardId,
  /** Values by property id; a property with no value is left out. */
  props: z.record(BoardId, BoardValue).default({}),
  /** Markdown: the spec of the ticket. */
  body: z.string().max(BOARD_LIMITS.body).default(''),
  comments: z.array(BoardComment).max(BOARD_LIMITS.comments).default([]),
  /** oIDE agents started on this card (newest last). */
  agents: z.array(z.string().max(128)).max(BOARD_LIMITS.agents).default([]),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** `user` or `agent:<agent id>`. */
  createdBy: z.string().max(200).optional(),
  /**
   * Cards this card waits for (ids on this board). The card is blocked while one of them is outside
   * the done columns (`isBlocked`). Missing means none (boards from older builds have no field).
   */
  blockedBy: z.array(BoardId).max(BOARD_LIMITS.blockedBy).optional(),
  /**
   * The card whose agent found this problem on the way (`propose_card`, kanban-boards.md › Found on the
   * way). A link only: it never blocks, approves or moves anything. Missing means none; a source card
   * that is deleted takes the link with it.
   */
  foundOn: BoardId.optional(),
  /**
   * Designs (or whiteboards) this card is built from: artifact ids (kanban-boards.md › Designs). Main
   * checks each new link (a design or whiteboard the board's project may see); a design deleted later
   * leaves its id here (the card shows "Design deleted"). Builders get each one as context. Missing
   * means none.
   */
  designs: z.array(ArtifactRef).max(BOARD_LIMITS.designs).optional(),
});
export type BoardCard = z.infer<typeof BoardCard>;

/**
 * What some columns mean (column ids). `queue`: the cards a person approved for work (Autopilot takes
 * them from there); `inProgress` and `inReview`: where cards go while an agent works and when it
 * submits; `done`: the columns that close a card (a blocker in one no longer blocks). Only the user
 * sets roles (`set_roles`). A board without `roles` has no queue.
 */
export const BoardRoles = z.object({
  queue: BoardId.optional(),
  inProgress: BoardId.optional(),
  inReview: BoardId.optional(),
  done: z.array(BoardId).max(BOARD_LIMITS.columns).optional(),
});
export type BoardRoles = z.infer<typeof BoardRoles>;
export const BOARD_SINGLE_ROLES = ['queue', 'inProgress', 'inReview'] as const;
export type BoardSingleRole = (typeof BOARD_SINGLE_ROLES)[number];
export type BoardRole = BoardSingleRole | 'done';

/** At most this many sources on one board. */
export const BOARD_SOURCES_MAX = 5;
/**
 * A GitHub label as `gh issue list --label` takes it: GitHub allows 50 characters; no commas or double
 * quotes (gh reads the flag as CSV) and no control characters.
 */
export const IssueLabel = z
  .string()
  .trim()
  .min(1, 'Give the label the issues carry (for example oide).')
  .max(50, 'GitHub labels are at most 50 characters.')
  .refine((s) => ![...s].some((ch) => ch === ',' || ch === '"' || ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127), 'A label has no commas, double quotes or control characters.');

/**
 * Where a board's cards come from besides people and agents (kanban-boards.md › Sources). Only the user
 * sets sources (`set_sources`). `github-issues`: the open issues with `label` in the GitHub repository
 * of the board's project, read through the user's own `gh` (never a token, never GitHub's API from
 * oIDE). A label is required: on a public repository anyone can open an issue, but only people with
 * triage rights can label one. New issues land in `column` (default: Proposed, or the first column
 * that is not the queue), never in the queue.
 */
export const BoardSource = z.object({
  kind: z.literal('github-issues'),
  label: IssueLabel,
  column: BoardId.optional(),
});
export type BoardSource = z.infer<typeof BoardSource>;

export const KanbanBoard = z.object({
  type: z.literal(BOARD_FORMAT),
  version: z.literal(1),
  columns: z.array(BoardColumn).min(1).max(BOARD_LIMITS.columns),
  properties: z.array(BoardProperty).max(BOARD_LIMITS.properties),
  /** Cards in display order: a column shows its cards in this order. */
  cards: z.array(BoardCard).max(BOARD_LIMITS.cards),
  /** What some columns mean (missing on boards from older builds: no queue, see `resolveRoles`). */
  roles: BoardRoles.optional(),
  /**
   * Where cards come from on their own (GitHub issues). Missing means none. Read leniently, as a file is
   * mended rather than refused (a git merge of two branches that each added sources, a hand edit, a kind a
   * later build adds): entries that do not fit are dropped and at most BOARD_SOURCES_MAX are kept. The
   * `set_sources` op stays strict.
   */
  sources: z
    .preprocess(
      (v) => (Array.isArray(v) ? v.filter((x) => BoardSource.safeParse(x).success).slice(0, BOARD_SOURCES_MAX) : v === undefined ? undefined : []),
      z.array(BoardSource).max(BOARD_SOURCES_MAX),
    )
    .optional(),
});
export type KanbanBoard = z.infer<typeof KanbanBoard>;

/* ---------------------------------------------------------------- operations */

/** A column: its id or its name (case-insensitive). */
const ColumnRef = z.string().min(1).max(BOARD_LIMITS.name + 64);
/** A property: its id or its name (case-insensitive). */
const PropertyRef = z.string().min(1).max(BOARD_LIMITS.name + 64);
/**
 * What an operation sets a property to. Select: an option id or name (a new name adds the option).
 * Multi-select: an array of option ids or names (or one). Date: `YYYY-MM-DD`. null clears it.
 */
export const BoardValueInput = z.union([z.string().max(BOARD_LIMITS.text), z.number().finite(), z.boolean(), z.array(z.string().max(BOARD_LIMITS.name + 64)).max(BOARD_LIMITS.options), z.null()]);
export type BoardValueInput = z.infer<typeof BoardValueInput>;
const PropsInput = z.record(z.string().max(BOARD_LIMITS.name + 64), BoardValueInput);
const OptionInput = z.object({ name: Name, color: BoardColor.optional() });
/** A column for a role: its id or name; null clears the role. */
const RoleRef = ColumnRef.nullable();
const Index = z.number().int().nonnegative().max(100_000);

export const BoardOp = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_card'),
    title: z.string().trim().min(1).max(BOARD_LIMITS.title),
    /** Default: the first column. */
    column: ColumnRef.optional(),
    /** Position in the column (0 = top). Default: the bottom. */
    index: Index.optional(),
    props: PropsInput.optional(),
    body: z.string().max(BOARD_LIMITS.body).optional(),
    /** The card it was found on the way of (an id on this board): see `BoardCard.foundOn`. */
    foundOn: BoardId.optional(),
    /** Designs the card links (artifact ids): see `BoardCard.designs`. */
    designs: z.array(ArtifactRef).max(BOARD_LIMITS.designs).optional(),
  }),
  z.object({
    op: z.literal('update_card'),
    cardId: BoardId,
    title: z.string().trim().min(1).max(BOARD_LIMITS.title).optional(),
    body: z.string().max(BOARD_LIMITS.body).optional(),
    /** Only the properties named change; null clears one. */
    props: PropsInput.optional(),
    /** The whole list of cards this one waits for (card ids; [] clears it). */
    blockedBy: z.array(BoardId).max(BOARD_LIMITS.blockedBy).optional(),
    /** The whole list of designs the card links (artifact ids; [] clears it). */
    designs: z.array(ArtifactRef).max(BOARD_LIMITS.designs).optional(),
  }),
  z.object({ op: z.literal('move_card'), cardId: BoardId, column: ColumnRef, index: Index.optional() }),
  z.object({ op: z.literal('delete_card'), cardId: BoardId }),
  z.object({ op: z.literal('add_comment'), cardId: BoardId, text: z.string().trim().min(1).max(BOARD_LIMITS.comment) }),
  z.object({ op: z.literal('delete_comment'), cardId: BoardId, commentId: BoardId }),
  z.object({ op: z.literal('link_agent'), cardId: BoardId, agentId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/) }),
  z.object({ op: z.literal('unlink_agent'), cardId: BoardId, agentId: z.string().min(1).max(128) }),
  /** Link a design (or whiteboard) artifact to the card (kanban-boards.md › Designs); main checks the id. */
  z.object({ op: z.literal('link_artifact'), cardId: BoardId, artifactId: ArtifactRef }),
  z.object({ op: z.literal('unlink_artifact'), cardId: BoardId, artifactId: z.string().min(1).max(128) }),
  z.object({ op: z.literal('add_column'), name: Name, color: BoardColor.optional(), index: Index.optional() }),
  z.object({ op: z.literal('update_column'), column: ColumnRef, name: Name.optional(), color: BoardColor.optional() }),
  z.object({ op: z.literal('move_column'), column: ColumnRef, index: Index }),
  /** Its cards move to `moveCardsTo`; refused when it has cards and none is given. */
  z.object({ op: z.literal('delete_column'), column: ColumnRef, moveCardsTo: ColumnRef.optional() }),
  z.object({
    op: z.literal('add_property'),
    name: Name,
    type: BoardPropertyType,
    options: z.array(OptionInput).max(BOARD_LIMITS.options).optional(),
    showOnCard: z.boolean().optional(),
    index: Index.optional(),
  }),
  /** A new `type` converts every card's value (see `convertProperty`); values that can't convert are cleared. */
  z.object({ op: z.literal('update_property'), property: PropertyRef, name: Name.optional(), type: BoardPropertyType.optional(), showOnCard: z.boolean().optional() }),
  z.object({ op: z.literal('move_property'), property: PropertyRef, index: Index }),
  /** Removes the property and its value on every card. */
  z.object({ op: z.literal('delete_property'), property: PropertyRef }),
  z.object({ op: z.literal('add_option'), property: PropertyRef, name: Name, color: BoardColor.optional() }),
  z.object({ op: z.literal('update_option'), property: PropertyRef, option: z.string().min(1).max(BOARD_LIMITS.name + 64), name: Name.optional(), color: BoardColor.optional() }),
  /** Removes the option and clears it on every card. */
  z.object({ op: z.literal('delete_option'), property: PropertyRef, option: z.string().min(1).max(BOARD_LIMITS.name + 64) }),
  /** Column roles (only the user: main refuses it from agents). Roles left out stay; null clears one. */
  z.object({
    op: z.literal('set_roles'),
    queue: RoleRef.optional(),
    inProgress: RoleRef.optional(),
    inReview: RoleRef.optional(),
    done: z.array(ColumnRef).max(BOARD_LIMITS.columns).nullable().optional(),
  }),
  /** The board's whole list of sources (only the user: main refuses it from agents). [] removes them all. */
  z.object({
    op: z.literal('set_sources'),
    sources: z.array(z.object({ kind: z.literal('github-issues'), label: IssueLabel, column: ColumnRef.optional() })).max(BOARD_SOURCES_MAX),
  }),
]);
export type BoardOp = z.infer<typeof BoardOp>;
export const BoardOps = z.array(BoardOp).min(1).max(BOARD_LIMITS.ops);

/** What one operation made or touched (new ids for the caller). */
export interface BoardOpResult {
  op: BoardOp['op'];
  cardId?: string;
  columnId?: string;
  propertyId?: string;
  optionId?: string;
  commentId?: string;
}

/** An operation that cannot apply (unknown card, a column that still has cards…): the whole batch is refused. */
export class BoardOpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BoardOpError';
  }
}

/**
 * A card that changed column during a batch, in order (`from` null when the batch added it). Main uses
 * these to drop a person's approval when a card leaves the queue, even if it comes back in the same batch.
 */
export interface BoardCardMove {
  cardId: string;
  from: string | null;
  to: string;
}

/**
 * The author of the changes main makes itself (kanban-boards.md › Cards follow their agents): a card
 * moved to in progress, in review or done as its agent works, and the comment that goes with it.
 */
export const BOARD_OIDE_AUTHOR = 'oide';
/** How a comment by `BOARD_OIDE_AUTHOR` is labelled (the board UI and `board_read`). */
export const BOARD_OIDE_AUTHOR_NAME = 'oIDE';

/** How oIDE's one line for a Verified again with only main merged in starts ("Main merged in (9f5b307) · …"). */
export const BOARD_MERGED_IN_LEAD = 'Main merged in';
/** How oIDE's one line for any other re-verify on its own starts. */
export const BOARD_CHANGED_LEAD = 'Checked again after the work changed';
/** How oIDE's one line starts when gate failed work came back on its own after main moved. */
export const BOARD_MAIN_MOVED_LEAD = 'Checked again after main moved';
/** How oIDE's one line starts when a person ran the checks of work held for a line alarm again. */
export const BOARD_LINE_RERUN_LEAD = 'Checked again on request';
/**
 * The first line of an oIDE comment that states the verification gate's outcome (main's `gateLine`, and
 * the re-verify lines above). The card pins the newest one above its comments.
 */
const GATE_LEAD = new RegExp(`^(?:Verified|Gate failed|Needs a person|Checks did not run|${BOARD_MERGED_IN_LEAD}|${BOARD_CHANGED_LEAD}|${BOARD_MAIN_MOVED_LEAD}|${BOARD_LINE_RERUN_LEAD})(?:$|[\\s·:,(])`);

/** Whether a gate line says the work is Verified ("Verified · …", "… · Verified again · …"). */
export function gateLineVerified(line: string | undefined): boolean {
  return !!line && line.split(' · ').some((part) => part === 'Verified' || part === 'Verified again');
}

/**
 * The card's latest gate state: the newest comment by oIDE that leads with the gate's outcome, and that
 * first line. Only main writes comments as `BOARD_OIDE_AUTHOR`, so an agent cannot pin one.
 */
export function latestGateComment(card: Pick<BoardCard, 'comments'>): { comment: BoardComment; line: string } | undefined {
  for (let i = card.comments.length - 1; i >= 0; i--) {
    const m = card.comments[i]!;
    if (m.author !== BOARD_OIDE_AUTHOR) continue;
    const line = m.text.split('\n', 1)[0]!.trim();
    if (GATE_LEAD.test(line)) return { comment: m, line };
  }
  return undefined;
}

export interface BoardOpContext {
  /**
   * `user`, `agent:<agent id>`, or `oide` (`BOARD_OIDE_AUTHOR`: main moving a card after its agent;
   * only main's own code uses it, never an IPC or MCP caller).
   */
  author: string;
  /** The agent's title, kept on its comments. */
  authorName?: string;
  now?: () => number;
  newId?: (prefix: string) => string;
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** The shape of an option id `boardId('o')` makes. */
const GENERATED_OPTION_ID = /^o_[a-z0-9]{10}$/;
/** A short random id (`c_k3j9x0a2mq`); `crypto.getRandomValues` exists in main and the renderer. */
export function boardId(prefix: string): string {
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += ID_CHARS[b % ID_CHARS.length];
  return `${prefix}_${s}`;
}

const fold = (s: string) => s.trim().toLowerCase();

function findColumn(board: KanbanBoard, ref: string): BoardColumn {
  const c = board.columns.find((x) => x.id === ref) ?? board.columns.find((x) => fold(x.name) === fold(ref));
  if (!c) throw new BoardOpError(`No column "${ref}". Columns: ${board.columns.map((x) => x.name).join(', ')}.`);
  return c;
}

function findProperty(board: KanbanBoard, ref: string): BoardProperty {
  const p = board.properties.find((x) => x.id === ref) ?? board.properties.find((x) => fold(x.name) === fold(ref));
  if (!p) throw new BoardOpError(`No property "${ref}". Properties: ${board.properties.map((x) => x.name).join(', ') || 'none'}.`);
  return p;
}

function findCard(board: KanbanBoard, id: string): BoardCard {
  const c = board.cards.find((x) => x.id === id);
  if (!c) throw new BoardOpError(`No card with id ${id}. Read the board again: it may have been deleted.`);
  return c;
}

function findOption(p: BoardProperty, ref: string): BoardOption | undefined {
  return p.options?.find((o) => o.id === ref) ?? p.options?.find((o) => fold(o.name) === fold(ref));
}

function nextColor(used: number): BoardColor {
  return BOARD_COLORS[(used + 1) % BOARD_COLORS.length]!;
}

function uniqueName(existing: Array<{ name: string }>, name: string, what: string): void {
  if (existing.some((x) => fold(x.name) === fold(name))) throw new BoardOpError(`There is already a ${what} named "${name}".`);
}

/** The option for `ref`, added to the property when it is a new name. */
function optionFor(p: BoardProperty, ref: string, newId: (prefix: string) => string): string {
  const hit = findOption(p, ref);
  if (hit) return hit.id;
  // An id oIDE made (`o_` + 10 characters) that is not there is a stale or stand-in id, never a new
  // name: refuse it instead of creating an option called "o_k3j9x0a2mq".
  if (GENERATED_OPTION_ID.test(ref)) throw new BoardOpError(`${p.name} has no option ${ref}. Read the board again: it may have changed.`);
  const name = ref.trim();
  if (!name || name.length > BOARD_LIMITS.name) throw new BoardOpError(`"${ref}" is not a valid option of ${p.name}.`);
  const options = (p.options ??= []);
  if (options.length >= BOARD_LIMITS.options) throw new BoardOpError(`${p.name} already has ${BOARD_LIMITS.options} options.`);
  const o: BoardOption = { id: newId('o'), name, color: nextColor(options.length) };
  options.push(o);
  return o.id;
}

/** A value input made to fit the property's type; undefined clears it. */
function coerceValue(p: BoardProperty, v: BoardValueInput, newId: (prefix: string) => string): BoardValue | undefined {
  if (v === null) return undefined;
  const bad = (want: string) => new BoardOpError(`${p.name} is a ${p.type.replace('_', '-')} property: give ${want}.`);
  switch (p.type) {
    case 'select':
      if (typeof v !== 'string') throw bad('one option name');
      return v.trim() ? optionFor(p, v, newId) : undefined;
    case 'multi_select': {
      const list = typeof v === 'string' ? (v.trim() ? [v] : []) : Array.isArray(v) ? v : null;
      if (!list) throw bad('a list of option names');
      const ids = [...new Set(list.map((x) => optionFor(p, x, newId)))];
      return ids.length ? ids : undefined;
    }
    case 'number': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw bad('a number');
      return n;
    }
    case 'checkbox':
      if (typeof v !== 'boolean') throw bad('true or false');
      return v || undefined;
    case 'date':
      if (typeof v !== 'string' || !DateValue.safeParse(v.trim()).success) throw bad('a date as YYYY-MM-DD');
      return v.trim();
    case 'url':
    case 'text':
      if (typeof v !== 'string') throw bad('text');
      return v.trim() ? v : undefined;
  }
}

function setProps(board: KanbanBoard, card: BoardCard, props: Record<string, BoardValueInput>, newId: (prefix: string) => string): void {
  for (const [ref, v] of Object.entries(props)) {
    const p = findProperty(board, ref);
    const value = coerceValue(p, v, newId);
    if (value === undefined) delete card.props[p.id];
    else card.props[p.id] = value;
  }
}

/** Put `card` at `index` among the cards of its column (the array order is the display order). */
function place(board: KanbanBoard, card: BoardCard, index: number | undefined): void {
  const rest = board.cards.filter((c) => c !== card);
  const inColumn = rest.filter((c) => c.column === card.column);
  if (index === undefined || index >= inColumn.length) {
    const last = inColumn[inColumn.length - 1];
    rest.splice(last ? rest.indexOf(last) + 1 : rest.length, 0, card);
  } else rest.splice(rest.indexOf(inColumn[index]!), 0, card);
  board.cards = rest;
}

function moveIn<T>(list: T[], item: T, index: number): T[] {
  const rest = list.filter((x) => x !== item);
  rest.splice(Math.min(index, rest.length), 0, item);
  return rest;
}

const isSelect = (t: BoardPropertyType) => t === 'select' || t === 'multi_select';

/**
 * Change a property's type and convert every card's value: select ↔ multi-select keep their options
 * (multi → select keeps the first); text values become options of a new select (one per distinct text);
 * a select becomes text as its option names; numbers, dates and links keep values that still fit.
 * Anything else is cleared.
 */
function convertProperty(b: KanbanBoard, p: BoardProperty, to: BoardPropertyType, newId: (prefix: string) => string): void {
  const from = p.type;
  const old = new Map(b.cards.map((c) => [c, c.props[p.id]] as const));
  // The options as they were: a select becoming text needs their names after they are gone.
  const options = p.options;
  const names = (v: BoardValue): string[] => (Array.isArray(v) ? v : [String(v)]).map((id) => options?.find((o) => o.id === id)?.name ?? '').filter(Boolean);
  p.type = to;
  if (isSelect(to)) p.options = isSelect(from) ? (options ?? []) : [];
  else delete p.options;
  for (const [card, v] of old) {
    delete card.props[p.id];
    if (v === undefined) continue;
    let next: BoardValue | undefined;
    if (isSelect(from) && isSelect(to)) {
      const ids = Array.isArray(v) ? v : [String(v)];
      next = to === 'select' ? ids[0] : ids;
    } else if (isSelect(to)) {
      const text = typeof v === 'boolean' ? (v ? 'Yes' : '') : String(v).trim().slice(0, BOARD_LIMITS.name);
      if (text) {
        try {
          const id = optionFor(p, text, newId);
          next = to === 'select' ? id : [id];
        } catch {
          next = undefined;
        }
      }
    } else {
      const text = isSelect(from) ? names(v).join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : '') : String(v);
      if (to === 'text' || to === 'url') next = text.slice(0, BOARD_LIMITS.text) || undefined;
      else if (to === 'number') next = text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : undefined;
      else if (to === 'date') next = DateValue.safeParse(text.trim()).success ? text.trim() : undefined;
      else if (to === 'checkbox') next = v === true || undefined;
    }
    if (next !== undefined && !(Array.isArray(next) && !next.length)) card.props[p.id] = next;
  }
}

/**
 * Apply operations in order to a copy of `board`. All or nothing: the first operation that cannot
 * apply throws `BoardOpError` (with a message the user or agent can act on) and nothing changes.
 * The result is checked with `checkBoard`.
 */
export function applyBoardOps(board: KanbanBoard, ops: readonly BoardOp[], ctx: BoardOpContext): { board: KanbanBoard; results: BoardOpResult[]; moves: BoardCardMove[] } {
  const b = structuredClone(board);
  const now = ctx.now ?? Date.now;
  const newId = ctx.newId ?? boardId;
  const results: BoardOpResult[] = [];
  const moves: BoardCardMove[] = [];
  for (const op of ops) {
    const ts = now();
    switch (op.op) {
      case 'add_card': {
        if (b.cards.length >= BOARD_LIMITS.cards) throw new BoardOpError(`A board holds at most ${BOARD_LIMITS.cards} cards.`);
        const column = op.column ? findColumn(b, op.column) : b.columns[0]!;
        if (op.foundOn !== undefined) findCard(b, op.foundOn);
        const card: BoardCard = { id: newId('c'), title: op.title, column: column.id, props: {}, body: op.body ?? '', comments: [], agents: [], createdAt: ts, updatedAt: ts, createdBy: ctx.author, ...(op.foundOn !== undefined ? { foundOn: op.foundOn } : {}) };
        if (op.props) setProps(b, card, op.props, newId);
        if (op.designs !== undefined) setDesigns(card, op.designs);
        b.cards.push(card);
        place(b, card, op.index);
        moves.push({ cardId: card.id, from: null, to: column.id });
        results.push({ op: op.op, cardId: card.id, columnId: column.id });
        break;
      }
      case 'update_card': {
        const card = findCard(b, op.cardId);
        if (op.title !== undefined) card.title = op.title;
        if (op.body !== undefined) card.body = op.body;
        if (op.props) setProps(b, card, op.props, newId);
        if (op.blockedBy !== undefined) setBlockedBy(b, card, op.blockedBy);
        if (op.designs !== undefined) setDesigns(card, op.designs);
        card.updatedAt = ts;
        results.push({ op: op.op, cardId: card.id });
        break;
      }
      case 'move_card': {
        const card = findCard(b, op.cardId);
        const column = findColumn(b, op.column);
        if (card.column !== column.id) {
          card.updatedAt = ts;
          moves.push({ cardId: card.id, from: card.column, to: column.id });
        }
        card.column = column.id;
        place(b, card, op.index);
        results.push({ op: op.op, cardId: card.id, columnId: column.id });
        break;
      }
      case 'delete_card': {
        const card = findCard(b, op.cardId);
        b.cards = b.cards.filter((c) => c !== card);
        // Nothing waits for a card that is gone.
        for (const c of b.cards) {
          if (c.blockedBy?.includes(card.id)) {
            const left = c.blockedBy.filter((x) => x !== card.id);
            if (left.length) c.blockedBy = left;
            else delete c.blockedBy;
          }
          // Nor was anything found on the way of it any more.
          if (c.foundOn === card.id) delete c.foundOn;
        }
        results.push({ op: op.op, cardId: card.id });
        break;
      }
      case 'add_comment': {
        const card = findCard(b, op.cardId);
        if (card.comments.length >= BOARD_LIMITS.comments) throw new BoardOpError(`A card holds at most ${BOARD_LIMITS.comments} comments.`);
        const comment: BoardComment = { id: newId('m'), author: ctx.author, ...(ctx.authorName ? { authorName: ctx.authorName.slice(0, 200) } : {}), ts, text: op.text };
        card.comments.push(comment);
        card.updatedAt = ts;
        results.push({ op: op.op, cardId: card.id, commentId: comment.id });
        break;
      }
      case 'delete_comment': {
        const card = findCard(b, op.cardId);
        const comment = card.comments.find((m) => m.id === op.commentId);
        if (!comment) throw new BoardOpError(`No comment ${op.commentId} on this card.`);
        // Agents remove only their own comments; the user may remove any.
        if (ctx.author !== 'user' && comment.author !== ctx.author) throw new BoardOpError('You can delete only your own comments.');
        card.comments = card.comments.filter((m) => m !== comment);
        results.push({ op: op.op, cardId: card.id, commentId: comment.id });
        break;
      }
      case 'link_agent': {
        const card = findCard(b, op.cardId);
        card.agents = [...card.agents.filter((a) => a !== op.agentId), op.agentId].slice(-BOARD_LIMITS.agents);
        card.updatedAt = ts;
        results.push({ op: op.op, cardId: card.id });
        break;
      }
      case 'unlink_agent': {
        const card = findCard(b, op.cardId);
        card.agents = card.agents.filter((a) => a !== op.agentId);
        results.push({ op: op.op, cardId: card.id });
        break;
      }
      case 'link_artifact': {
        const card = findCard(b, op.cardId);
        const list = card.designs ?? [];
        if (!list.includes(op.artifactId)) {
          if (list.length >= BOARD_LIMITS.designs) throw new BoardOpError(`A card links at most ${BOARD_LIMITS.designs} designs: unlink one from "${card.title}" first.`);
          card.designs = [...list, op.artifactId];
          card.updatedAt = ts;
        }
        results.push({ op: op.op, cardId: card.id });
        break;
      }
      case 'unlink_artifact': {
        const card = findCard(b, op.cardId);
        if (card.designs?.includes(op.artifactId)) {
          setDesigns(card, card.designs.filter((x) => x !== op.artifactId));
          card.updatedAt = ts;
        }
        results.push({ op: op.op, cardId: card.id });
        break;
      }
      case 'add_column': {
        if (b.columns.length >= BOARD_LIMITS.columns) throw new BoardOpError(`A board holds at most ${BOARD_LIMITS.columns} columns.`);
        uniqueName(b.columns, op.name, 'column');
        const column: BoardColumn = { id: newId('col'), name: op.name, color: op.color ?? nextColor(b.columns.length) };
        b.columns = op.index === undefined ? [...b.columns, column] : moveIn([...b.columns, column], column, op.index);
        results.push({ op: op.op, columnId: column.id });
        break;
      }
      case 'update_column': {
        const column = findColumn(b, op.column);
        if (op.name !== undefined && fold(op.name) !== fold(column.name)) uniqueName(b.columns, op.name, 'column');
        if (op.name !== undefined) column.name = op.name;
        if (op.color !== undefined) column.color = op.color;
        results.push({ op: op.op, columnId: column.id });
        break;
      }
      case 'move_column': {
        const column = findColumn(b, op.column);
        b.columns = moveIn(b.columns, column, op.index);
        results.push({ op: op.op, columnId: column.id });
        break;
      }
      case 'delete_column': {
        const column = findColumn(b, op.column);
        if (b.columns.length === 1) throw new BoardOpError('A board needs at least one column.');
        const cards = b.cards.filter((c) => c.column === column.id);
        if (cards.length) {
          if (!op.moveCardsTo) throw new BoardOpError(`${column.name} has ${cards.length} card${cards.length === 1 ? '' : 's'}: say where they go (moveCardsTo), or move or delete them first.`);
          const to = findColumn(b, op.moveCardsTo);
          if (to.id === column.id) throw new BoardOpError('Move the cards to another column.');
          for (const c of cards) {
            moves.push({ cardId: c.id, from: c.column, to: to.id });
            c.column = to.id;
            place(b, c, undefined);
          }
        }
        b.columns = b.columns.filter((c) => c !== column);
        // A column that is gone has no role.
        if (b.roles) {
          for (const r of BOARD_SINGLE_ROLES) if (b.roles[r] === column.id) delete b.roles[r];
          if (b.roles.done?.includes(column.id)) b.roles.done = b.roles.done.filter((x) => x !== column.id);
        }
        // A source whose column is gone imports into the default column again.
        for (const src of b.sources ?? []) if (src.column === column.id) delete src.column;
        results.push({ op: op.op, columnId: column.id });
        break;
      }
      case 'add_property': {
        if (b.properties.length >= BOARD_LIMITS.properties) throw new BoardOpError(`A board holds at most ${BOARD_LIMITS.properties} properties.`);
        uniqueName(b.properties, op.name, 'property');
        const p: BoardProperty = { id: newId('p'), name: op.name, type: op.type, showOnCard: op.showOnCard ?? true };
        if (op.type === 'select' || op.type === 'multi_select') {
          p.options = [];
          for (const o of op.options ?? []) {
            uniqueName(p.options, o.name, `${p.name} option`);
            p.options.push({ id: newId('o'), name: o.name, color: o.color ?? nextColor(p.options.length) });
          }
        } else if (op.options?.length) throw new BoardOpError(`Only select and multi-select properties have options.`);
        b.properties = op.index === undefined ? [...b.properties, p] : moveIn([...b.properties, p], p, op.index);
        results.push({ op: op.op, propertyId: p.id });
        break;
      }
      case 'update_property': {
        const p = findProperty(b, op.property);
        if (op.name !== undefined && fold(op.name) !== fold(p.name)) uniqueName(b.properties, op.name, 'property');
        if (op.name !== undefined) p.name = op.name;
        if (op.showOnCard !== undefined) p.showOnCard = op.showOnCard;
        if (op.type !== undefined && op.type !== p.type) convertProperty(b, p, op.type, newId);
        results.push({ op: op.op, propertyId: p.id });
        break;
      }
      case 'move_property': {
        const p = findProperty(b, op.property);
        b.properties = moveIn(b.properties, p, op.index);
        results.push({ op: op.op, propertyId: p.id });
        break;
      }
      case 'delete_property': {
        const p = findProperty(b, op.property);
        b.properties = b.properties.filter((x) => x !== p);
        for (const c of b.cards) delete c.props[p.id];
        results.push({ op: op.op, propertyId: p.id });
        break;
      }
      case 'add_option': {
        const p = findProperty(b, op.property);
        if (p.type !== 'select' && p.type !== 'multi_select') throw new BoardOpError(`${p.name} is not a select property.`);
        const options = (p.options ??= []);
        if (options.length >= BOARD_LIMITS.options) throw new BoardOpError(`${p.name} already has ${BOARD_LIMITS.options} options.`);
        uniqueName(options, op.name, `${p.name} option`);
        const o: BoardOption = { id: newId('o'), name: op.name, color: op.color ?? nextColor(options.length) };
        options.push(o);
        results.push({ op: op.op, propertyId: p.id, optionId: o.id });
        break;
      }
      case 'update_option': {
        const p = findProperty(b, op.property);
        const o = findOption(p, op.option);
        if (!o) throw new BoardOpError(`${p.name} has no option "${op.option}".`);
        if (op.name !== undefined && fold(op.name) !== fold(o.name)) uniqueName(p.options ?? [], op.name, `${p.name} option`);
        if (op.name !== undefined) o.name = op.name;
        if (op.color !== undefined) o.color = op.color;
        results.push({ op: op.op, propertyId: p.id, optionId: o.id });
        break;
      }
      case 'delete_option': {
        const p = findProperty(b, op.property);
        const o = findOption(p, op.option);
        if (!o) throw new BoardOpError(`${p.name} has no option "${op.option}".`);
        p.options = (p.options ?? []).filter((x) => x !== o);
        for (const c of b.cards) {
          const v = c.props[p.id];
          if (v === o.id) delete c.props[p.id];
          else if (Array.isArray(v)) {
            const left = v.filter((x) => x !== o.id);
            if (left.length) c.props[p.id] = left;
            else delete c.props[p.id];
          }
        }
        results.push({ op: op.op, propertyId: p.id, optionId: o.id });
        break;
      }
      case 'set_roles': {
        // Roles say which column is the queue a person approves cards into: only the user sets them
        // (main refuses the op from agents too; this covers every other caller).
        if (ctx.author !== 'user') throw new BoardOpError('Only the user sets column roles (in Board settings > Columns).');
        const roles: BoardRoles = { ...(b.roles ?? {}) };
        for (const r of BOARD_SINGLE_ROLES) {
          const ref = op[r];
          if (ref === undefined) continue;
          if (ref === null) delete roles[r];
          else roles[r] = findColumn(b, ref).id;
        }
        if (op.done !== undefined) {
          if (op.done === null) delete roles.done;
          else roles.done = [...new Set(op.done.map((ref) => findColumn(b, ref).id))];
        }
        b.roles = roles;
        // Issues never land in the queue: a source whose column just became the queue uses the default again.
        for (const src of b.sources ?? []) if (src.column !== undefined && src.column === roles.queue) delete src.column;
        results.push({ op: op.op });
        break;
      }
      case 'set_sources': {
        // A source decides which strangers' text becomes cards: only the user sets one (main refuses
        // the op from agents too; this covers every other caller).
        if (ctx.author !== 'user') throw new BoardOpError('Only the user sets the sources of a board (in Board settings > Sources).');
        const queue = resolveRoles(b).queue;
        const seen = new Set<string>();
        const list: BoardSource[] = op.sources.map((src) => {
          if (seen.has(fold(src.label))) throw new BoardOpError(`There is already a source for the label "${src.label}".`);
          seen.add(fold(src.label));
          const column = src.column ? findColumn(b, src.column) : undefined;
          if (column && column.id === queue) throw new BoardOpError(`Issues never land in the queue column (${column.name}): pick another column.`);
          return { kind: src.kind, label: src.label, ...(column ? { column: column.id } : {}) };
        });
        if (list.length) b.sources = list;
        else delete b.sources;
        results.push({ op: op.op });
        break;
      }
    }
  }
  checkBoard(b);
  return { board: b, results, moves };
}

/** Set a card's whole `blockedBy` list (ids checked here; loops are refused by `checkBoard`). */
function setBlockedBy(b: KanbanBoard, card: BoardCard, ids: readonly string[]): void {
  const list = [...new Set(ids)];
  for (const id of list) {
    if (id === card.id) throw new BoardOpError(`A card cannot be blocked by itself ("${card.title}", ${card.id}).`);
    if (!b.cards.some((c) => c.id === id)) throw new BoardOpError(`No card with id ${id} to block "${card.title}". Read the board again for the card ids.`);
  }
  if (list.length) card.blockedBy = list;
  else delete card.blockedBy;
}

/** Set a card's whole `designs` list (repeats dropped; which ids may be linked is main's check). */
function setDesigns(card: BoardCard, ids: readonly string[]): void {
  const list = [...new Set(ids)];
  if (list.length > BOARD_LIMITS.designs) throw new BoardOpError(`A card links at most ${BOARD_LIMITS.designs} designs.`);
  if (list.length) card.designs = list;
  else delete card.designs;
}

/** The designs a card links (artifact ids, in link order). */
export function cardDesigns(card: Pick<BoardCard, 'designs'>): string[] {
  return card.designs ?? [];
}

/** What `buildableDesigns` needs to know of an artifact (an `ArtifactMeta`). */
export interface LinkedDesignMeta {
  id: string;
  title: string;
  kind: string;
  projectId?: string | undefined;
  location?: string | undefined;
}

/**
 * The card's linked designs a builder gets (kanban-boards.md › Designs), with their titles: each one
 * still there (`metaOf` undefined: deleted), still a design or whiteboard, of no project or the board's
 * own, and not a repo design of an untrusted project (SEC-26; a board file pulled from git can name
 * anything). Start an agent and Autopilot add each as a context chip and a line of the brief.
 */
export function buildableDesigns(
  card: Pick<BoardCard, 'designs'>,
  boardProjectId: string | undefined,
  metaOf: (id: string) => LinkedDesignMeta | undefined,
  trusted: (projectId: string) => boolean,
): Array<{ id: string; title: string }> {
  const out: Array<{ id: string; title: string }> = [];
  for (const id of cardDesigns(card)) {
    const m = metaOf(id);
    if (!m || (m.kind !== 'design' && m.kind !== 'whiteboard')) continue;
    if (m.projectId && m.projectId !== boardProjectId) continue;
    if (m.location === 'repo' && m.projectId && !trusted(m.projectId)) continue;
    out.push({ id: m.id, title: m.title });
  }
  return out;
}

/**
 * The designs each card of `after` links that it did not link in `before` (card id → artifact ids):
 * what main checks on every batch (a design or whiteboard the board's project may see). Links that
 * were already there (one whose design was deleted since) are not checked again.
 */
export function newDesignLinks(before: KanbanBoard, after: KanbanBoard): Map<string, string[]> {
  const had = new Map(before.cards.map((c) => [c.id, new Set(cardDesigns(c))] as const));
  const out = new Map<string, string[]>();
  for (const c of after.cards) {
    const old = had.get(c.id);
    const added = cardDesigns(c).filter((id) => !old?.has(id));
    if (added.length) out.set(c.id, added);
  }
  return out;
}

/* ---------------------------------------------------------------- parse, check, serialise */

/**
 * Integrity beyond the schema: unique ids, every card in a known column, every value set on a known
 * property and fitting its type (select values are option ids of that property). Throws
 * `BoardOpError` with the first problem.
 */
export function checkBoard(b: KanbanBoard): void {
  const ids = new Set<string>();
  const unique = (id: string, what: string) => {
    if (ids.has(id)) throw new BoardOpError(`The id ${id} is used twice (${what}).`);
    ids.add(id);
  };
  const names = (list: Array<{ name: string }>, what: string) => {
    const seen = new Set<string>();
    for (const x of list) {
      if (seen.has(fold(x.name))) throw new BoardOpError(`Two ${what} are named "${x.name}".`);
      seen.add(fold(x.name));
    }
  };
  names(b.columns, 'columns');
  names(b.properties, 'properties');
  for (const c of b.columns) unique(c.id, 'column');
  const props = new Map<string, BoardProperty>();
  for (const p of b.properties) {
    unique(p.id, 'property');
    props.set(p.id, p);
    if (p.type !== 'select' && p.type !== 'multi_select' && p.options?.length) throw new BoardOpError(`${p.name} has options but is not a select property.`);
    for (const o of p.options ?? []) unique(o.id, 'option');
    names(p.options ?? [], `options of ${p.name}`);
  }
  const columns = new Set(b.columns.map((c) => c.id));
  if (b.roles) {
    const label: Record<BoardRole, string> = { queue: 'queue', inProgress: 'in progress', inReview: 'in review', done: 'done' };
    const owner = new Map<string, BoardRole>();
    const claim = (id: string, role: BoardRole) => {
      if (!columns.has(id)) throw new BoardOpError(`The ${label[role]} role names an unknown column ${id}.`);
      const had = owner.get(id);
      if (had && had !== role) throw new BoardOpError(`A column has one role: ${b.columns.find((c) => c.id === id)?.name ?? id} is already the ${label[had]} column.`);
      owner.set(id, role);
    };
    for (const r of BOARD_SINGLE_ROLES) {
      const id = b.roles[r];
      if (id !== undefined) claim(id, r);
    }
    for (const id of b.roles.done ?? []) claim(id, 'done');
  }
  for (const src of b.sources ?? []) {
    if (src.column !== undefined && !columns.has(src.column)) throw new BoardOpError(`The source for "${src.label}" names an unknown column ${src.column}.`);
  }
  const cardIds = new Set(b.cards.map((c) => c.id));
  for (const card of b.cards) {
    unique(card.id, 'card');
    const blockers = card.blockedBy ?? [];
    for (const id of blockers) {
      if (id === card.id) throw new BoardOpError(`Card ${card.id} cannot be blocked by itself.`);
      if (!cardIds.has(id)) throw new BoardOpError(`Card ${card.id} is blocked by an unknown card ${id}.`);
    }
    if (new Set(blockers).size !== blockers.length) throw new BoardOpError(`Card ${card.id} names the same blocker twice.`);
    if (card.designs && new Set(card.designs).size !== card.designs.length) throw new BoardOpError(`Card ${card.id} links the same design twice.`);
    if (card.foundOn !== undefined && (card.foundOn === card.id || !cardIds.has(card.foundOn))) throw new BoardOpError(`Card ${card.id} was found on the way of an unknown card ${card.foundOn}.`);
    if (!columns.has(card.column)) throw new BoardOpError(`Card ${card.id} is in an unknown column ${card.column}.`);
    for (const m of card.comments) unique(m.id, 'comment');
    for (const [pid, v] of Object.entries(card.props)) {
      const p = props.get(pid);
      if (!p) throw new BoardOpError(`Card ${card.id} has a value for an unknown property ${pid}.`);
      const options = new Set((p.options ?? []).map((o) => o.id));
      const ok =
        p.type === 'select'
          ? typeof v === 'string' && options.has(v)
          : p.type === 'multi_select'
            ? Array.isArray(v) && v.every((x) => options.has(x))
            : p.type === 'number'
              ? typeof v === 'number'
              : p.type === 'checkbox'
                ? typeof v === 'boolean'
                : p.type === 'date'
                  ? typeof v === 'string' && DateValue.safeParse(v).success
                  : typeof v === 'string';
      if (!ok) throw new BoardOpError(`Card ${card.id} has a value for ${p.name} that is not a valid ${p.type.replace('_', '-')} value.`);
    }
  }
  const cycle = blockerCycle(b);
  if (cycle) {
    const title = (id: string) => `"${b.cards.find((c) => c.id === id)?.title ?? id}" (${id})`;
    throw new BoardOpError(`Blocked by would make a loop: ${cycle.map(title).join(' waits for ')}. Remove one of these blockers.`);
  }
}

/** A loop in `blockedBy` (the card ids around it, the first one repeated at the end), or null. */
function blockerCycle(b: KanbanBoard): string[] | null {
  const edges = new Map(b.cards.map((c) => [c.id, c.blockedBy ?? []] as const));
  const state = new Map<string, 1 | 2>(); // 1: on the current path, 2: finished
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    path.push(id);
    for (const next of edges.get(id) ?? []) {
      const s = state.get(next);
      if (s === 1) return [...path.slice(path.indexOf(next)), next];
      if (s === undefined) {
        const found = visit(next);
        if (found) return found;
      }
    }
    path.pop();
    state.set(id, 2);
    return null;
  };
  for (const id of edges.keys()) {
    if (state.has(id)) continue;
    const found = visit(id);
    if (found) return found;
  }
  return null;
}

/* ---------------------------------------------------------------- roles and blockers */

/** The column names `goalForCard` used before boards had roles (still the fallback). */
export const IN_PROGRESS_NAME = /progress|doing|working|started/i;
export const IN_REVIEW_NAME = /review|qa|testing/i;
const DONE_NAME = /shipped|done|complete|closed|won.?t do|cancel/i;

/** A board's roles as column ids, after the fallbacks. */
export interface ResolvedBoardRoles {
  /** Only from `roles`: a board without one has no queue. */
  queue?: string;
  inProgress?: string;
  inReview?: string;
  done: string[];
}

/**
 * The roles in effect. The queue comes only from `roles`. In progress and in review fall back to the
 * first column whose name looks like one (`IN_PROGRESS_NAME`, `IN_REVIEW_NAME`). Without `roles.done`
 * (older boards, or roles set without Done), columns named like Shipped, Done or Won't do are done,
 * so blockers still clear; `done: []` means no column is done.
 */
export function resolveRoles(b: KanbanBoard): ResolvedBoardRoles {
  const r = b.roles;
  const known = (id: string | undefined) => (id && b.columns.some((c) => c.id === id) ? id : undefined);
  const byName = (re: RegExp) => b.columns.find((c) => re.test(c.name))?.id;
  const queue = known(r?.queue);
  const inProgress = known(r?.inProgress) ?? byName(IN_PROGRESS_NAME);
  const inReview = known(r?.inReview) ?? byName(IN_REVIEW_NAME);
  const done = r?.done !== undefined ? r.done.filter((id) => known(id)) : b.columns.filter((c) => DONE_NAME.test(c.name)).map((c) => c.id);
  return { ...(queue ? { queue } : {}), ...(inProgress ? { inProgress } : {}), ...(inReview ? { inReview } : {}), done };
}

/** Where a card sits: its column's name, and `done` when that column is one of the done columns. */
export function cardColumnState(b: KanbanBoard, card: Pick<BoardCard, 'column'>): { column: string; done: boolean } {
  return { column: b.columns.find((c) => c.id === card.column)?.name ?? '', done: resolveRoles(b).done.includes(card.column) };
}

/** The cards `card` waits for that are on the board (in `blockedBy` order). */
export function blockersOf(b: KanbanBoard, card: BoardCard): BoardCard[] {
  return (card.blockedBy ?? []).map((id) => b.cards.find((c) => c.id === id)).filter((c): c is BoardCard => !!c);
}

/** The cards that wait for `card`. */
export function cardsBlockedBy(b: KanbanBoard, card: BoardCard): BoardCard[] {
  return b.cards.filter((c) => c.blockedBy?.includes(card.id));
}

/** True while one of the card's blockers is outside the done columns. */
export function isBlocked(b: KanbanBoard, card: BoardCard): boolean {
  const done = new Set(resolveRoles(b).done);
  return blockersOf(b, card).some((c) => !done.has(c.column));
}

/**
 * What a person's approval of a card covers (ADR 0037): its title, body and blockers. Main keeps a
 * hash of this beside the approval; when an agent or a pull changes any of it, the approval no longer
 * holds ("Changed since you approved it").
 */
export function cardApprovalContent(card: Pick<BoardCard, 'title' | 'body' | 'blockedBy' | 'designs'>): string {
  // The linked designs reach the agent as context, so they are part of what a person approves. Left
  // out when there are none, so cards without designs (every card approved before) hash as they did.
  const designs = card.designs?.length ? [[...card.designs]] : [];
  return JSON.stringify([card.title, card.body ?? '', [...(card.blockedBy ?? [])], ...designs]);
}

/** sha256 (hex) of `cardApprovalContent`: what an approval stores, and what the screen sends as "seen". */
export function cardContentHash(card: Pick<BoardCard, 'title' | 'body' | 'blockedBy' | 'designs'>): string {
  return sha256Hex(cardApprovalContent(card));
}

/** Parse and check a board file. Throws `BoardOpError` with a readable reason. */
export function parseBoard(text: string): KanbanBoard {
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    throw new BoardOpError(`A board must be JSON: ${(e as Error).message}`);
  }
  const r = KanbanBoard.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new BoardOpError(`Not an oIDE board (${first ? `${first.path.join('.') || 'file'}: ${first.message}` : 'invalid'}).`);
  }
  repairBoard(r.data);
  checkBoard(r.data);
  return r.data;
}

/**
 * A board file can arrive with blockers or roles that no operation would allow: a git merge of two
 * branches (one deleted card B, the other made A wait for B; or A waits for B on one side and B for A
 * on the other), or a hand edit. Rather than a board that no longer opens, a file is mended when it
 * is read: blockers that are not cards on the board, the card itself or repeats are dropped, loops
 * are broken (the edge that closes each one goes), roles that name unknown columns are dropped, and
 * a column with two roles keeps the first (queue, in progress, in review, done). Operations stay strict.
 */
function repairBoard(b: KanbanBoard): void {
  const columns = new Set(b.columns.map((c) => c.id));
  if (b.roles) {
    const taken = new Set<string>();
    const keep = (id: string | undefined) => (id !== undefined && columns.has(id) && !taken.has(id) ? (taken.add(id), true) : false);
    for (const r of BOARD_SINGLE_ROLES) if (b.roles[r] !== undefined && !keep(b.roles[r])) delete b.roles[r];
    if (b.roles.done) b.roles.done = b.roles.done.filter((id) => keep(id));
  }
  for (const src of b.sources ?? []) if (src.column !== undefined && !columns.has(src.column)) delete src.column;
  // A design linked twice (a merge of two branches that each linked it): keep one.
  for (const c of b.cards) {
    if (!c.designs) continue;
    const list = [...new Set(c.designs)];
    if (list.length) c.designs = list;
    else delete c.designs;
  }
  const ids = new Set(b.cards.map((c) => c.id));
  // Repeated card ids are refused by checkBoard; mending blockers then would edit the wrong card.
  if (ids.size !== b.cards.length) return;
  for (const c of b.cards) {
    if (!c.blockedBy) continue;
    const list = [...new Set(c.blockedBy)].filter((id) => id !== c.id && ids.has(id));
    if (list.length) c.blockedBy = list;
    else delete c.blockedBy;
  }
  // Loops: one depth-first pass that drops each edge closing a loop as it finds it (linear in cards
  // and blockers, never a search per edge: a crafted file must not stall every read).
  const byId = new Map(b.cards.map((c) => [c.id, c] as const));
  const state = new Map<string, 1 | 2>(); // 1: on the current path, 2: finished
  const visit = (card: BoardCard): void => {
    state.set(card.id, 1);
    for (const next of [...(card.blockedBy ?? [])]) {
      const s = state.get(next);
      if (s === 1) {
        const list = (card.blockedBy ?? []).filter((id) => id !== next);
        if (list.length) card.blockedBy = list;
        else delete card.blockedBy;
      } else if (s === undefined) visit(byId.get(next)!);
    }
    state.set(card.id, 2);
  };
  for (const c of b.cards) if (!state.has(c.id)) visit(c);
}

/** True when the text parses as an oIDE board. */
export function isBoardContent(text: string): boolean {
  try {
    parseBoard(text);
    return true;
  } catch {
    return false;
  }
}

/** Pretty-printed (one value per line), so a board shared in a repo diffs well. */
export function serializeBoard(b: KanbanBoard): string {
  return `${JSON.stringify(b, null, 2)}\n`;
}

/** The board a new, blank board starts with: a product backlog. */
export function defaultBoard(newId: (prefix: string) => string = boardId): KanbanBoard {
  const col = (name: string, color: BoardColor): BoardColumn => ({ id: newId('col'), name, color });
  const opt = (name: string, color: BoardColor): BoardOption => ({ id: newId('o'), name, color });
  const columns = [col('Proposed', 'gray'), col('Approved', 'blue'), col('In progress', 'yellow'), col('In review', 'orange'), col('Shipped', 'green'), col("Won't do", 'red')];
  const [, approved, inProgress, inReview, shipped, wontDo] = columns as [BoardColumn, BoardColumn, BoardColumn, BoardColumn, BoardColumn, BoardColumn];
  return {
    type: BOARD_FORMAT,
    version: 1,
    columns,
    properties: [
      { id: newId('p'), name: 'Priority', type: 'select', showOnCard: true, options: [opt('P0', 'red'), opt('P1', 'orange'), opt('P2', 'yellow'), opt('P3', 'gray')] },
      { id: newId('p'), name: 'Effort', type: 'select', showOnCard: true, options: [opt('S', 'green'), opt('M', 'yellow'), opt('L', 'orange')] },
      { id: newId('p'), name: 'Type', type: 'select', showOnCard: true, options: [opt('Build', 'blue'), opt('Fix', 'red'), opt('Improve', 'green'), opt('Tech debt', 'orange')] },
    ],
    cards: [],
    roles: { queue: approved.id, inProgress: inProgress.id, inReview: inReview.id, done: [shipped.id, wontDo.id] },
  };
}

/* ---------------------------------------------------------------- for agents and notes */

/** A value as names (select options by name), for agents and summaries. */
export function displayValue(p: BoardProperty, v: BoardValue | undefined): string | number | boolean | string[] | undefined {
  if (v === undefined) return undefined;
  if (p.type === 'select') return findOption(p, String(v))?.name ?? String(v);
  if (p.type === 'multi_select') return (Array.isArray(v) ? v : [String(v)]).map((id) => findOption(p, id)?.name ?? id);
  return v;
}

function namedProps(b: KanbanBoard, card: BoardCard): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of b.properties) {
    const v = displayValue(p, card.props[p.id]);
    if (v !== undefined) out[p.name] = v;
  }
  return out;
}

/**
 * The board as an agent reads it (`board_read`): names instead of ids where a name is what the
 * operations accept. With `cardId`, that card in full (body and comments); else every card in short.
 * `countDone` (the orchestrator's whole-board read): the cards of done columns are only counted, on their column.
 */
export function boardForAgent(b: KanbanBoard, opts: { cardId?: string; column?: string; countDone?: boolean } = {}): unknown {
  const columnName = (id: string) => b.columns.find((c) => c.id === id)?.name ?? id;
  const done = new Set(resolveRoles(b).done);
  // Blockers by id and title, and whether one is still open. Approvals are never shown to agents.
  const blockers = (card: BoardCard) => {
    const list = blockersOf(b, card);
    return list.length ? { blockedBy: list.map((c) => ({ id: c.id, title: c.title })), blocked: list.some((c) => !done.has(c.column)) } : {};
  };
  if (opts.cardId) {
    const card = findCard(b, opts.cardId);
    const blocks = cardsBlockedBy(b, card);
    const images = cardImageRefs(card.body);
    return {
      id: card.id,
      title: card.title,
      column: columnName(card.column),
      props: namedProps(b, card),
      ...blockers(card),
      ...(blocks.length ? { blocks: blocks.map((c) => ({ id: c.id, title: c.title })) } : {}),
      ...foundOnView(b, card),
      // Linked designs (kanban-boards.md › Designs): read each with artifacts_read.
      ...(card.designs?.length ? { designs: card.designs } : {}),
      body: card.body,
      // Screenshots in the description (kanban-boards.md › Images): board_read sends them after this text.
      ...(images.length ? { images } : {}),
      comments: card.comments.map((m) => ({ id: m.id, author: commentAuthor(m), ts: new Date(m.ts).toISOString(), text: m.text })),
      agents: card.agents,
      createdAt: new Date(card.createdAt).toISOString(),
      updatedAt: new Date(card.updatedAt).toISOString(),
    };
  }
  const only = opts.column ? findColumn(b, opts.column).id : undefined;
  const countDone = !!opts.countDone && !only && b.cards.some((c) => done.has(c.column));
  const r = resolveRoles(b);
  const roles = {
    ...(r.queue ? { queue: columnName(r.queue) } : {}),
    ...(r.inProgress ? { inProgress: columnName(r.inProgress) } : {}),
    ...(r.inReview ? { inReview: columnName(r.inReview) } : {}),
    done: r.done.map(columnName),
  };
  return {
    columns: b.columns.map((c) => ({ id: c.id, name: c.name, color: c.color, cards: b.cards.filter((x) => x.column === c.id).length })),
    roles,
    properties: b.properties.map((p) => ({ id: p.id, name: p.name, type: p.type, ...(p.options ? { options: p.options.map((o) => o.name) } : {}), showOnCard: p.showOnCard })),
    cards: b.cards
      .filter((c) => (only ? c.column === only : !countDone || !done.has(c.column)))
      .map((c) => ({
        id: c.id,
        title: c.title,
        column: columnName(c.column),
        props: namedProps(b, c),
        ...blockers(c),
        ...(c.body ? { bodyChars: c.body.length } : {}),
        ...(c.comments.length ? { comments: c.comments.length } : {}),
        ...(c.agents.length ? { agents: c.agents } : {}),
        ...(c.designs?.length ? { designs: c.designs.length } : {}),
      })),
    ...(countDone ? { short: `Cards in ${r.done.map(columnName).join(', ')} are only counted (columns[].cards): pass column to list one of them.` } : {}),
  };
}

/** `foundOn` as `board_read` shows it: the source card by id and title, and the cards found on the way of this one. */
function foundOnView(b: KanbanBoard, card: BoardCard) {
  const from = card.foundOn ? b.cards.find((c) => c.id === card.foundOn) : undefined;
  const found = b.cards.filter((c) => c.foundOn === card.id);
  return { ...(from ? { foundOn: { id: from.id, title: from.title } } : {}), ...(found.length ? { foundOnTheWay: found.map((c) => ({ id: c.id, title: c.title })) } : {}) };
}

/** A comment's author as `board_read` shows it: `oIDE` for main's own comments, else the name and the author id. */
function commentAuthor(m: BoardComment): string {
  if (m.author === BOARD_OIDE_AUTHOR) return BOARD_OIDE_AUTHOR_NAME;
  return m.authorName ? `${m.authorName} (${m.author})` : m.author;
}

/** What a batch of operations is about, for telemetry (`board_changed.area`): never names or text. */
export function boardOpsArea(ops: readonly BoardOp[]): 'cards' | 'comments' | 'columns' | 'properties' | 'agent_link' | 'design_link' | 'roles' | 'blockers' | 'sources' | 'mixed' {
  const areaOf = (o: BoardOp) => {
    const op = o.op;
    if (op === 'add_comment' || op === 'delete_comment') return 'comments';
    if (op === 'link_agent' || op === 'unlink_agent') return 'agent_link';
    if (op === 'link_artifact' || op === 'unlink_artifact') return 'design_link';
    if (op === 'set_roles') return 'roles';
    if (op === 'set_sources') return 'sources';
    // An edit that sets only the blockers (the Blocked by field, or a planning agent laying out a chain).
    if (op === 'update_card' && o.blockedBy !== undefined && o.title === undefined && o.body === undefined && !o.props) return 'blockers';
    if (op.endsWith('_card')) return 'cards';
    if (op.endsWith('_column')) return 'columns';
    return 'properties';
  };
  const areas = new Set(ops.map(areaOf));
  return areas.size === 1 ? [...areas][0]! : 'mixed';
}

/**
 * Whether a batch links or unlinks designs (telemetry `board_design_linked`): `link` when it links one
 * (link_artifact, or add_card / update_card with designs), `unlink` for unlink_artifact. Never the ids.
 */
export function boardDesignLinkActions(ops: readonly BoardOp[]): Array<'link' | 'unlink'> {
  const out = new Set<'link' | 'unlink'>();
  for (const o of ops) {
    if (o.op === 'link_artifact' || ((o.op === 'add_card' || o.op === 'update_card') && o.designs?.length)) out.add('link');
    if (o.op === 'unlink_artifact') out.add('unlink');
  }
  return [...out];
}

/** One line for the version history: what a batch of operations did (at most 300 characters). */
export function describeBoardOps(before: KanbanBoard, after: KanbanBoard, ops: readonly BoardOp[], results: readonly BoardOpResult[]): string {
  const title = (id: string | undefined) => {
    const c = after.cards.find((x) => x.id === id) ?? before.cards.find((x) => x.id === id);
    const t = c?.title ?? 'a card';
    return `"${t.length > 60 ? `${t.slice(0, 57)}…` : t}"`;
  };
  const column = (id: string | undefined) => after.columns.find((x) => x.id === id)?.name ?? before.columns.find((x) => x.id === id)?.name ?? 'a column';
  const parts = ops.map((op, i) => {
    const r = results[i];
    switch (op.op) {
      case 'add_card':
        return `Added ${title(r?.cardId)} to ${column(r?.columnId)}`;
      case 'update_card':
        return op.blockedBy !== undefined && op.title === undefined && op.body === undefined && !op.props ? `Changed what ${title(op.cardId)} waits for` : `Edited ${title(op.cardId)}`;
      case 'move_card':
        return `Moved ${title(op.cardId)} to ${column(r?.columnId)}`;
      case 'delete_card':
        return `Deleted ${title(op.cardId)}`;
      case 'add_comment':
        return `Commented on ${title(op.cardId)}`;
      case 'delete_comment':
        return `Deleted a comment on ${title(op.cardId)}`;
      case 'link_agent':
        return `Started an agent on ${title(op.cardId)}`;
      case 'unlink_agent':
        return `Unlinked an agent from ${title(op.cardId)}`;
      case 'link_artifact':
        return `Linked a design to ${title(op.cardId)}`;
      case 'unlink_artifact':
        return `Unlinked a design from ${title(op.cardId)}`;
      case 'add_column':
        return `Added column ${column(r?.columnId)}`;
      case 'update_column':
        return `Edited column ${column(r?.columnId)}`;
      case 'move_column':
        return `Moved column ${column(r?.columnId)}`;
      case 'delete_column':
        return `Deleted column ${column(r?.columnId)}`;
      case 'set_roles':
        return 'Changed the column roles';
      case 'set_sources':
        return 'Changed the sources';
      default:
        return 'Edited the properties';
    }
  });
  const uniq = [...new Set(parts)];
  const text = uniq.length > 3 ? `${uniq.slice(0, 3).join('; ')} and ${uniq.length - 3} more` : uniq.join('; ');
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

/**
 * Acceptance criteria convention: a heading `Acceptance criteria` (any level, any case) in a card
 * body or a goal, followed by a list. The reviewer answers each item; the builder is told they are
 * how its work will be judged. Text inside code fences is never read.
 */
export const ACCEPTANCE_CRITERIA_LIMITS = { items: 30, item: 500 } as const;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const CRITERIA_HEADING = /^acceptance criteria:?$/i;
/** A top-level list item (at most one space of indent: deeper lines belong to the item above). */
const LIST_ITEM = /^( ?)(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)(.*)$/;
const CHECKBOX = /^\[[ xX]\](?:[ \t]+|$)/;

/** The lines of `markdown`, with every line inside a code fence (and the fence itself) replaced by null. */
function unfencedLines(markdown: string): (string | null)[] {
  let fence: string | null = null;
  return markdown.split(/\r?\n/).map((line) => {
    const m = FENCE.exec(line);
    if (fence) {
      if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && line.trim() === m[1]) fence = null;
      return null;
    }
    if (m) {
      fence = m[1]!;
      return null;
    }
    return line;
  });
}

function headingText(line: string): string | null {
  const m = ATX_HEADING.exec(line);
  return m ? (m[2] ?? '').trim() : null;
}

/** Whether `markdown` has an `Acceptance criteria` heading outside code fences (with or without items). */
export function hasAcceptanceCriteriaHeading(markdown: string): boolean {
  return unfencedLines(markdown).some((l) => l !== null && CRITERIA_HEADING.test(headingText(l) ?? ''));
}

/**
 * The items of the list under the first `Acceptance criteria` heading: the checkbox (`[ ]`, `[x]`)
 * stripped, indented continuation lines joined, empty items skipped. The list ends at the next
 * heading, a thematic break or a paragraph after it. At most 30 items of at most 500 characters each.
 */
export function acceptanceCriteria(markdown: string): string[] {
  const lines = unfencedLines(markdown);
  const start = lines.findIndex((l) => l !== null && CRITERIA_HEADING.test(headingText(l) ?? ''));
  if (start < 0) return [];
  const items: string[] = [];
  let current: string | null = null;
  const flush = () => {
    if (current !== null) {
      const text = current.replace(/\s+/g, ' ').trim();
      if (text) items.push(text.length > ACCEPTANCE_CRITERIA_LIMITS.item ? `${text.slice(0, ACCEPTANCE_CRITERIA_LIMITS.item - 1)}…` : text);
    }
    current = null;
  };
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === null || line === undefined) continue; // fenced code is not a criterion
    if (headingText(line) !== null) break;
    const item = LIST_ITEM.exec(line);
    if (item) {
      flush();
      current = (item[2] ?? '').replace(CHECKBOX, '');
    } else if (current !== null && /^\s{2,}\S/.test(line)) {
      // A continuation line or a nested list item: part of the criterion above.
      current += ` ${line.trim().replace(/^(?:[-*+]|\d{1,9}[.)])[ \t]+/, '').replace(CHECKBOX, '')}`;
    } else if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) {
      break; // a thematic break (`---`) ends the section
    } else if (line.trim()) {
      // A paragraph before the list is an introduction; one after it ends the list (in a goal, the
      // card's "Latest comments" come next and are not criteria).
      if (current !== null || items.length) break;
    }
  }
  flush();
  return items.slice(0, ACCEPTANCE_CRITERIA_LIMITS.items);
}

/**
 * The board card an agent works on, as Review shows it (`review.card`): its title and acceptance criteria as
 * they read now, or, once the card or its board is deleted, only the last title oIDE knew.
 */
export const ReviewCard = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('available'),
    boardId: z.string().min(1).max(128),
    cardId: z.string().min(1).max(64),
    title: z.string().max(BOARD_LIMITS.title),
    criteria: z.array(z.string().max(ACCEPTANCE_CRITERIA_LIMITS.item)).max(ACCEPTANCE_CRITERIA_LIMITS.items),
  }),
  z.object({ status: z.literal('deleted'), boardId: z.string().min(1).max(128), title: z.string().max(BOARD_LIMITS.title).optional() }),
]);
export type ReviewCard = z.infer<typeof ReviewCard>;

/* ---------------------------------------------------------------- the goal of a card's agent */

/** Biggest goal a card hands to an agent (the protocol allows 100 000 characters). */
const MAX_CARD_GOAL = 60_000;

/** The line a goal gets after the ticket when the card has acceptance criteria. */
export const CRITERIA_LINE = 'The acceptance criteria above are how this work will be judged.';

/**
 * The brief's rule for problems found on the way (kanban-boards.md › Found on the way): they go into
 * `propose_card`, not into this branch, unless the card cannot pass without the fix.
 */
export const FOUND_ON_THE_WAY_LINE =
  "If you find a problem this card did not cause (a flaky test, a bug elsewhere, a slow suite), do not fix it in this branch: file it with oIDE's propose_card tool (title, why, evidence) and carry on. Fix it here only when this card cannot pass without it, and then propose the card as well.";

/** The brief's line for an agent that has SpannerCG's code index of the project (extensions.md › SpannerCG). */
export const CODE_INDEX_LINE = 'Before you search or read code for this card, call `spannercg_explore` with the names and files the card mentions.';

/**
 * The card a goal written by `goalForCard` names (its `board_read {"id","cardId"}` line), or undefined.
 * Main uses it only to word an agent's prompt before the agent is linked to its card (the link is made
 * a moment after a person starts it from the card); never to grant access to anything.
 */
export function cardRefOfGoal(goal: string): { boardId: string; cardId: string } | undefined {
  const m = /Read the card in full with oIDE's board_read tool \{"id":"([A-Za-z0-9._-]{1,128})","cardId":"([A-Za-z0-9_-]{1,64})"\}/.exec(goal);
  return m ? { boardId: m[1]!, cardId: m[2]! } : undefined;
}

/** The brief's line for one linked design (`goalForCard`). */
export function designLine(d: { id: string; title: string }, approvedOnly = false): string {
  const title = d.title.replace(/\s+/g, ' ').trim().slice(0, 200);
  const what = approvedOnly || !title ? `the design artifact ${d.id}` : `the design "${title}" (artifact ${d.id})`;
  return `This card links ${what}: read it with artifacts_read and build to match it.`;
}

/**
 * Whether the board has column roles for agents' work (Board settings > Columns: In progress, In
 * review or Done). Then main moves a card after its agent and comments on it (kanban-boards.md › Cards
 * follow their agents), so `goalForCard` no longer asks the agent to.
 */
export function boardHasWorkRoles(board: KanbanBoard): boolean {
  const r = board.roles;
  return !!r && (r.inProgress !== undefined || r.inReview !== undefined || (r.done?.length ?? 0) > 0);
}

/**
 * The goal of an agent started from a card (the card's Start an agent, and Autopilot): the ticket
 * (title, properties, body, the latest comments), a line saying the acceptance criteria are how the
 * work will be judged (when the card has some) and how to read the card with the board tools. On a
 * board without work roles (`boardHasWorkRoles`) it also asks the agent to move the card and comment
 * on it; with roles, main does both. Main and the renderer both build it here, so they produce the
 * same text.
 *
 * `approvedOnly` (Autopilot, ADR 0039): only what a person's approval covers (ADR 0037: the title and
 * the body). No property values, no comments, and the board and its columns by id, not by name: an
 * agent can change those without voiding the approval, and nothing it wrote may become part of a
 * goal that starts without a person.
 *
 * `designs`: the card's linked designs the caller could resolve (kanban-boards.md › Designs: a design
 * or whiteboard the board's project may see, not deleted), with their titles. Each gets a line telling
 * the agent to read it and build to match it; with `approvedOnly` the design is named by id only (its
 * title is not part of what the person approved). The caller also adds each as a context chip.
 *
 * `codeIndex`: the agent has `spannercg_explore` and the project can be queried, so ask for it first (Autopilot).
 */
export function goalForCard(
  board: KanbanBoard,
  card: BoardCard,
  ids: { boardId: string; boardTitle: string },
  opts: { approvedOnly?: boolean; designs?: ReadonlyArray<{ id: string; title: string }>; codeIndex?: boolean } = {},
): string {
  const approvedOnly = opts.approvedOnly === true;
  const images = cardImageRefs(card.body).length;
  const props = approvedOnly
    ? []
    : board.properties
        .map((p) => {
          const v = displayValue(p, card.props[p.id]);
          return v === undefined ? null : `${p.name}: ${Array.isArray(v) ? v.join(', ') : String(v)}`;
        })
        .filter((x): x is string => x !== null);
  // The board's roles first (Board settings > Columns), then a column named like one.
  const roles = resolveRoles(board);
  const doing = board.columns.find((c) => c.id === roles.inProgress);
  const review = board.columns.find((c) => c.id === roles.inReview);
  const columnRef = (c: BoardColumn) => (approvedOnly ? `the column with id ${c.id}` : `"${c.name}"`);
  const comments = approvedOnly ? [] : card.comments.slice(-5).map((m) => `- ${m.authorName ?? (m.author === 'user' ? 'User' : m.author)}: ${m.text}`);
  const ticket = [`# ${card.title}`, props.length ? props.join(' · ') : '', card.body.trim(), comments.length ? `Latest comments:\n${comments.join('\n')}` : '']
    .filter(Boolean)
    .join('\n\n');
  // oIDE's tools by their own names (board_read, board_update): the goal is written before the agent CLI is picked,
  // and each CLI prefixes them its own way (Claude Code `mcp__oide__board_read`, Antigravity `mcp_oide_board_read`).
  const where = approvedOnly ? `an oIDE kanban board (board id ${ids.boardId}, card id ${card.id}); a person approved this card for work` : `the oIDE kanban board "${ids.boardTitle}" (board id ${ids.boardId}, card id ${card.id})`;
  const steps = [
    `This task is a ticket on ${where}. Read the card in full with oIDE's board_read tool {"id":"${ids.boardId}","cardId":"${card.id}"}.`,
    ...(opts.codeIndex ? [CODE_INDEX_LINE] : []),
    // Screenshots pasted into the description (kanban-boards.md › Images) reach the agent only through board_read.
    ...(images ? [`The description shows ${images === 1 ? 'an image' : `${images} images`} (images/…): board_read returns ${images === 1 ? 'it' : 'them'} so you can look at ${images === 1 ? 'it' : 'them'}.`] : []),
    // Linked designs (kanban-boards.md › Designs): the agent reads each one and builds to match it.
    ...(opts.designs ?? []).map((d) => designLine(d, approvedOnly)),
    // With work roles, main moves the card and comments on it as the agent works (kanban-boards.md ›
    // Cards follow their agents): no board_update, and no permission prompt for it.
    ...(boardHasWorkRoles(board)
      ? []
      : [
          doing ? `When you start, move the card to ${columnRef(doing)} with oIDE's board_update tool (op move_card).` : "When you start, move the card to the column that means work is in progress with oIDE's board_update tool (op move_card), if there is one.",
          `When you finish, add a comment on the card (op add_comment) with what you did${review ? `, and move it to ${columnRef(review)} when you submit for review` : ''}.`,
        ]),
    // Found on the way (kanban-boards.md): problems this card did not cause become Proposed cards, not fixes in this branch.
    FOUND_ON_THE_WAY_LINE,
  ];
  // The card's acceptance criteria (kanban-boards.md › Acceptance criteria) are what the reviewer will judge.
  const judged = acceptanceCriteria(card.body).length ? `\n\n${CRITERIA_LINE}` : '';
  const text = `${ticket}${judged}\n\n---\n${steps.join('\n')}`;
  return text.length > MAX_CARD_GOAL ? `${ticket.slice(0, MAX_CARD_GOAL - 2000)}\n\n[…the card is longer: read it with board_read]${judged}\n\n---\n${steps.join('\n')}` : text;
}
