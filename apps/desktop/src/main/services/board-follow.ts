import { z } from 'zod';
import { BOARD_CHANGED_LEAD as CHANGED_LEAD, BOARD_LIMITS, BOARD_LINE_RERUN_LEAD as LINE_RERUN_LEAD, BOARD_MAIN_MOVED_LEAD as MAIN_MOVED_LEAD, BOARD_MERGED_IN_LEAD as MERGED_IN_LEAD, gateBatchCardLine, gateBatchKey, gateBatchResult, gateLineVerified, isGateBatchCardLine, latestGateComment, BOARD_OIDE_AUTHOR, BOARD_OIDE_AUTHOR_NAME, gateProducedByLine, needsPersonPathsText, resolveRoles, type AgentSummary, type AgentVerification, type ArtifactMeta, type BoardCard, type BoardOp, type BoardOpContext, type ChecksRunCheck, type KanbanBoard } from '@oide/protocol';

/**
 * Cards follow their agents (kanban-boards.md › Cards follow their agents). When an agent linked to a
 * card (`card.agents`) changes state, main moves the card and comments on it, as author `oide`:
 *
 * | Agent                                   | Card                                                          |
 * | --------------------------------------- | ------------------------------------------------------------- |
 * | starts working for the first time        | to the in-progress column                                     |
 * | reaches `ready-for-review` (each submit) | to the in-review column, comment quoting the start of its summary |
 * | its verification gate ends (gate on)     | to the in-review column, the same comment led by the gate's outcome |
 * | … Verified again, only main merged in    | to the in-review column, one line: "Main merged in (9f5b307), 2 conflicts in docs resolved · Verified again · checks 4/4" |
 * | the gate re-verified on its own          | no move; after a main merge the same line; not Verified: "Checked again after the work changed · <outcome>"; else nothing |
 * | its checks ended in a gate batch (ADR 0050) | no move, one line per batch: "Checks passed together with 2 others" |
 * | archived with reason `merged`            | to the first done column, comment "Merged" (PR # or commit)    |
 * | archived as `discarded`, or removed      | no move, comment "The agent was discarded"                    |
 * | ends in `error`                          | nothing (the Wall already calls the user)                     |
 *
 * When the verification gate (ADR 0036) takes a submit, the submit is when checks start, not when the
 * work is ready for a person: the card stays in progress while the gate is checking, reviewing or
 * fixing, and moves to in review once, when the gate ends (`verified`, `failed`, `needs-person`). A
 * gate that steps aside (nothing to verify) or does not apply: the submit moves it, as before.
 *
 * A card never moves backwards (in progress < in review < done), so a second agent starting on a card
 * in review leaves it there, and a card the user moved stays until the next transition. The agent no
 * longer has to call `board_update` (no permission prompt in the manual modes).
 */

/** What happened to the agent. */
export type FollowStep = 'start' | 'review' | 're-verified' | 'batch' | 'merged' | 'discarded';

/** A done column for a merge on a board without `roles.done` (and the preferred one among several). */
export const SHIPPED_NAME = /shipped|done|merged|released/i;
/** The start of the agent's review summary a comment holds. */
export const FOLLOW_SUMMARY_MAX = 500;
export const DISCARDED_TEXT = 'The agent was discarded';

/** The columns a board's cards follow their agents to (column ids), and every column that counts as done. */
export interface FollowTargets {
  inProgress?: string;
  inReview?: string;
  /** Where a merge moves the card. */
  done?: string;
  /** Every column that counts as done (a card there is never moved back). */
  doneSet: ReadonlySet<string>;
}

/**
 * The columns from the board's roles, then the names: in progress and in review as `resolveRoles`
 * has them (the role, else a column named like one). Done for a merge: among `roles.done` (board
 * order) the first named like Shipped, else the first; without `roles.done`, the first column named
 * like Shipped, Done, Merged or Released. `roles.done: []` means no done column: a merge moves nothing.
 */
export function followTargets(b: KanbanBoard): FollowTargets {
  const r = resolveRoles(b);
  let done: string | undefined;
  if (b.roles?.done !== undefined) {
    const cols = b.columns.filter((c) => r.done.includes(c.id));
    done = (cols.find((c) => SHIPPED_NAME.test(c.name)) ?? cols[0])?.id;
  } else done = b.columns.find((c) => SHIPPED_NAME.test(c.name))?.id;
  return { ...(r.inProgress ? { inProgress: r.inProgress } : {}), ...(r.inReview ? { inReview: r.inReview } : {}), ...(done ? { done } : {}), doneSet: new Set([...r.done, ...(done ? [done] : [])]) };
}

/**
 * A closed column: a done column that is not the one a merge moves cards to (Won't do, Cancelled). A card
 * there was closed by a person, not shipped: its agent's work is never published (landing, auto-merge),
 * and a person moving it there is asked whether to stop the agent.
 */
