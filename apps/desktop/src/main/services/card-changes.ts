import { z } from 'zod';
import { acceptanceCriteria, sha256Hex, type AgentCardChange, type AgentSummary, type ArtifactMeta, type BoardCard, type BoardOp, type KanbanBoard } from '@oide/protocol';
import { boardVisibleTo } from './board-follow.js';

/**
 * Board changes reach the running agent (kanban-boards.md › Board changes reach the agent).
 *
 * For every live agent linked to a card, main keeps what the builder last received of the card: its
 * title and description when it was first found on the card (its start), then after each Send the
 * changes. When the card reads differently, the agent's summary gets `cardChange` (Focus header and
 * Review say "The card changed since this agent started"). **Send the changes** sends the agent a
 * user message with what changed, and from then on the reviewer judges the criteria of that message.
 *
 * Only the person's own edits can be sent: main records, per card, the hash of the title and of the
 * description the person last wrote in oIDE (`artifacts.boardApply`). A part an agent (`board_update`)
 * or a pull (a repo board, an issue refresh) changed afterwards no longer matches, so the note shows
 * but nothing can be sent (untrusted text never reaches an agent as the person's words).
 */

/** What the builder last received of its card (`ui_state` `cardsnap:<agent id>`). */
const Snapshot = z.object({
  boardId: z.string().max(128),
  cardId: z.string().max(64),
  title: z.string().max(1000),
  body: z.string().max(60_000),
  /** False: taken when the agent was found on the card. True: the last Send the changes. */
  sent: z.boolean(),
  at: z.number(),
});
export type CardSnapshot = z.infer<typeof Snapshot>;

/** Per card, the hashes of the title and description the person last wrote (`ui_state` `carduser:<board id>`). */
const UserEdits = z.record(z.string().max(64), z.object({ title: z.string().max(64).optional(), body: z.string().max(64).optional() }));
type UserEdits = z.infer<typeof UserEdits>;

const SNAP_KEY = (agentId: string) => `cardsnap:${agentId}`;
const USER_KEY = (boardId: string) => `carduser:${boardId}`;

/** The longest change message main sends (the full new description is cut beyond it). */
export const CARD_CHANGE_MESSAGE_MAX = 40_000;
/** Lines × lines above which the description is not diffed (the new one is sent whole). */
const DIFF_CELLS_MAX = 1_000_000;

/** Statuses of an agent that is working or will work again on its own: a closed card offers to stop it. */
const WORKING: ReadonlySet<AgentSummary['status']> = new Set(['queued', 'starting', 'running', 'needs-permission', 'has-question', 'paused', 'rate-limited']);

/** An agent still working on its card: working, or ready for review while the gate may send it back. */
export function liveOnCard(s: AgentSummary | undefined): s is AgentSummary {
  if (!s || s.archived) return false;
  if (WORKING.has(s.status)) return true;
  const v = s.verification?.state;
  return s.status === 'ready-for-review' && (v === 'checking' || v === 'reviewing' || v === 'fixing');
}

function hash(text: string): string {
  return sha256Hex(text).slice(0, 64);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** What changed between what the builder received and the card now. */
export function changedParts(was: { title: string; body: string }, now: { title: string; body: string }): AgentCardChange['parts'] {
  const parts: AgentCardChange['parts'] = [];
  if (was.title !== now.title) parts.push('title');
  if (was.body !== now.body) parts.push('body');
  if (!sameList(acceptanceCriteria(was.body), acceptanceCriteria(now.body))) parts.push('criteria');
  return parts;
}

/**
 * A line diff (longest common subsequence) of two texts, as `- ` / `+ ` lines with one line of context
 * around each change and `…` for what is left out. Undefined when the texts are too long to diff.
 */
export function lineDiff(before: string, after: string): string | undefined {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length * b.length > DIFF_CELLS_MAX) return undefined;
  const n = a.length;
  const m = b.length;
  // lcs[i][j]: the longest common subsequence of a[i..] and b[j..], one flat array.
  const lcs = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[at(i, j)] = a[i] === b[j] ? lcs[at(i + 1, j + 1)]! + 1 : Math.max(lcs[at(i + 1, j)]!, lcs[at(i, j + 1)]!);
  }
  const rows: Array<{ t: ' ' | '-' | '+'; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ t: ' ', line: a[i]! });
      i++;
      j++;
    } else if (lcs[at(i + 1, j)]! >= lcs[at(i, j + 1)]!) rows.push({ t: '-', line: a[i++]! });
    else rows.push({ t: '+', line: b[j++]! });
  }
  while (i < n) rows.push({ t: '-', line: a[i++]! });
  while (j < m) rows.push({ t: '+', line: b[j++]! });
  const near = (k: number) => rows[k]?.t !== ' ' || rows[k - 1]?.t === '-' || rows[k - 1]?.t === '+' || rows[k + 1]?.t === '-' || rows[k + 1]?.t === '+';
  const out: string[] = [];
  let skipped = false;
  rows.forEach((r, k) => {
    if (!near(k)) {
      skipped = true;
      return;
    }
    if (skipped) out.push('  …');
    skipped = false;
    out.push(`${r.t} ${r.line}`);
  });
  if (skipped && out.length) out.push('  …');
  return out.join('\n');
}