export function isClosedColumn(b: KanbanBoard, columnId: string): boolean {
  const t = followTargets(b);
  return t.doneSet.has(columnId) && columnId !== t.done;
}

/** A card a batch closed or deleted, with the agents linked to it. */
export interface ClosedCard {
  cardId: string;
  cardTitle: string;
  how: 'moved' | 'deleted';
  /** The closed column's name (moved). */
  column?: string;
  agentIds: string[];
}

/**
 * The cards a batch closed (moved from a column that is not closed into one that is) or deleted, that
 * have agents linked. Moves inside closed columns, and cards that end the batch elsewhere, are left out.
 */
export function closedCards(before: KanbanBoard, after: KanbanBoard, moves: ReadonlyArray<{ cardId: string; from: string | null; to: string }>): ClosedCard[] {
  const out: ClosedCard[] = [];
  const seen = new Set<string>();
  for (const m of moves) {
    if (seen.has(m.cardId)) continue;
    const card = after.cards.find((c) => c.id === m.cardId);
    const was = before.cards.find((c) => c.id === m.cardId);
    if (!card || !was || !card.agents.length || !isClosedColumn(after, card.column) || isClosedColumn(before, was.column)) continue;
    seen.add(card.id);
    out.push({ cardId: card.id, cardTitle: card.title, how: 'moved', column: after.columns.find((c) => c.id === card.column)?.name ?? '', agentIds: [...card.agents] });
  }
  const kept = new Set(after.cards.map((c) => c.id));
  for (const was of before.cards) {
    if (kept.has(was.id) || !was.agents.length || isClosedColumn(before, was.column)) continue;
    out.push({ cardId: was.id, cardTitle: was.title, how: 'deleted', agentIds: [...was.agents] });
  }
  return out;
}

/** How far along a column is: 3 done, 2 in review, 1 in progress, 0 anything else. */
function rank(t: FollowTargets, columnId: string): number {
  if (t.doneSet.has(columnId)) return 3;
  if (columnId === t.inReview) return 2;
  if (columnId === t.inProgress) return 1;
  return 0;
}

/** Plain text, at most `max` characters (cut with an ellipsis). */
function cut(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** How a review comment starts: the summary after it is the agent's words, quoted, not oIDE's. */
export const REVIEW_PREFIX = "Ready for review. The agent's summary:";

/**
 * The comment for a review: a fixed oIDE line, then the start of the agent's own summary (plain text,
 * never rendered as HTML). The comment is signed oIDE, so the agent's words are framed as a quote: an
 * agent reading the card later (board_read, the goal's latest comments) must not take them for oIDE's.
 */
export function reviewComment(summary: string | undefined, gate?: string, producedBy?: string): string {
  const quoted = cut(summary ?? '', FOLLOW_SUMMARY_MAX);
  const body = quoted ? `${REVIEW_PREFIX}\n\n${quoted}` : 'Ready for review.';
  const withGate = gate ? `${gate}\n\n${body}` : body;
  // What produced the verdict ends the comment, after the agent's quoted words, in oIDE's own voice.
  return producedBy ? `${withGate}\n\nVerdict by ${producedBy}.` : withGate;
}

/**
 * The end of a gate comment once the gate ended: what produced the verdict ("oIDE 0.42.1 · checks list
 * a1b2c3 (accepted) · reviewer Codex 1.3"). Undefined for a gate that has not ended, or one from before
 * oIDE recorded it.
 */
export function gateProducedBy(s: Pick<AgentSummary, 'verification'>): string | undefined {
  const v = s.verification;
  if (!v?.producedBy || !GATE_ENDED.has(v.state)) return undefined;
  return gateProducedByLine(v.producedBy);
}

/** The gate states that end it: the work is over to a person. */
const GATE_ENDED: ReadonlySet<AgentVerification['state']> = new Set(['verified', 'failed', 'needs-person', 'checks-missing']);
/** Characters of the gate's reason, and of the paths that need a person, a comment names. */
const GATE_DETAIL_MAX = 300;
const rounds = (n: number) => `${n} ${n === 1 ? 'round' : 'rounds'}`;

/**
 * The first line of a review comment once the verification gate ended: "Verified · checks 4/4 ·
 * reviewer pass", "Gate failed after 3 rounds: <reason>", "Needs a person: touches <paths>", "Checks did
 * not run: <reason>" (declared checks that did not run, never "Verified · checks skipped"). Work that
 * touches paths that always need a person says so with every outcome, not only a pass: "Gate failed ·
 * needs a person: .oide/checks.json. <reason>" (ADR 0035), so whoever merges failed work by hand still
 * sees the guarded paths. oIDE's own words (the gate's reason is written by oIDE), apart from the paths.
 */
export function gateLine(s: Pick<AgentSummary, 'verification' | 'checksRun' | 'needsPerson'>): string | undefined {
  const v = s.verification;
  if (!v || !GATE_ENDED.has(v.state)) return undefined;
  const np = s.needsPerson && s.needsPerson.count > 0 ? s.needsPerson : undefined;
  const paths = np ? cut(needsPersonPathsText(np), GATE_DETAIL_MAX) : undefined;
  if (v.state === 'failed' || v.state === 'checks-missing') {
    const head = v.state === 'checks-missing' ? 'Checks did not run' : v.round > 0 ? `Gate failed after ${rounds(v.round)}` : 'Gate failed';
    const raw = v.reason ?? (v.state === 'checks-missing' ? 'the project declares checks, but none ran on this work.' : 'over to you.');
    const reason = cut(raw, GATE_DETAIL_MAX);
    if (!paths) return `${head}: ${reason}`;
    return `${head} · needs a person: ${paths}. ${reason.charAt(0).toUpperCase()}${reason.slice(1)}`;
  }
  if (v.state === 'needs-person') return paths ? `Needs a person: touches ${paths}` : 'Needs a person: it touches paths that always need one.';
  const parts = ['Verified'];
  const list = s.checksRun?.state === 'done' ? s.checksRun.checks : [];
  const flaky = list.filter((c) => c.status === 'flaky').length;
  if (v.checks === 'passed') parts.push(list.length ? `checks ${list.filter((c) => c.status === 'passed' || c.status === 'flaky').length}/${list.length}${flaky ? ` (${flaky} flaky)` : ''}` : 'checks passed');
  else if (v.checks === 'skipped') parts.push('checks skipped');
  if (v.checks === 'passed') parts.push(...relatedParts(list));
  if (v.reviewer === 'pass') parts.push('reviewer pass');
  else if (v.reviewer === 'skipped') parts.push('reviewer skipped');
  if (v.round > 0) parts.push(`after ${rounds(v.round)} of fixes`);
  return parts.join(' · ');
}

/** "Test: 14 related files (main merged in)": each check that ran only its related tests on a recheck (`relatedFiles`). */
function relatedParts(list: readonly ChecksRunCheck[]): string[] {
  return list.flatMap((c) => (c.related?.why === 'merged-in' ? [`${cut(c.name, 60)}: ${c.related.files} related ${c.related.files === 1 ? 'file' : 'files'} (main merged in)`] : []));
}

/** " in docs": the top folder every conflicted file shares (or the one file at the root); empty when they differ. */
function conflictArea(files: readonly string[]): string {
  const tops = new Set(files.map((f) => f.split('/')[0]!));
  return tops.size === 1 ? ` in ${cut([...tops][0]!, 80)}` : '';
}

/**
 * The one line for a gate that ended Verified with only main merged in since the work was last Verified
 * (`AgentVerification.mergedIn`): "Main merged in (9f5b307), 2 conflicts in docs resolved · Verified again
 * · checks 4/4". Undefined when the gate did not end so. oIDE's own words, apart from the folder name.
 */
export function mergedInLine(s: Pick<AgentSummary, 'verification' | 'checksRun' | 'needsPerson'>): string | undefined {
  const v = s.verification;
  const m = v?.state === 'verified' ? v.mergedIn : undefined;
  // No "after 1 round of fixes": resolving conflicts with main (a conflict round) is not a fix to the work.
  const outcome = m && v && gateLine({ ...s, verification: { ...v, round: 0 } });
  if (!m || !outcome) return undefined;
  const times = m.merges > 1 ? ` ${m.merges} times` : '';
  const n = m.conflicts.length;
  const conflicts = n ? `, ${n} ${n === 1 ? 'conflict' : 'conflicts'}${conflictArea(m.conflicts)} resolved` : '';
  return `${MERGED_IN_LEAD}${times} (${m.commit.slice(0, 7)})${conflicts} · ${outcome.replace(/^Verified/, 'Verified again')}`;
}

/**
 * The one line for a gate oIDE ran on its own on changed work, once it ended: Verified again after main
 * was merged in, or an outcome that is not Verified (the card's answer changed). Verified again after
 * any other change (a person's edit) says nothing here: see `reverifiedIfStale`.
 */
export function reverifiedLine(s: Pick<AgentSummary, 'verification' | 'checksRun' | 'needsPerson'>): string | undefined {
  const merged = mergedInLine(s);
  if (merged) return merged;
  if (s.verification?.state === 'verified') return undefined;
  const outcome = gateLine(s);
  return outcome ? `${CHANGED_LEAD} · ${outcome}` : undefined;
}

/** What started a gate that had no submit (`GateTrigger`), and how its card line starts. */
type RecheckTrigger = 'changed' | 'main_moved' | 'line_rerun';
const RECHECK_LEAD: Record<RecheckTrigger, string> = { changed: CHANGED_LEAD, main_moved: MAIN_MOVED_LEAD, line_rerun: LINE_RERUN_LEAD };

/**
 * The line for a re-verify on its own that the card needs only when its pinned gate state is not Verified
 * (it said Gate failed or Checks did not run, and the work is Verified now): "Checked again after main
 * moved · Verified · checks 4/4". Undefined when the gate did not end Verified.
 */
export function reverifiedIfStale(s: Pick<AgentSummary, 'verification' | 'checksRun' | 'needsPerson'>, trigger: RecheckTrigger): string | undefined {
  const v = s.verification;
  if (v?.state !== 'verified' && v?.state !== 'needs-person') return undefined;
  const outcome = gateLine(s);
  return outcome ? `${RECHECK_LEAD[trigger]} · ${outcome}` : undefined;
}

/** "Merged", with the pull request number or the short merge commit when there is one. */
export function mergedComment(info: { pr?: number; mergeCommit?: string }): string {
  if (info.pr) return `Merged (pull request #${info.pr})`;
  if (info.mergeCommit && /^[0-9a-f]{7,64}$/i.test(info.mergeCommit)) return `Merged (${info.mergeCommit.slice(0, 7)})`;
  return 'Merged';
}

/**
 * The operations for one step on one card, as one batch (empty: nothing to do). A board where no column
 * is in progress, in review or done is left alone; a step whose column is missing does nothing; a move
 * that would go backwards is left out (the comment still goes).
 */
export function followOps(b: KanbanBoard, card: BoardCard, step: FollowStep, info: FollowInfo = {}): BoardOp[] {
  const t = followTargets(b);
  if (!t.inProgress && !t.inReview && !t.done) return [];
  const target = step === 'start' ? t.inProgress : step === 'review' ? t.inReview : step === 'merged' ? t.done : undefined;
  if (step !== 'discarded' && step !== 're-verified' && step !== 'batch' && !target) return [];
  const ops: BoardOp[] = [];
  if (target && rank(t, target) > rank(t, card.column)) ops.push({ op: 'move_card', cardId: card.id, column: target });
  // `line`: the whole comment (a merge-only re-verify), never the agent's summary. `lineIfStale`: only
  // when the card's pinned gate state does not say Verified (it would show a stale answer otherwise).
  const stale = info.lineIfStale && !gateLineVerified(latestGateComment(card)?.line) ? info.lineIfStale : undefined;
  const text = info.line ?? stale ?? (step === 'review' ? reviewComment(info.summary, info.gate, info.producedBy) : step === 'merged' ? mergedComment(info) : step === 'discarded' ? DISCARDED_TEXT : undefined);
  // One merge line after another: the new one replaces the last, so a branch kept current for a long
  // time does not fill its card with them.
  if (text?.startsWith(MERGED_IN_LEAD)) for (const id of replacedMergeLines(card)) ops.push({ op: 'delete_comment', cardId: card.id, commentId: id });
  // A card full of comments still moves.
  if (text && card.comments.length - ops.filter((o) => o.op === 'delete_comment').length < BOARD_LIMITS.comments) ops.push({ op: 'add_comment', cardId: card.id, text });
  return ops;
}

/**
 * The comments a new merge line replaces: the last one when it is a merge line, with the gate batch line of the same
 * re-verify right before it. This re-verify's own batch line (written when its checks ended) is skipped and stays.
 */
function replacedMergeLines(card: BoardCard): string[] {
  const c = card.comments;
  const own = (i: number) => c[i]?.author === BOARD_OIDE_AUTHOR;
  const batchLine = (i: number) => own(i) && isGateBatchCardLine(c[i]!.text);
  let i = c.length - 1;
  while (batchLine(i)) i--;
  if (!own(i) || !c[i]!.text.startsWith(MERGED_IN_LEAD)) return [];
  return [c[i]!.id, ...(batchLine(i - 1) ? [c[i - 1]!.id] : [])];
}

/** Statuses that mean the agent has started working. */
const STARTED: ReadonlySet<AgentSummary['status']> = new Set(['running', 'needs-permission', 'has-question', 'turn-ended', 'waiting-on-job', 'ready-for-review', 'done']);


/** What main already did for an agent (kept in `ui_state`, so a restart repeats nothing). */
const FollowRecord = z.object({
  /** The agent's project: a removed agent has no summary any more, and visibility needs it. */
  projectId: z.string().max(128).optional(),
  started: z.boolean().optional(),
  /** `review.submittedAt` of the last submit main followed. */
  reviewed: z.number().optional(),
  /** `verification.finishedAt` of the last re-verify on its own main commented on. */
  reverified: z.number().optional(),
  /** The last gate batch whose outcome main commented (`gateBatchKey`): one line per batch. */
  batch: z.string().max(64).optional(),
  merged: z.boolean().optional(),
  discarded: z.boolean().optional(),
});
type FollowRecord = z.infer<typeof FollowRecord>;

const KEY_PREFIX = 'boardfollow:';

export interface FollowKv {
  get<T>(key: string, schema: z.ZodType<T>): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): boolean;
  keys(): string[];
}