/**
 * The message Send the changes sends (from the person, built in main): what changed in the title, the
 * description (a line diff, or the whole new one when it is too long to diff) and the criteria now.
 */
export function cardChangeMessage(was: { title: string; body: string }, card: { id: string; title: string; body: string }, boardId: string): string {
  const parts = changedParts(was, card);
  const lines = [
    `The card "${card.title.replace(/\s+/g, ' ').slice(0, 200)}" you are working on changed since you got it (board ${boardId}, card ${card.id}). Work to the card as it reads now; where it differs from what you were asked before, the card wins.`,
  ];
  if (parts.includes('title')) lines.push('', `Title: was "${was.title.replace(/\s+/g, ' ')}", now "${card.title.replace(/\s+/g, ' ')}".`);
  if (parts.includes('body')) {
    const diff = lineDiff(was.body, card.body);
    if (diff !== undefined && diff.length <= CARD_CHANGE_MESSAGE_MAX / 2) lines.push('', 'The description changed (lines starting with "- " were removed, "+ " added):', '', '```diff', diff, '```');
    else lines.push('', 'The description now reads:', '', card.body || '(no description)');
  }
  const criteria = acceptanceCriteria(card.body);
  if (criteria.length) {
    lines.push('', 'The acceptance criteria now:', ...criteria.map((c, k) => `${k + 1}. ${c}`), '', 'The acceptance criteria above are how this work will be judged.');
  } else if (acceptanceCriteria(was.body).length) lines.push('', 'The card has no acceptance criteria any more.');
  const text = lines.join('\n');
  return text.length > CARD_CHANGE_MESSAGE_MAX ? `${text.slice(0, CARD_CHANGE_MESSAGE_MAX - 1)}…` : text;
}

/**
 * The parts of each card a person's batch wrote (`update_card` with a title or body, `add_card`), as
 * the board reads after it: what `noteUserEdit` records.
 */
export function userWrites(ops: readonly BoardOp[], after: KanbanBoard): Map<string, { title?: string; body?: string }> {
  const out = new Map<string, { title?: string; body?: string }>();
  for (const op of ops) {
    if (op.op !== 'update_card' || (op.title === undefined && op.body === undefined)) continue;
    const card = after.cards.find((c) => c.id === op.cardId);
    if (!card) continue;
    const cur = out.get(card.id) ?? {};
    if (op.title !== undefined) cur.title = card.title;
    if (op.body !== undefined) cur.body = card.body;
    out.set(card.id, cur);
  }
  return out;
}

export interface CardChangeKv {
  get<T>(key: string, schema: z.ZodType<T>): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): boolean;
  keys(): string[];
}

export interface CardChangeDeps {
  boards: () => Promise<ArtifactMeta[]>;
  metaOf: (id: string) => ArtifactMeta | undefined;
  readBoard: (id: string) => Promise<{ meta: ArtifactMeta; board: KanbanBoard }>;
  /** An agent on the Wall. */
  agent: (id: string) => AgentSummary | undefined;
  /** The agent still exists (Wall or archived). */
  agentExists: (id: string) => boolean;
  hasProject: (id: string) => boolean;
  trusted: (projectId: string) => boolean;
  kv: CardChangeKv;
  setCardChange: (agentId: string, change: AgentCardChange | undefined) => void;
  /** Send the agent a message as the person (AgentsService.send). */
  send: (agentId: string, text: string) => void | Promise<void>;
  log?: (message: string, detail?: unknown) => void;
  now?: () => number;
}