export interface BoardFollowDeps {
  /** Every board artifact (`ArtifactStore.list({ kind: 'board' })`). */
  boards: () => Promise<ArtifactMeta[]>;
  readBoard: (id: string) => Promise<{ meta: ArtifactMeta; board: KanbanBoard }>;
  metaOf: (id: string) => ArtifactMeta | undefined;
  /**
   * `ArtifactStore.updateBoardFrom`: the batch is decided from the board as it is under the artifact's
   * lock (a move the user made a moment before is seen), one version; null when `make` returns none.
   */
  updateBoardFrom: (id: string, make: (board: KanbanBoard) => BoardOp[], ctx: BoardOpContext) => Promise<unknown>;
  /** A live agent (on the Wall). */
  agent: (id: string) => AgentSummary | undefined;
  /**
   * The verification gate is working on this agent's submit (`VerificationService.active`): a step
   * runs or waits to start, or the agent is fixing. Unset: there is no gate.
   */
  gateActive?: (id: string) => boolean;
  /** What started the agent's last gate that ended (`VerificationService.endTrigger`). */
  gateTrigger?: (id: string) => string | undefined;
  /** The agent still exists, on the Wall or archived (records of agents that are gone are pruned). */
  agentExists: (id: string) => boolean;
  /** The project is open in oIDE (boards of projects that are gone are skipped). */
  hasProject: (id: string) => boolean;
  trusted: (projectId: string) => boolean;
  kv: FollowKv;
  /** Telemetry: which step, and whether the card moved. */
  track?: (props: { step: 'in_progress' | 'in_review' | 'done' | 'discarded' | 're_verified'; moved: boolean }) => void;
  log?: (message: string, detail?: unknown) => void;
  now?: () => number;
}

interface CardRef {
  boardId: string;
  cardId: string;
}

type BoardEntry = { meta: ArtifactMeta; links: Array<{ agentId: string; cardId: string }> };

/**
 * The service: an index agent id → cards (built from the project's boards, refreshed on
 * `artifacts.changed` for a board), and the steps of the table above applied one batch at a time.
 * All board work runs on one queue, so a step and the re-index its own write causes never overlap.
 * What was done is decided at once in memory (no step twice) and written to `ui_state` once applied:
 * a start or review lost to a crash is done again when the agent is followed next (it is live); a
 * merge or discard lost to a crash is not (the agent is archived or gone). A clean quit waits for them.
 */
export class BoardFollowService {
  /** Boards by id: their meta (for visibility) and the agent → cards links on them. */
  private boards = new Map<string, BoardEntry>();
  private byAgent = new Map<string, CardRef[]>();
  private readonly records = new Map<string, FollowRecord>();
  private chain: Promise<void> = Promise.resolve();
  private rebuildQueued = false;
  private readonly startedAt: number;
  /** Until the agents of the last run are restored, an agent without a record is from an older build. */
  private restoring = true;
  private disposed = false;

  constructor(private readonly deps: BoardFollowDeps) {
    this.startedAt = (deps.now ?? Date.now)();
  }

  /** Build the index (before agents are restored) and drop the records of agents that are gone. */
  async start(): Promise<void> {
    for (const key of this.deps.kv.keys()) {
      if (key.startsWith(KEY_PREFIX) && !this.deps.agentExists(key.slice(KEY_PREFIX.length))) this.deps.kv.delete(key);
    }
    await this.rebuild();
  }

  /** After agents are restored: follow the linked ones from where they are (older ones are baselined). */
  afterRestore(): void {
    this.catchUp(this.byAgent.keys());
    this.restoring = false;
  }

  /** Waits until the queued board work is done, including the work it queued. */
  async idle(): Promise<void> {
    for (let c = this.chain; ; c = this.chain) {
      await c;
      if (c === this.chain) return;
    }
  }

  /** No new events from now on; queued work still finishes (await `idle()` before the store closes). */
  dispose(): void {
    this.disposed = true;
  }

  /** An agent's cards, from the index. */
  cardsOf(agentId: string): readonly CardRef[] {
    return this.byAgent.get(agentId) ?? [];
  }