/** Why Send the changes was refused, said to the person. */
export class CardChangeError extends Error {}

export class CardChangeService {
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly deps: CardChangeDeps) {}

  private enqueue(what: string, fn: () => Promise<void>): Promise<void> {
    const run = this.chain.then(async () => {
      try {
        await fn();
      } catch (err) {
        this.deps.log?.(`card changes: ${what} failed`, err);
      }
    });
    this.chain = run;
    return run;
  }

  /** Waits until queued work is done. */
  async idle(): Promise<void> {
    for (let c = this.chain; ; c = this.chain) {
      await c;
      if (c === this.chain) return;
    }
  }

  dispose(): void {
    this.disposed = true;
  }

  /** Startup: drop the records of agents that are gone. */
  prune(): void {
    for (const key of this.deps.kv.keys()) {
      if (key.startsWith('cardsnap:') && !this.deps.agentExists(key.slice('cardsnap:'.length))) this.deps.kv.delete(key);
    }
  }

  /** The person's own batch (`artifacts.boardApply`): the title and description they wrote, per card. */
  noteUserEdit(boardId: string, ops: readonly BoardOp[], after: KanbanBoard): void {
    const writes = userWrites(ops, after);
    const cur = this.deps.kv.get(USER_KEY(boardId), UserEdits) ?? {};
    const kept = new Set(after.cards.map((c) => c.id));
    let changed = false;
    for (const id of Object.keys(cur)) {
      if (!kept.has(id)) {
        delete cur[id];
        changed = true;
      }
    }
    for (const [cardId, w] of writes) {
      cur[cardId] = { ...cur[cardId], ...(w.title !== undefined ? { title: hash(w.title) } : {}), ...(w.body !== undefined ? { body: hash(w.body) } : {}) };
      changed = true;
    }
    if (changed) this.deps.kv.set(USER_KEY(boardId), cur);
  }

  /** `artifacts.changed` for a board (`undefined`: every board, after a rescan or at startup). */
  boardChanged(boardId: string | undefined, info?: { change?: string }): void {
    if (this.disposed || info?.change === 'approval' || info?.change === 'used') return;
    if (boardId === undefined) {
      void this.enqueue('all boards', async () => {
        for (const m of await this.deps.boards()) await this.evaluate(m.id, m);
      });
      return;
    }
    if (info?.change === 'deleted') {
      this.deps.kv.delete(USER_KEY(boardId));
      void this.enqueue('deleted board', async () => this.clearBoard(boardId, new Set()));
      return;
    }
    const meta = this.safeMeta(boardId);
    if (meta && meta.kind !== 'board') return;
    void this.enqueue('board', () => this.evaluate(boardId, meta));
  }

  /** An agent left the Wall (archived or removed): its record goes. */
  forget(agentId: string): void {
    this.deps.kv.delete(SNAP_KEY(agentId));
  }

  /** What the builder last received through Send the changes (the reviewer judges its criteria), if it was sent any. */
  sentFor(agentId: string): { title: string; body: string } | undefined {
    const snap = this.deps.kv.get(SNAP_KEY(agentId), Snapshot);
    return snap?.sent ? { title: snap.title, body: snap.body } : undefined;
  }

  private safeMeta(id: string): ArtifactMeta | undefined {
    try {
      return this.deps.metaOf(id);
    } catch {
      return undefined;
    }
  }

  private visible(agent: AgentSummary, meta: ArtifactMeta): boolean {
    if (meta.projectId && !this.deps.hasProject(meta.projectId)) return false;
    return boardVisibleTo(agent.projectId, meta, this.deps.trusted);
  }

  /** Live agents whose change note points at this board but who are no longer on one of its cards: cleared. */
  private clearBoard(boardId: string, onBoard: ReadonlySet<string>): void {
    for (const key of this.deps.kv.keys()) {
      if (!key.startsWith('cardsnap:')) continue;
      const id = key.slice('cardsnap:'.length);
      if (onBoard.has(id)) continue;
      const s = this.deps.agent(id);
      if (s?.cardChange?.boardId === boardId) this.deps.setCardChange(id, undefined);
    }
  }

  /** Every live agent on the board's cards: baseline it, or set or clear its change note. */
  private async evaluate(boardId: string, known?: ArtifactMeta): Promise<void> {
    const meta = known ?? this.safeMeta(boardId);
    if (!meta || meta.kind !== 'board' || meta.version === 0) return;
    let board: KanbanBoard;
    try {
      board = (await this.deps.readBoard(boardId)).board;
    } catch {
      return;
    }
    const users = this.deps.kv.get(USER_KEY(boardId), UserEdits) ?? {};
    const onBoard = new Set<string>();
    for (const card of board.cards) {
      for (const agentId of card.agents) {
        const s = this.deps.agent(agentId);
        if (!s || s.archived || !this.visible(s, meta)) continue;
        onBoard.add(agentId);
        this.evaluateOne(s, boardId, card, users[card.id]);
      }
    }
    this.clearBoard(boardId, onBoard);
  }

  private evaluateOne(s: AgentSummary, boardId: string, card: BoardCard, user: { title?: string; body?: string } | undefined): void {
    const snap = this.deps.kv.get(SNAP_KEY(s.id), Snapshot);
    if (!snap) {
      // First seen on the card (Spawn and Autopilot link it as it starts): what it was given.
      this.deps.kv.set(SNAP_KEY(s.id), { boardId, cardId: card.id, title: card.title, body: card.body, sent: false, at: (this.deps.now ?? Date.now)() } satisfies CardSnapshot);
      if (s.cardChange) this.deps.setCardChange(s.id, undefined);
      return;
    }
    // An agent on two cards: the first one it was found on.
    if (snap.boardId !== boardId || snap.cardId !== card.id) return;
    this.deps.setCardChange(s.id, this.changeOf(snap, card, user));
  }

  private changeOf(snap: CardSnapshot, card: BoardCard, user: { title?: string; body?: string } | undefined): AgentCardChange | undefined {
    const parts = changedParts(snap, card);
    if (!parts.length) return undefined;
    const titleOk = snap.title === card.title || user?.title === hash(card.title);
    const bodyOk = snap.body === card.body || user?.body === hash(card.body);
    return { boardId: snap.boardId, cardId: card.id, cardTitle: card.title.slice(0, 500), parts, canSend: titleOk && bodyOk };
  }

  /**
   * Send the changes (the person's click): read the card now, refuse unless it changed and every changed
   * part is the person's own, send the message, then record what was sent (the reviewer's criteria).
   */
  async send(agentId: string): Promise<void> {
    let error: Error | undefined;
    await this.enqueue('send', async () => {
      try {
        await this.sendNow(agentId);
      } catch (err) {
        error = err as Error;
      }
    });
    if (error) throw error;
  }

  private async sendNow(agentId: string): Promise<void> {
    const s = this.deps.agent(agentId);
    if (!s || s.archived) throw new CardChangeError('The agent is no longer on the Wall.');
    const snap = this.deps.kv.get(SNAP_KEY(agentId), Snapshot);
    if (!snap) throw new CardChangeError('This agent has no card to send.');
    const meta = this.safeMeta(snap.boardId);
    if (!meta || meta.kind !== 'board' || !this.visible(s, meta)) throw new CardChangeError("The agent's board is gone.");
    const board = (await this.deps.readBoard(snap.boardId)).board;
    const card = board.cards.find((c) => c.id === snap.cardId && c.agents.includes(agentId));
    if (!card) throw new CardChangeError("The agent's card is gone.");
    const users = this.deps.kv.get(USER_KEY(snap.boardId), UserEdits) ?? {};
    const change = this.changeOf(snap, card, users[card.id]);
    this.deps.setCardChange(agentId, change);
    if (!change) throw new CardChangeError('The card has not changed since the agent last received it.');
    if (!change.canSend) throw new CardChangeError('An agent or a pull changed the card, so oIDE does not send it. Edit the card yourself to send it.');
    await this.deps.send(agentId, cardChangeMessage(snap, card, snap.boardId));
    this.deps.kv.set(SNAP_KEY(agentId), { ...snap, title: card.title, body: card.body, sent: true, at: (this.deps.now ?? Date.now)() } satisfies CardSnapshot);
    this.deps.setCardChange(agentId, undefined);
  }
}