  private enqueue(what: string, fn: () => Promise<void>): void {
    this.chain = this.chain.then(async () => {
      try {
        await fn();
      } catch (err) {
        this.deps.log?.(`board follow: ${what} failed`, err);
      }
    });
  }

  /* ---------------------------------------------------------------- index */

  /** `artifacts.changed`: re-index that board (or every board when no id is given, after a rescan). */
  artifactChanged(id: string | undefined, info?: { change?: string }): void {
    if (this.disposed) return;
    if (!id) {
      if (this.rebuildQueued) return;
      this.rebuildQueued = true;
      this.enqueue('rebuild', async () => {
        this.rebuildQueued = false;
        await this.rebuild();
        this.catchUp(this.byAgent.keys());
      });
      return;
    }
    if (info?.change === 'approval' || info?.change === 'used') return;
    // Only boards (and boards that stop being one): other artifacts' saves never touch the index.
    if (info?.change !== 'deleted' && !this.boards.has(id) && this.safeMeta(id)?.kind !== 'board') return;
    this.enqueue('index board', async () => {
      const before = new Set((this.boards.get(id)?.links ?? []).map((l) => l.agentId));
      const entry = info?.change === 'deleted' ? undefined : await this.readEntry(id);
      if (entry) this.boards.set(id, entry);
      else this.boards.delete(id);
      this.byAgent = agentIndex(this.boards);
      // Newly linked agents (Spawn links the card after the agent started): catch up on where they are.
      this.catchUp((entry?.links ?? []).map((l) => l.agentId).filter((a) => !before.has(a)));
    });
  }

  private safeMeta(id: string): ArtifactMeta | undefined {
    try {
      return this.deps.metaOf(id);
    } catch {
      return undefined;
    }
  }

  /** Every board, built aside and swapped in at the end: events in between see the old index, never half of one. */
  private async rebuild(): Promise<void> {
    const boards = new Map<string, BoardEntry>();
    for (const m of await this.deps.boards()) {
      const entry = await this.readEntry(m.id, m);
      if (entry) boards.set(m.id, entry);
    }
    this.boards = boards;
    this.byAgent = agentIndex(boards);
  }

  /** A board's links, or undefined: not a board, nothing linked, unreadable, or its project is gone. */
  private async readEntry(id: string, known?: ArtifactMeta): Promise<BoardEntry | undefined> {
    const meta = known ?? this.safeMeta(id);
    if (!meta || meta.kind !== 'board' || meta.version === 0 || (meta.projectId && !this.deps.hasProject(meta.projectId))) return undefined;
    try {
      const { board } = await this.deps.readBoard(id);
      const links = board.cards.flatMap((c) => c.agents.map((agentId) => ({ agentId, cardId: c.id })));
      return links.length ? { meta, links } : undefined;
    } catch {
      return undefined;
    }
  }

  /** Live agents just found on a card: follow their current state. */
  private catchUp(ids: Iterable<string>): void {
    for (const id of [...ids]) {
      const s = this.deps.agent(id);
      if (s) this.observe(s);
    }
  }

  /* ---------------------------------------------------------------- records */

  private record(id: string): FollowRecord | undefined {
    const hit = this.records.get(id);
    if (hit) return hit;
    const stored = this.deps.kv.get(KEY_PREFIX + id, FollowRecord);
    if (stored) this.records.set(id, stored);
    return stored;
  }

  /** Decide now (in memory: the next event sees it); `persist` writes it once the step is applied. */
  private mark(id: string, rec: FollowRecord): void {
    this.records.set(id, rec);
  }

  /**
   * Write what a step did (`rec`: the record as that step left it), over what is stored: never the
   * in-memory record, which may already hold a later step that is not applied yet.
   */
  private persist(id: string, rec: FollowRecord | undefined = this.records.get(id)): void {
    if (!rec || !this.records.has(id)) return; // removed meanwhile: its record is gone
    this.deps.kv.set(KEY_PREFIX + id, { ...(this.deps.kv.get(KEY_PREFIX + id, FollowRecord) ?? {}), ...rec });
  }

  /** Mark, then apply and persist on the queue. */
  private step(id: string, rec: FollowRecord, step: FollowStep, info: FollowInfo = {}): void {
    this.mark(id, rec);
    this.enqueue(step, async () => {
      await this.apply(id, step, info, rec.projectId);
      this.persist(id, rec);
    });
  }

  /* ---------------------------------------------------------------- agent events */

  /** The supervisor's `summary` event: start and review. */
  observe(s: AgentSummary): void {
    if (this.disposed || !this.byAgent.has(s.id)) return;
    let rec = this.record(s.id);
    if (!rec) {
      // An agent from a build before this one (no record, restored from the last run): what already
      // happened is not replayed; the user may have placed its card since. From now on it is followed.
      if (this.restoring && s.createdAt < this.startedAt) {
        this.mark(s.id, { projectId: s.projectId, started: s.status !== 'queued', ...(s.review ? { reviewed: s.review.submittedAt } : {}) });
        this.persist(s.id);
        return;
      }
      // No record otherwise (an older agent linked later, or unarchived): a review submitted before
      // oIDE started is not replayed as new.
      rec = s.review && s.review.submittedAt < this.startedAt ? { reviewed: s.review.submittedAt } : {};
    }
    if (rec.projectId !== s.projectId) {
      rec = { ...rec, projectId: s.projectId };
      this.mark(s.id, rec);
      this.persist(s.id, { projectId: s.projectId });
    }
    if (rec.merged) return;
    rec = this.batchEnded(s, rec);
    const fresh = s.review && s.review.submittedAt > (rec.reviewed ?? -Infinity) ? s.review : undefined;
    const gate = fresh ? this.gateOf(s, fresh.submittedAt) : 'none';
    // Gate on: the submit only starts the checks; the card moves once the gate ends (in any status: the
    // gate also fails when a fix turn ends without a submit). Gate off or stepped aside: on the submit.
    if (fresh && (gate === 'ended' || (gate === 'none' && s.status === 'ready-for-review'))) {
      // Verified again with only main merged in since it was last Verified: one line, not the summary.
      const merged = gate === 'ended' ? mergedInLine(s) : undefined;
      const line = gate === 'ended' && !merged ? gateLine(s) : undefined;
      const producedBy = gate === 'ended' && !merged ? gateProducedBy(s) : undefined;
      this.step(s.id, { ...rec, started: true, reviewed: fresh.submittedAt }, 'review', merged ? { line: merged } : { summary: fresh.summary, ...(line ? { gate: line } : {}), ...(producedBy ? { producedBy } : {}) });
    } else if (!rec.started && STARTED.has(s.status)) {
      this.step(s.id, { ...rec, started: true }, 'start');
    }
  }

  /**
   * Its checks ended in a gate batch (ADR 0050): one line on its card, once per batch, no move. A run that ended
   * before oIDE started is not replayed. Returns the record as it is now.
   */
  private batchEnded(s: AgentSummary, rec: FollowRecord): FollowRecord {
    const run = s.checksRun;
    const result = gateBatchResult(run, s.id);
    const key = run && gateBatchKey(run);
    if (!result || !key || key === rec.batch || (run?.finishedAt ?? 0) < this.startedAt) return rec;
    // No line yet: the gate has not said whose failure it is. Its answer is a new summary.
    const line = gateBatchCardLine(result, (id) => this.deps.agent(id)?.title);
    if (!line) return rec;
    const next = { ...rec, batch: key };
    this.step(s.id, next, 'batch', { line });
    return next;
  }

  /**
   * Where the verification gate is on this submit: `hold` while it works (checking, reviewing, fixing,
   * or about to start), `ended` when it ended after this submit, `none` when it does not apply, stepped
   * aside, or its state is from an earlier submit.
   */
  private gateOf(s: AgentSummary, submittedAt: number): 'hold' | 'ended' | 'none' {
    if (this.deps.gateActive?.(s.id)) return 'hold';
    const v = s.verification;
    if (!v) return 'none';
    if (!GATE_ENDED.has(v.state)) return 'hold';
    return (v.finishedAt ?? v.startedAt) >= submittedAt ? 'ended' : 'none';
  }

  /**
   * The gate ended or stepped aside (`notifyReady`): follow the agent from where it is now. A gate that
   * steps aside publishes no new summary, so without this its submit would never move the card.
   */
  gateEnded(agentId: string, end?: { outcome: string; again?: boolean }): void {
    if (this.disposed) return;
    const s = this.deps.agent(agentId);
    if (!s) return;
    this.observe(s);
    // A gate with no submit: changed Verified work, or gate failed work after main moved or a person ran it again.
    const trigger = end?.again ? 'changed' : this.deps.gateTrigger?.(agentId);
    if (end && end.outcome !== 'skipped' && (trigger === 'changed' || trigger === 'main_moved' || trigger === 'line_rerun')) this.reverified(s, trigger);
  }

  /**
   * One line for a re-verify on its own, once per gate run (its `finishedAt`), no move: main merged in,
   * or a changed outcome (`reverifiedLine`, changed work only: a failed retry after main moved already
   * says Gate failed); else, when the card's pinned state is not Verified, the outcome that replaces it.
   */
  private reverified(s: AgentSummary, trigger: RecheckTrigger): void {
    if (!this.byAgent.has(s.id)) return;
    const rec = this.record(s.id) ?? {};
    const at = s.verification?.finishedAt;
    const line = trigger === 'changed' || s.verification?.state === 'verified' ? reverifiedLine(s) : undefined;
    const lineIfStale = line ? undefined : reverifiedIfStale(s, trigger);
    if (rec.merged || at === undefined || (!line && !lineIfStale) || rec.reverified === at) return;
    this.step(s.id, { ...rec, projectId: s.projectId, reverified: at }, 're-verified', line ? { line } : { lineIfStale: lineIfStale! });
  }

  /** The supervisor's `archived` event: merged or discarded. */
  archived(s: AgentSummary): void {
    if (this.disposed || !this.byAgent.has(s.id)) return;
    const reason = s.archived?.reason;
    if (reason !== 'merged' && reason !== 'discarded') return;
    const rec = this.record(s.id) ?? {};
    if (rec.merged || (reason === 'discarded' && rec.discarded)) return;
    const info: FollowInfo = reason === 'merged' ? { ...(s.pr?.state === 'merged' ? { pr: s.pr.number } : {}), ...(s.archived?.mergeCommit ? { mergeCommit: s.archived.mergeCommit } : s.pr?.mergeCommit ? { mergeCommit: s.pr.mergeCommit } : {}) } : {};
    this.step(s.id, { ...rec, projectId: s.projectId, [reason]: true }, reason, info);
  }

  /** The supervisor's `removed` event (deleted from the Wall): like discarded; its record goes. */
  removed(id: string): void {
    if (this.disposed) return;
    const rec = this.record(id);
    this.records.delete(id);
    this.deps.kv.delete(KEY_PREFIX + id);
    if (!this.byAgent.has(id) || rec?.merged || rec?.discarded) return;
    this.enqueue('removed', () => this.apply(id, 'discarded', {}, rec?.projectId));
  }

  /** One batch per card the agent is on, on boards the agent could see (`mcpArtifacts`' rules). */
  private async apply(agentId: string, step: FollowStep, info: FollowInfo, knownProject: string | undefined): Promise<void> {
    const projectId = this.deps.agent(agentId)?.projectId ?? knownProject;
    for (const ref of [...this.cardsOf(agentId)]) {
      const entry = this.boards.get(ref.boardId);
      if (!entry || !this.visible(projectId, entry.meta)) continue;
      let moved = false;
      try {
        // Decided under the board's lock, from the board as it is then (never backwards, even after a drag).
        const out = await this.deps.updateBoardFrom(
          ref.boardId,
          (board) => {
            const card = board.cards.find((c) => c.id === ref.cardId && c.agents.includes(agentId));
            const ops = card ? followOps(board, card, step, info) : [];
            moved = ops.some((o) => o.op === 'move_card');
            return ops;
          },
          { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME },
        );
        // A batch's outcome is counted by `gate_batch` already.
        if (out && step !== 'batch') this.deps.track?.({ step: step === 're-verified' || (step === 'review' && info.line) ? 're_verified' : step === 'start' ? 'in_progress' : step === 'review' ? 'in_review' : step === 'merged' ? 'done' : 'discarded', moved });
      } catch (err) {
        // A board that cannot be read or changed: never retried (no loop), the next step tries again.
        this.deps.log?.(`board follow: ${step} on a card failed`, err);
      }
    }
  }

  /**
   * The rules of `mcpArtifacts` (SEC-26): a board of another project is not the agent's, and a repo
   * board of an untrusted project is never touched. An agent whose project is unknown reaches only
   * project-less boards.
   */
  private visible(projectId: string | undefined, m: ArtifactMeta): boolean {
    return boardVisibleTo(projectId, m, this.deps.trusted);
  }
}

/**
 * The rules of `mcpArtifacts` (SEC-26) for main's own work on an agent's card: a board of another project
 * is not the agent's, and a repo board of an untrusted project is never touched. An agent whose project
 * is unknown reaches only project-less boards.
 */
export function boardVisibleTo(projectId: string | undefined, m: ArtifactMeta, trusted: (projectId: string) => boolean): boolean {
  if (m.projectId && m.projectId !== projectId) return false;
  return !(m.location === 'repo' && m.projectId && !trusted(m.projectId));
}

/** What a step's comment says: the agent's summary and the gate's outcome (review), the PR or merge commit (merged). */
type FollowInfo = { summary?: string; gate?: string; producedBy?: string; line?: string; lineIfStale?: string; pr?: number; mergeCommit?: string };

/** agent id → its cards, from the boards' links. */
function agentIndex(boards: ReadonlyMap<string, BoardEntry>): Map<string, CardRef[]> {
  const out = new Map<string, CardRef[]>();
  for (const [boardId, b] of boards) {
    for (const l of b.links) {
      const list = out.get(l.agentId) ?? [];
      list.push({ boardId, cardId: l.cardId });
      out.set(l.agentId, list);
    }
  }
  return out;
}
