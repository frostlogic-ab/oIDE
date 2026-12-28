import { z } from 'zod';
import {
  AUTOPILOT_LONG_WAIT_MS,
  AUTOPILOT_PACE_MS,
  AUTOPILOT_PACE_RUNNING_MS,
  AUTOPILOT_TICK_MS,
  AUTOPILOT_TRIAGE_COALESCE_MS,
  AUTOPILOT_TRIAGE_RETRY_MS,
  AUTOPILOT_TRIAGE_ROUND_MAX,
  blockersOf,
  boardLongWaitText,
  buildableDesigns,
  cardContentHash,
  chooseAccount,
  autopilotExtensionsFor,
  autopilotStrategyFor,
  countBucket,
  durationBucket,
  DEFAULT_ACCOUNT,
  DISPATCH_WAIT_REASONS,
  goalForCard,
  isOverBudget,
  isBlocked,
  poolBucket,
  poolMemberAccount,
  poolMemberKey,
  poolMemberLabel,
  poolMembers,
  resolveRoles,
  takesRunningSlot,
  tightestWindow,
  type AccountUsage,
  type AgentProvider,
  type AgentSpec,
  type AgentSpecInput,
  type AgentSummary,
  type ArtifactMeta,
  AUTOPILOT_WAITING_AGENTS_MAX,
  type AutopilotBoardStatus,
  type AutopilotHoldReason,
  type AutopilotLongWait,
  type AutopilotNextAccount,
  type AutopilotPersonWait,
  type AutopilotPick,
  type AutopilotSignedOut,
  type AutopilotStatus,
  type AutopilotTriageProblem,
  type BoardCard,
  type BoardOp,
  type CliInfo,
  type DispatchWaitReason,
  type FlowDispatch,
  type HeardAutopilotBoard,
  type GovernorHold,
  type KanbanBoard,
  type MainCheckOutcome,
  type MainFixStatus,
  type MainUnknownWhy,
  type ModelStrategy,
  type PermissionMode,
  type PoolMember,
  type PoolVerdict,
  type Settings,
  type TelemetryEventName,
  type TelemetryEventProps,
} from '@oide/protocol';
import { confirmOwed } from '../security/confirm.js';
import { cardFiles, foldPath, pickLeastOverlapping, type OverlapPick } from './card-files.js';
import { DispatchWaits, dispatchWaitReason, waitedMost, type WaitingCard } from './dispatch-waits.js';
import { AccountGovernor, accountKeyOf, codexUtilization } from './governor.js';
import { MAIN_FIX_GOAL } from './main-fix.js';

/**
 * Autopilot dispatch (ADR 0039): the board is the queue. With Autopilot on for a board (on this
 * machine only, never from board.json or `.oide/`), oIDE starts an agent for the next card a person
 * approved into the board's queue column whenever the governor allows it, one start per evaluation.
 *
 * Eligible: the board's project is open and trusted; the card is in the queue column, approved by a
 * person and unchanged since (ADR 0037), not blocked, and no live agent is linked to it.
 *
 * The governor (hard rule 6), every line required: a free running slot on this computer (Max running counts every
 * account and CLI together) and nobody queued for one; not rate-limited (plus a two minute margin after the reset); the tightest plan window under the
 * usage ceiling; at most one start per account per minute (or 10 s after the account's last Autopilot agent reached
 * `running`, when that comes first) and `startsPerDay` per board per local day;
 * fewer than `reviewWip` Autopilot agents waiting for the person; not paused. The account lines apply to each
 * member of the account pool (`agents.autopilot.pool`, ADR 0039 amendment 2026-12-09): a start goes to the member
 * the pick chooses among those that do not hold, and holds only when every member holds. Several boards take turns:
 * fewest live Autopilot agents first, then the board served longest ago (`lastServed`).
 *
 * Evaluation is event-driven (agent status changes, board changes, plan usage, settings) with a
 * 60 second safety net, never a tight loop. A start spends the card's approval first (under the
 * board's lock, only if the card still reads as the goal was built from), so a crash or a restart can
 * never start a second agent for the same approval.
 *
 * Fix main on its own (ADR 0039 amendment 2026-12-07): oIDE's fixer card for a project whose main fails a
 * check (`MainFixService`) is approved by the person's setting while it reads as oIDE wrote it. It starts
 * before every other card and despite the `main_failing` hold; Pause, the usage ceiling and the account lines
 * still apply, the daily cap and the review limit do not, and it is not counted in the starts of the day.
 *
 * Keep a slot free for work being verified (ADR 0039 amendment 2026-12-14): Autopilot's own line, like the pace. While
 * builders are idle with their gate checking and the reviewer is on, the gate's next turn (the reviewer, or the builder's
 * fix) needs a slot minutes from now; with Max running 3 or more, up to `gateReserve` of the free slots stay free for it
 * (`gate_reserve`). It only holds starts back, so Max running is never exceeded; the fixer of a failing main starts past it.
 *
 * Triage before dispatch (ADR 0057): with `agents.autopilot.triage` on, an approved card also needs the board's triage
 * agent's verdict `ready`. Autopilot starts that triage conversation (`ArtifactAgentService.triage`) for the approved
 * cards without one, or sends a live, idle one the next round, after 30 s of quiet so several approvals make one round.
 * It uses the plan, so it keeps Pause, the account lines and the pace, and starts on the Claude Code member of the
 * account pool the same pick chooses, but takes no running slot (artifact agents do not). A start or round that fails
 * waits 10 minutes per board (`triageProblem`), or for the person's Triage again.
 *
 * Cards that wait too long (autopilot.md): approved cards that have waited 4 hours are said on the board's status
 * (`longWait`) and in one warning per board and reason. It only tells: no card, approval or setting changes.
 */

/** Per-board state kept in oIDE's own database (ui_state): never in a repository. */
const Persisted = z.object({
  /** Boards with Autopilot on, on this machine. */
  boards: z.array(z.string().min(1).max(128)).max(500).default([]),
  /** Boards whose first switch-on the person confirmed in the dialog. */
  confirmed: z.array(z.string().min(1).max(128)).max(500).default([]),
  paused: z.boolean().default(false),
  /** Start times per board (pruned to the last two days), for the daily cap. */
  starts: z.record(z.string(), z.array(z.number()).max(500)).default({}),
  /** Last start per account, for the pace. */
  lastStart: z.record(z.string(), z.number()).default({}),
  /** Last Autopilot start per board (fixers too, never pruned), for taking turns between boards. */
  lastServed: z.record(z.string(), z.number()).default({}),
  /** The pool member (`poolMemberKey`) the last start went to: round robin's cursor. */
  lastPicked: z.string().max(200).optional(),
});
type Persisted = z.infer<typeof Persisted>;

export const AUTOPILOT_KV_KEY = 'autopilot:state';

export interface AutopilotKv {
  get<T>(key: string, schema?: z.ZodType<T>): T | undefined;
  set(key: string, value: unknown, now?: number): void;
}

/** The switches as they are now (`AutopilotService.switches`). */
export interface AutopilotSwitches {
  paused: boolean;
  /** Every board with Autopilot on, also while paused. */
  boards: Array<Pick<HeardAutopilotBoard, 'boardId' | 'title' | 'hold'> & { projectId?: string }>;
}

/** What the switch-on dialog shows. */
export interface AutopilotConfirmInfo {
  boardTitle: string;
  queueColumn: string;
  mode: PermissionMode;
  limits: Settings['agents']['autopilot'];
  maxRunning: number;
  /** With more than one CLI or account in the effective pool: the members in order, and how Autopilot picks. */
  pool?: { pick: Exclude<AutopilotPick, 'spawn_default'>; members: AutopilotNextAccount[] };
}

export interface AutopilotDeps {
  settings(): Pick<Settings, 'agents' | 'models' | 'accounts' | 'spawn'>;
  kv: AutopilotKv;
  /** Board artifacts (meta only). */
  boards(): Promise<ArtifactMeta[]>;
  metaOf(id: string): ArtifactMeta | undefined;
  readBoard(id: string): Promise<{ meta: ArtifactMeta; board: KanbanBoard }>;
  /** The approval states of the board's queue cards (ADR 0037), with the triage agent's verdict (ADR 0057). */
  approvals(id: string): Promise<Record<string, { at: number; state: 'approved' | 'changed'; triage?: { at: number; verdict?: 'ready' | 'needs_person' } }>>;
  /** Spend the card's approval; true only when it held and the card reads as `seen`. */
  consumeApproval(boardId: string, cardId: string, seen: string): Promise<boolean>;
  /** One board batch with author `oide`. */
  applyBoard(boardId: string, ops: BoardOp[]): Promise<void>;
  /** An open project: whether it is trusted. */
  project(id: string): { trusted: boolean } | undefined;
  /** Live agents (the Wall). */
  agents(): AgentSummary[];
  spec(id: string): AgentSpec | undefined;
  /** Agents holding a running slot on any account: Max running is one limit for the whole computer (supervisor.runningCount()). */
  runningCount(): number;
  /** Claude Code accounts' plan usage (AccountsService.snapshot()). */
  accounts(): AccountUsage[];
  /** The last rate-limit reset seen for an account key, even when it has passed. */
  rateLimitedUntil(account: string): number | undefined;
  /** Antigravity's CLI was found (Spawn picks it only then). */
  agyFound(): boolean;
  /** Codex's CLI was found (ADR 0040). */
  codexFound?(): boolean;
  /** What oIDE learned about another vendor's CLI (Codex: its plan usage windows, for least usage). */
  providerCli?(provider: AgentProvider): CliInfo | undefined;
  /**
   * A declared check the verification gate found failing on the project's main (BaseChecksService): its
   * name, and why when oIDE could not run it on main's tip twice in a row. Undefined while main passes, or
   * nobody looked.
   */
  mainFailing?(projectId: string): { check: string; unknown?: MainUnknownWhy } | undefined;
  /** Check main again (BaseChecksService.checkNow): `none` when nothing holds. */
  checkMain?(projectId: string): Promise<MainCheckOutcome>;
  /** Fix main on its own (MainFixService). */
  mainFix?: {
    /** The fixer card waiting on this board, approved by the setting, and the content it was approved as. */
    fixerFor(projectId: string, boardId: string): { cardId: string; hash: string; at: number } | undefined;
    /** Spend the setting's approval (one start). */
    spend(projectId: string, cardId: string): boolean;
    started(projectId: string, agent: AgentSummary): void;
    startFailed(projectId: string): void;
    status(projectId: string): MainFixStatus | undefined;
  };
  /**
   * The files a live agent changed against its base (`changedFiles` from `@oide/git`), for starting cards
   * that touch different files first. Empty when it has no worktree; omitted: only the cards' named files count.
   */
  changedFiles?(agent: AgentSummary): Promise<string[]>;
  /** What Spawn starts with for this project and CLI: the default mode and model strategy. */
  defaults(projectId: string, provider: AgentProvider): Promise<{ mode: PermissionMode; strategy: ModelStrategy }>;
  defaultTechniques(projectId: string): Promise<string[]>;
  /**
   * An agent of the project gets SpannerCG's `spannercg_explore` and the project's index can be queried
   * (ExtensionsService.codeIndexReady): its goal then asks for it. `extensions`: Autopilot's own list for the project,
   * undefined for every extension that is on. Omitted: never.
   */
  codeIndexReady?(projectId: string, extensions: readonly string[] | undefined): Promise<boolean>;
  spawn(spec: AgentSpecInput): Promise<AgentSummary[]>;
  /**
   * Autopilot triage (ADR 0057; ArtifactAgentService): start a board's triage conversation for a round of approved
   * cards on `account` (`busy` at the board's live-conversation cap), or send a live one its next round. `account()`:
   * the account key triage runs on without a pool to pick from (the project's default for Claude Code).
   */
  triage?: {
    account(projectId: string): Promise<string>;
    start(boardId: string, cardIds: readonly string[], account: string): Promise<{ status: 'started'; agentId: string } | { status: 'busy' }>;
    sendRound(agentId: string, cardIds: readonly string[]): Promise<void>;
    /** A triage conversation on the board's proposed cards (Start triage): never this board's live triage. */
    proposed?(agentId: string): boolean;
  };
  /** The first switch-on of a board: true when the person agreed. */
  confirmEnable(info: AutopilotConfirmInfo): Promise<boolean>;
  emit(status: AutopilotStatus): void;
  notify?(level: 'info' | 'warning', message: string, agentId?: string): void;
  /** Approved cards on the board have waited too long: a warning that opens the board. The first may come before the window has loaded. */
  notifyLongWait?(message: string, boardId: string): void;
  track?<K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>): void;
  log?(message: string, detail?: unknown): void;
  /** The debug log (why a card was passed over). */
  debug?(message: string, detail?: unknown): void;
  /** An agent started on a card, with the time the person approved it and why it waited since: a flow moment (local only, never sent). */
  onStarted?(agentId: string, boardId: string, cardId: string, approvedAt: number | undefined, waits: FlowDispatch | undefined): void;
  now?(): number;
  /** Timers (tests use fake ones). Default: Node's, unref'd. */
  timers?: AutopilotTimers;
  /** The account lines of the governor, shared with Schedules (main passes one instance). Default: its own. */
  governor?: AccountGovernor;
}

export interface AutopilotTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(t: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(t: unknown): void;
}

const NODE_TIMERS: AutopilotTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
  setInterval: (fn, ms) => setInterval(fn, ms).unref(),
  clearInterval: (t) => clearInterval(t as NodeJS.Timeout),
};

export class AutopilotError extends Error {
  constructor(
    message: string,
    readonly code: 'forbidden' | 'invalid_input' | 'not_found',
  ) {
    super(message);
    this.name = 'AutopilotError';
  }
}

const RANK: Record<PermissionMode, number> = { plan: 0, default: 1, acceptEdits: 2, auto: 3, bypassPermissions: 4 };
/** Gate states that are still oIDE's work, not the person's (ADR 0036). */
const GATE_BUSY = new Set(['checking', 'reviewing', 'fixing']);
const WORKING = new Set(['queued', 'starting', 'running']);
/**
 * States an agent reaches only after it ran: its worktree, setup and CLI were up, so the start worked (the pace may
 * end early). `stopped` is not one (a person may stop it during setup); `error` keeps the full minute.
 */
const RAN = new Set(['running', 'needs-permission', 'has-question', 'turn-ended', 'waiting-on-job', 'ready-for-review', 'paused', 'rate-limited', 'done']);
/** Agents whose work no longer competes for files (merged, or stopped for good). */
const ENDED = new Set(['done', 'stopped']);
/** Statuses that hold or wait for a running slot: a builder in one of them is not idle. */
const IN_TURN = new Set(['queued', 'starting', 'running', 'needs-permission']);
/**
 * A triage conversation on a turn (or waiting for the person, or held): a new round waits for its next one. A restored
 * conversation (`stopped` after a restart) is idle.
 */
const TRIAGE_ON_TURN = new Set(['queued', 'starting', 'running', 'needs-permission', 'has-question', 'rate-limited', 'paused']);
/** A round sent to a conversation that never went on a turn within this long counts as ended (no verdict). */
export const TRIAGE_ROUND_STALL_MS = 2 * 60_000;
/** A builder that waits longer than this on a command it left running counts as waiting for the person. */
export const JOB_WAIT_MAX_MS = 60 * 60_000;
/** Below this Max running, the gate reserve keeps nothing free (one builder fewer would be too many). */
export const GATE_RESERVE_MIN_RUNNING = 3;

/**
 * A builder whose gate needs an agent turn that is not live yet: it takes a running slot, its own turn ended, and
 * - `checking`: its checks run (or wait for a slot to run), and no reviewer of it is on the Wall yet (with Review while
 *   the checks wait, the reviewer starts early and already has its slot or waits for one);
 * - `reviewing`: the gate asked for the reviewer, and ReviewerService is still preparing it (a commit, the evidence,
 *   design renders, the CLI) before it spawns: the slot stays kept until the reviewer is on the Wall;
 * - `fixing`: the gate sent the failures back and the builder's fix turn has not resumed yet (still `ready-for-review`).
 * A gate waiting for a machine retry or for a person to accept the checks list needs no turn soon. `reviewed`: the
 * builders that have a reviewer on the Wall that has not ended (`reviewOf`), queued or running.
 */
export function awaitsGateTurn(a: AgentSummary, spec: AgentSpec | undefined, reviewed: ReadonlySet<string>): boolean {
  if (a.reviewOf || a.archived || ENDED.has(a.status) || IN_TURN.has(a.status)) return false;
  if (!takesRunningSlot(spec ?? a)) return false;
  const v = a.verification;
  if (!v || v.retry) return false;
  switch (v.state) {
    case 'checking':
      return !reviewed.has(a.id) && !(a.checksRun?.state === 'queued' && a.checksRun.waiting === 'accept');
    case 'reviewing':
      return !reviewed.has(a.id);
    case 'fixing':
      return a.status === 'ready-for-review';
    default:
      return false;
  }
}

/** The builders with a reviewer on the Wall that has not ended: its gate's turn has its slot, or waits for one. */
export function reviewedBuilders(agents: readonly AgentSummary[]): Set<string> {
  return new Set(agents.flatMap((r) => (r.reviewOf && !r.archived && !ENDED.has(r.status) ? [r.reviewOf] : [])));
}

/**
 * What an Autopilot agent that waits for the person waits for (undefined: it does not wait for them): ready for review and not Verified, a failed gate, a
 * question, a permission, or an error (as the Wall's "Needs you" counts it), or a turn that ended without a
 * submit or a question (not in Needs you, but someone has to look at it). An error counts so that a
 * broken setup (an expired sign-in) cannot use up the queue one start a minute. Work whose checks fail on
 * main too (`base-failing`) waits for main, not for a person (main failing holds starts on its own). One that waits on a
 * command it left running does so only after `JOB_WAIT_MAX_MS`: a dev server never ends, and nobody else would notice.
 */
export function personWaitOf(a: AgentSummary, now = Date.now()): AutopilotPersonWait | undefined {
  const v = a.verification?.state;
  // Over its budget per card: paused after its turn, waiting for the person's Continue.
  if (isOverBudget(a)) return 'budget';
  if (a.status === 'needs-permission') return 'permission';
  if (a.status === 'has-question') return 'question';
  if (a.status === 'turn-ended') return 'turn_ended';
  if (a.status === 'error') return 'error';
  if (a.status === 'waiting-on-job' && a.jobWaitSince !== undefined && now - a.jobWaitSince > JOB_WAIT_MAX_MS) return 'job';
  if (v === 'failed') return 'gate_failed';
  if (v === 'needs-person') return 'needs_person';
  if (v === 'checks-missing') return 'checks_missing';
  if (v === 'base-failing') return undefined;
  // Its check run waits until a person accepts the project's changed list (verification.md › A changed list).
  if (a.checksRun?.state === 'queued' && a.checksRun.waiting === 'accept') return 'checks_list';
  return a.status === 'ready-for-review' && v !== 'verified' && !(v && GATE_BUSY.has(v)) ? 'review' : undefined;
}

/** Whether an Autopilot agent counts toward the review limit (`personWaitOf`). */
export function waitsForPerson(a: AgentSummary, now = Date.now()): boolean {
  return personWaitOf(a, now) !== undefined;
}

/**
 * A blocked card nobody will unblock: none of its open blockers has a live agent or is itself an approved queue card
 * (`approved`: Autopilot starts that one, or it is the one that waits).
 */
function isStuck(board: KanbanBoard, card: BoardCard, hasAgent: (c: BoardCard) => boolean, approved: (c: BoardCard) => boolean): boolean {
  const { done, queue } = resolveRoles(board);
  const open = blockersOf(board, card).filter((b) => !done.includes(b.column));
  return open.length > 0 && !open.some((b) => hasAgent(b) || (b.column === queue && approved(b)));
}

/** The start of the local day of `now`. */
function dayStart(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * A queue card's priority rank on this board: by the board's select named Priority (P0 first; `P<n>`
 * names by number, other names in the property's option order; cards without one last).
 */
export function priorityRank(board: KanbanBoard): (card: BoardCard) => number {
  const prop = board.properties.find((p) => p.type === 'select' && p.name.trim().toLowerCase() === 'priority');
  const opts = prop?.options ?? [];
  const numeric = opts.length > 0 && opts.every((o) => /^p\d+$/i.test(o.name.trim()));
  return (c) => {
    if (!prop) return 0;
    const v = c.props[prop.id];
    const i = typeof v === 'string' ? opts.findIndex((o) => o.id === v) : -1;
    if (i < 0) return Number.MAX_SAFE_INTEGER;
    return numeric ? Number(opts[i]!.name.trim().slice(1)) : i;
  };
}

/** Queue cards in start order: by priority (`priorityRank`), then column position. */
export function orderQueue(board: KanbanBoard, cards: readonly BoardCard[]): BoardCard[] {
  const rankOf = priorityRank(board);
  const pos = new Map(board.cards.map((c, i) => [c.id, i]));
  return [...cards].sort((a, b) => rankOf(a) - rankOf(b) || (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
}

/** The effective pool (`poolMembers`) and how Autopilot picks from it. */
interface Pool {
  members: PoolMember[];
  pick: AutopilotPick;
  /** The settings name a pick (an older settings file, or a test's, may not): telemetry sends it only then. */
  configured: boolean;
}

/** One Claude Code account to check on its own: nothing to pick. */
function oneAccount(account: string): Pool {
  return { members: [{ provider: 'claude', account }], pick: 'spawn_default', configured: false };
}

/** The member the next start would use, or the hold of the whole pool. */
/** The account lines' hold, with what the board says about it (`AutopilotBoardStatus`). */
interface AccountHold {
  reason: GovernorHold;
  usage?: number;
  holdUntil?: number;
  signedOut?: AutopilotSignedOut;
}

function applyAccountHold(status: AutopilotBoardStatus, { reason, ...more }: AccountHold): void {
  status.holding = reason;
  Object.assign(status, more);
}

type AccountChoice = { pool: Pool } & ({ member: PoolMember; hold?: undefined } | { member?: undefined; hold: AccountHold });

interface BoardEval {
  meta: ArtifactMeta;
  board?: KanbanBoard;
  status: AutopilotBoardStatus;
  /** Eligible cards in start order. */
  eligible: BoardCard[];
  /** When a person approved each eligible card (for the flow numbers). */
  approvedAt?: Record<string, number>;
  /** The fixer card of a failing main, eligible on the person's setting: first in `eligible`. */
  fixer?: string;
  /** With triage on: the approved cards that wait for a verdict (or a new one), in start order. */
  toTriage?: BoardCard[];
  /** With triage on: the verdict of each approved queue card that has one. */
  verdicts?: Map<string, 'ready' | 'needs_person'>;
  /** Every approved queue card, for the wait ledger (dispatch-waits.ts); a fixer's card is not one. */
  waits?: Map<string, WaitingCard>;
  /** The account line that held this pass's triage, whatever the board itself holds on. */
  triageHold?: DispatchWaitReason;
}

/** Autopilot's triage of one board, in memory (verdicts live in the approval record, so they survive a restart). */
interface BoardTriage {
  /** The round in flight: the conversation, its cards, when it was sent, and whether it was seen on a turn since. */
  round?: { agentId: string; cardIds: string[]; at: number; seenOnTurn: boolean };
  problem?: AutopilotTriageProblem;
  retryAt?: number;
  /** Card id → when Autopilot first saw it wait for triage (new approvals coalesce for 30 s). */
  seen: Map<string, number>;
  /** `needs_person` cards: the verdict's time and the card's content then; a person's edit since sends it to triage again. */
  sentBack: Map<string, { at: number; hash: string }>;
}

export class AutopilotService {
  private state: Persisted;
  private evaluating: Promise<void> | undefined;
  private again = false;
  private pokeTimer: unknown;
  private tick: unknown;
  /** A wake-up at the end of the pace or of a rate-limit margin (so the next start needs no event). */
  private wake: { at: number; timer: unknown } | undefined;
  private evaluated = false;
  private disposed = false;
  private lastEmitted = '';
  private last: AutopilotStatus = { paused: false, boards: [] };
  /**
   * The agent of the last start per account, and when an evaluation first saw it past `starting` (`RAN`): the pace
   * ends 10 s after that. In memory only, so after a restart (or a spawn that failed) the full minute holds.
   */
  private readonly lastAgent = new Map<string, { id: string; ranAt?: number }>();
  /** The hold reason last sent to telemetry, per board (a hold is sent once per change). */
  private trackedHold = new Map<string, AutopilotHoldReason | undefined>();
  private readonly timers: AutopilotTimers;
  private readonly governor: AccountGovernor;
  private readonly triages = new Map<string, BoardTriage>();
  private readonly waits: DispatchWaits;
  /** The reasons each board's long wait was warned about since it last had none. In memory: a restart warns again. */
  private readonly longWarned = new Map<string, Set<DispatchWaitReason>>();

  constructor(private readonly d: AutopilotDeps) {
    this.state = d.kv.get(AUTOPILOT_KV_KEY, Persisted) ?? Persisted.parse({});
    this.timers = d.timers ?? NODE_TIMERS;
    this.governor = d.governor ?? new AccountGovernor(d);
    this.waits = new DispatchWaits(d.kv);
  }

  private get now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** Start the 60 second safety net and evaluate once. */
  start(): void {
    if (this.tick !== undefined || this.disposed) return;
    this.tick = this.timers.setInterval(() => void this.evaluate(), AUTOPILOT_TICK_MS);
    this.poke();
  }

  dispose(): void {
    this.disposed = true;
    if (this.tick !== undefined) this.timers.clearInterval(this.tick);
    if (this.pokeTimer !== undefined) this.timers.clearTimeout(this.pokeTimer);
    if (this.wake) this.timers.clearTimeout(this.wake.timer);
    this.tick = undefined;
    this.pokeTimer = undefined;
    this.wake = undefined;
  }

  /** Something changed: evaluate soon (coalesced, so a burst of events is one evaluation). */
  poke(): void {
    if (this.disposed || this.pokeTimer !== undefined) return;
    this.pokeTimer = this.timers.setTimeout(() => {
      this.pokeTimer = undefined;
      void this.evaluate();
    }, 250);
  }

  /** Evaluate again at `at` (the earliest one asked for wins); the 60 s tick stays the floor. */
  private wakeAt(at: number): void {
    if (this.disposed) return;
    const ms = at - this.now;
    if (ms <= 0 || ms > AUTOPILOT_TICK_MS * 5) return;
    if (this.wake && this.wake.at <= at) return;
    if (this.wake) this.timers.clearTimeout(this.wake.timer);
    const timer = this.timers.setTimeout(() => {
      this.wake = undefined;
      void this.evaluate();
    }, ms + 50);
    this.wake = { at, timer };
  }

  /** Whether a board's change matters (it has Autopilot on). */
  watches(boardId: string): boolean {
    return this.state.boards.includes(boardId);
  }

  /** Any board has Autopilot on. */
  get active(): boolean {
    return this.state.boards.length > 0;
  }

  get paused(): boolean {
    return this.state.paused;
  }

  private save(): void {
    this.d.kv.set(AUTOPILOT_KV_KEY, this.state, this.now);
  }

  /** The last evaluated state, plus `boardId` (evaluated now when it is not on). */
  async status(boardId?: string, fresh = false): Promise<AutopilotStatus> {
    // A plain read never starts anything: before the first evaluation it looks without dispatching.
    if (fresh) await this.evaluate();
    else if (!this.evaluated) await this.evaluateOnce(false).catch((err: unknown) => this.d.log?.('autopilot status failed', err));
    const out = this.current();
    if (!boardId || out.boards.some((b) => b.boardId === boardId)) return out;
    const meta = this.d.metaOf(boardId);
    if (!meta || meta.kind !== 'board') return out;
    const ev = await this.evalBoard(meta, this.state.boards.includes(boardId));
    return { ...out, boards: [...out.boards, ev.status] };
  }

  /** The last evaluated state of every board with Autopilot on, without looking again (no boards before the first evaluation). */
  current(): AutopilotStatus {
    // The switch and Pause as they are now (an evaluation still in flight may predate them).
    const on = new Set(this.state.boards);
    return { paused: this.state.paused, boards: this.last.boards.filter((b) => on.has(b.boardId)).map((b) => ({ ...b, enabled: true })) };
  }

  /**
   * On, off and paused as saved now, without looking at any board: also right before the first evaluation, when
   * `current()` lists none. A board's hold is the last evaluation's, so it is unset until there was one.
   */
  switches(): AutopilotSwitches {
    const { paused } = this.state;
    const last = new Map(this.last.boards.map((b) => [b.boardId, b]));
    return {
      paused,
      boards: this.state.boards.map((boardId) => {
        const meta = this.d.metaOf(boardId);
        const seen = last.get(boardId);
        const title = (meta?.title ?? seen?.title)?.trim().slice(0, 200);
        const projectId = meta?.projectId ?? seen?.projectId;
        // `paused` is the switch above: an evaluation from before Resume may still say it.
        const reason = seen?.holding === 'paused' ? undefined : seen?.holding;
        return {
          boardId,
          ...(title ? { title } : {}),
          ...(projectId ? { projectId } : {}),
          ...(reason
            ? {
                hold: {
                  reason,
                  ...(reason === 'main_failing' && seen?.mainFailing ? { mainFailing: seen.mainFailing } : {}),
                  ...(reason === 'usage_ceiling' ? { usageCeiling: this.d.settings().agents.autopilot.usageCeiling } : {}),
                  ...(seen?.poolSize ? { pool: seen.poolSize } : {}),
                  ...(reason === 'signed_out' && seen?.signedOut ? { signedOut: seen.signedOut.provider } : {}),
                  ...(reason === 'review_wip' && seen?.waitingForYou ? { waiting: { count: seen.waitingForYou.count, limit: seen.waitingForYou.limit } } : {}),
                },
              }
            : {}),
        };
      }),
    };
  }

  /** The board, its project and its queue column, when Autopilot can be switched on for it; throws why not. */
  private async canSwitchOn(boardId: string) {
    const meta = this.d.metaOf(boardId);
    if (!meta || meta.kind !== 'board') throw new AutopilotError('Autopilot runs on kanban boards only.', 'invalid_input');
    const project = meta.projectId ? this.d.project(meta.projectId) : undefined;
    if (!meta.projectId || !project) throw new AutopilotError('Autopilot needs a board of an open project: agents work in that project.', 'invalid_input');
    if (!project.trusted) throw new AutopilotError('Autopilot runs only on boards of trusted projects. Trust the project first.', 'forbidden');
    const { board } = await this.d.readBoard(boardId);
    const queue = resolveRoles(board).queue;
    const queueColumn = board.columns.find((c) => c.id === queue);
    if (!queueColumn) throw new AutopilotError('This board has no queue column: choose one in Board settings > Columns first.', 'invalid_input');
    return { meta, projectId: meta.projectId, queueColumn };
  }

  /** `setEnabled` opens its question for this board (the first time it is switched on). Throws when it cannot be. */
  async setEnabledAsks(boardId: string, enabled: boolean): Promise<boolean> {
    if (!enabled || this.state.boards.includes(boardId) || this.state.confirmed.includes(boardId)) return false;
    await this.canSwitchOn(boardId);
    return true;
  }

  /**
   * Switch a board on or off (the user's path only: IPC `autopilot.setEnabled`). On needs a board
   * of an open, trusted project with a queue column, and the person's yes the first time.
   */
  async setEnabled(boardId: string, enabled: boolean): Promise<AutopilotStatus> {
    const was = this.state.boards.includes(boardId);
    if (!enabled) {
      if (was) {
        this.state.boards = this.state.boards.filter((b) => b !== boardId);
        this.save();
        this.waits.switchedOff(boardId, this.now);
        this.longWarned.delete(boardId);
        this.d.track?.('autopilot_toggled', { enabled: false });
      }
      return this.status(boardId, true);
    }
    if (was) return this.status(boardId, true);
    const { meta, projectId, queueColumn } = await this.canSwitchOn(boardId);
    if (!this.state.confirmed.includes(boardId) || confirmOwed()) {
      const s = this.d.settings();
      const pool = this.pool();
      const { mode } = await this.startPlan(projectId, pool.members[0]!);
      const members = pool.members.map((m) => ({ provider: m.provider, label: poolMemberLabel(s.accounts, m) }));
      const ok = await this.d.confirmEnable({
        boardTitle: meta.title,
        queueColumn: queueColumn.name,
        mode,
        limits: s.agents.autopilot,
        maxRunning: s.agents.maxRunning,
        ...(members.length > 1 && pool.pick !== 'spawn_default' ? { pool: { pick: pool.pick, members } } : {}),
      });
      if (!ok) throw new AutopilotError('Autopilot was not switched on.', 'forbidden');
      this.state.confirmed = [...this.state.confirmed.filter((b) => b !== boardId), boardId].slice(-500);
    }
    // Re-read: the dialog may have stayed open while something changed.
    if (!this.state.boards.includes(boardId)) {
      this.state.boards = [...this.state.boards, boardId].slice(-500);
      this.waits.switchedOn(boardId, this.now);
    }
    this.save();
    this.d.track?.('autopilot_toggled', { enabled: true });
    return this.status(boardId, true);
  }

  async setPaused(paused: boolean): Promise<AutopilotStatus> {
    if (this.state.paused !== paused) {
      this.state.paused = paused;
      this.save();
    }
    return this.status(undefined, true);
  }

  /**
   * Check main again for a board's project (the hold's action): run the hold's checks on main's tip now,
   * then evaluate at once (a hold that ended starts the next card), and say what they said.
   */
  async checkMain(boardId: string): Promise<{ status: AutopilotStatus; outcome: MainCheckOutcome }> {
    const meta = this.d.metaOf(boardId);
    if (!meta || meta.kind !== 'board' || !meta.projectId) throw new AutopilotError('Autopilot runs on boards of an open project only.', 'invalid_input');
    const project = this.d.project(meta.projectId);
    if (!project?.trusted) throw new AutopilotError('Autopilot runs only on boards of trusted projects. Trust the project first.', 'forbidden');
    const outcome = this.d.checkMain ? await this.d.checkMain(meta.projectId) : ({ state: 'none' } as const);
    this.d.track?.('autopilot_main_hold', { kind: 'check_again', outcome: outcome.state });
    return { status: await this.status(boardId, true), outcome };
  }

  /** A board is gone (deleted): forget it. */
  forget(boardId: string): void {
    this.waits.forget(boardId, this.now);
    this.longWarned.delete(boardId);
    if (!this.state.boards.includes(boardId) && !this.state.confirmed.includes(boardId) && !this.state.starts[boardId]) return;
    this.state.boards = this.state.boards.filter((b) => b !== boardId);
    this.state.confirmed = this.state.confirmed.filter((b) => b !== boardId);
    delete this.state.starts[boardId];
    delete this.state.lastServed[boardId];
    this.triages.delete(boardId);
    this.save();
    this.poke();
  }

  /**
   * Triage again (the person's button on a triage problem): forget the problem and its 10 minute wait, and evaluate at
   * once. The coalescing wait is skipped too: the person asked now.
   */
  async triageAgain(boardId: string): Promise<AutopilotStatus> {
    const meta = this.d.metaOf(boardId);
    if (!meta || meta.kind !== 'board') throw new AutopilotError('Autopilot runs on kanban boards only.', 'invalid_input');
    const t = this.triages.get(boardId);
    if (t) {
      t.problem = undefined;
      t.retryAt = undefined;
      for (const id of t.seen.keys()) t.seen.set(id, -Infinity);
    }
    return this.status(boardId, true);
  }

  /** Triage gates dispatch (ADR 0057): the setting is on and main can start triage conversations. */
  private triageOn(): boolean {
    return this.d.settings().agents.autopilot.triage === true && !!this.d.triage;
  }

  private triageOf(boardId: string): BoardTriage {
    let t = this.triages.get(boardId);
    if (!t) this.triages.set(boardId, (t = { seen: new Map(), sentBack: new Map() }));
    return t;
  }

  /** The board's live triage conversation: the newest triage agent of the board that is not archived. */
  private liveTriage(boardId: string): AgentSummary | undefined {
    return this.d
      .agents()
      .filter((a) => a.boardTriage && a.artifactId === boardId && !a.archived && !this.d.triage?.proposed?.(a.id))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  /** The status lines of a board's triage: its live conversation, and the last problem with when it is tried again. */
  private triageStatus(boardId: string, status: AutopilotBoardStatus): void {
    const live = this.liveTriage(boardId);
    const t = this.triages.get(boardId);
    if (live) status.triageAgentId = live.id;
    else delete status.triageAgentId;
    if (t?.problem) {
      status.triageProblem = t.problem;
      if (t.retryAt !== undefined) status.triageRetryAt = Math.max(0, Math.round(t.retryAt));
    } else {
      delete status.triageProblem;
      delete status.triageRetryAt;
    }
  }

  /**
   * The CLI and account of a pool member, the mode Spawn starts that CLI with for the project (capped at Auto,
   * never Bypass) and the model: the project's own choice for Autopilot's builders (`agents.autopilot.models`,
   * `autopilotStrategyFor`), else what Spawn starts with. Triage does not come through here.
   */
  private async startPlan(projectId: string, member: PoolMember): Promise<{ provider: AgentProvider; account: string; accountId?: string; mode: PermissionMode; strategy: ModelStrategy }> {
    const { provider } = member;
    const defaults = await this.d.defaults(projectId, provider);
    const mode: PermissionMode = RANK[defaults.mode] > RANK.auto ? 'auto' : defaults.mode;
    const strategy = autopilotStrategyFor(this.d.settings(), projectId, provider) ?? defaults.strategy;
    const account = poolMemberAccount(member);
    // Antigravity and Codex have one sign-in each: its account is the CLI itself (ADR 0030, ADR 0040).
    if (provider !== 'claude') return { provider, account, mode, strategy };
    return { provider, account, ...(account !== DEFAULT_ACCOUNT ? { accountId: account } : {}), mode, strategy };
  }

  /**
   * The effective pool (no project needed: the CLIs and accounts are global). Spawn's default member alone with
   * `pick: 'spawn_default'`, no pool, or no member left (`poolMembers`). `codex`: Codex may be a member (not while it is
   * signed out, so another member starts instead).
   */
  private pool(codex = this.d.codexFound?.() ?? false): Pool {
    const s = this.d.settings();
    const raw = s.agents.autopilot.pick as AutopilotPick | undefined;
    const pick: AutopilotPick = raw ?? 'spawn_default';
    const members = poolMembers(
      { accounts: s.accounts, spawn: s.spawn, agents: { autopilot: { pool: s.agents.autopilot.pool, pick } } },
      { antigravity: this.d.agyFound(), codex },
    );
    return { members, pick, configured: raw !== undefined };
  }

  private startsToday(boardId: string): number {
    const from = dayStart(this.now);
    return (this.state.starts[boardId] ?? []).filter((t) => t >= from).length;
  }

  /**
   * The pool a new triage conversation picks from: the pool's Claude Code members (triage runs on Claude Code only).
   * The project's default account alone with `spawn_default`, no Claude Code member, or a "Your models" lead
   * (`custom:…`: it has no Claude plan, so no account to pick). For round robin the members come in turn order after
   * `lastPicked`, which may be a Codex or Antigravity member that is not in the result.
   */
  private async triagePool(projectId: string, account: (projectId: string) => Promise<string>): Promise<Pool> {
    const pool = this.pool();
    const last = pool.pick === 'round_robin' ? pool.members.findIndex((m) => poolMemberKey(m) === this.state.lastPicked) : -1;
    const members = [...pool.members.slice(last + 1), ...pool.members.slice(0, last + 1)].filter((m) => m.provider === 'claude');
    if (pool.pick !== 'spawn_default' && members.length) {
      const { strategy } = await this.d.defaults(projectId, 'claude');
      if (!strategy.lead.model.startsWith('custom:')) return { ...pool, members };
    }
    return oneAccount(await account(projectId));
  }

  /**
   * The account lines (the same for every board): for each pool member the governor's lines plus Autopilot's
   * pace, then the pick (`chooseAccount`) among the members that do not hold. The member to start on, or the
   * one hold of the whole pool when every member holds. Builders and triage both start through this. A triage
   * start takes no running slot (ADR 0017), so the governor's `no_slot` does not hold it: for `triage`, a
   * `no_slot` hold is only ever the pace.
   */
  private chooseMember(pool: Pool, start: 'builder' | 'triage'): AccountChoice {
    const now = this.now;
    const verdicts: Record<string, PoolVerdict> = {};
    const usage: Record<string, number | undefined> = {};
    const tokensToday: Record<string, number | undefined> = {};
    const accounts = pool.pick === 'least_usage' ? this.d.accounts() : [];
    for (const m of pool.members) {
      const key = poolMemberKey(m);
      const account = poolMemberAccount(m);
      // The shared lines (governor.ts): rate limit, signed out, usage ceiling, a free slot on this computer and nobody queued.
      const v = this.governor.check(account, m.provider, now);
      if (v.retryAt !== undefined) this.wakeAt(v.retryAt);
      // The governor checks the slot last, so its `no_slot` means that no account line holds.
      if (v.hold && !(start === 'triage' && v.hold === 'no_slot')) verdicts[key] = v;
      else {
        // Autopilot's own: the pace (one start per account per minute, or 10 s after its last agent ran).
        const last = this.state.lastStart[account];
        const end = last === undefined ? undefined : this.paceEnd(account, last);
        if (last !== undefined && end !== undefined && now < end && now >= last) {
          this.wakeAt(end);
          verdicts[key] = { hold: 'no_slot', retryAt: end };
        }
      }
      if (pool.pick !== 'least_usage') continue;
      // Least usage: Claude Code's tightest plan window, Codex's usage windows; Antigravity reports none.
      if (m.provider === 'claude') {
        const u = accounts.find((a) => a.accountId === account);
        usage[key] = u ? tightestWindow(u.windows, now)?.utilization : undefined;
        tokensToday[key] = u?.tokensToday;
      } else if (m.provider === 'codex') usage[key] = codexUtilization(this.d.providerCli?.('codex'), now);
    }
    const c = chooseAccount({ members: pool.members, pick: pool.pick, verdicts, usage, tokensToday, lastPicked: this.state.lastPicked });
    if (c.member) return { pool, member: c.member };
    const { hold: reason, usage: used, retryAt } = c;
    // Said only of the holds a reset ends: a slot frees up when an agent finishes, whatever another member waits for.
    const until = reason === 'rate_limited' || reason === 'usage_ceiling' ? retryAt : undefined;
    const signedOut = reason === 'signed_out' ? this.signedOut(pool, start) : undefined;
    return {
      pool,
      hold: {
        reason,
        ...(used !== undefined ? { usage: used } : {}),
        ...(until !== undefined ? { holdUntil: Math.ceil(until / 60_000) * 60_000 } : {}),
        ...(signedOut ? { signedOut } : {}),
      },
    };
  }

  /**
   * The CLI and account a `signed_out` hold names: the first signed-out member. A builder's pool leaves a signed-out Codex
   * out (`codexFound`) and may have fallen back to Claude Code because of it, so Codex counts here as the person chose it.
   */
  private signedOut(pool: Pool, start: 'builder' | 'triage'): AutopilotSignedOut | undefined {
    const members = start === 'builder' && this.d.providerCli?.('codex')?.found ? this.pool(true).members : pool.members;
    const m = members.find((x) => this.governor.check(poolMemberAccount(x), x.provider, this.now).hold === 'signed_out');
    if (!m) return undefined;
    return { provider: m.provider, label: poolMemberLabel(this.d.settings().accounts, m), ...(m.provider === 'claude' ? { account: poolMemberAccount(m) } : {}) };
  }

  /**
   * Note when the last Autopilot agent of each account first ran (`RAN`), or forget it when it ended in `error`
   * (the full minute holds then). Called on every evaluation, which an agent's status change triggers.
   */
  private notePace(): void {
    if (this.lastAgent.size === 0) return;
    const now = this.now;
    const agents = this.d.agents();
    for (const [account, la] of this.lastAgent) {
      const a = agents.find((x) => x.id === la.id);
      if (a?.status === 'error') this.lastAgent.delete(account);
      else if (la.ranAt === undefined && a && RAN.has(a.status)) la.ranAt = now;
    }
  }

  /** When the pace of an account ends: a minute after its last start, or 10 s after that agent ran when sooner. */
  private paceEnd(account: string, last: number): number {
    const ranAt = this.lastAgent.get(account)?.ranAt;
    const full = last + AUTOPILOT_PACE_MS;
    return ranAt === undefined ? full : Math.min(full, ranAt + AUTOPILOT_PACE_RUNNING_MS);
  }

  /** What `autopilot_start` and a started `autopilot_triage` say about the pool: the pick and its size bucket (never which members). */
  private poolProps(pool: Pool | undefined): { pick?: AutopilotPick; pool?: ReturnType<typeof poolBucket> } {
    return pool?.configured ? { pick: pool.pick, pool: poolBucket(pool.members.length) } : {};
  }

  /**
   * The running slots Autopilot keeps free for work being verified: `min(gateReserve, builders awaiting a gate turn)`,
   * only while the reviewer is on and Max running is 3 or more. 0: the line does not apply.
   */
  private gateReserve(): number {
    const s = this.d.settings();
    const want = s.agents.autopilot.gateReserve ?? 1;
    if (want <= 0 || s.agents.verification?.reviewer !== true || s.agents.maxRunning < GATE_RESERVE_MIN_RUNNING) return 0;
    const live = this.d.agents();
    const reviewed = reviewedBuilders(live);
    let n = 0;
    for (const a of live) if (awaitsGateTurn(a, this.d.spec(a.id), reviewed)) n++;
    return Math.min(want, n);
  }

  /** Whether a live agent is linked to a card of the board, or Autopilot started one for it (a link batch that failed). */
  private hasAgent(boardId: string): (c: BoardCard) => boolean {
    const live = this.d.agents();
    const liveIds = new Set(live.map((a) => a.id));
    const autopilotCards = new Set(live.flatMap((a) => {
      const m = this.d.spec(a.id)?.autopilot;
      return m?.boardId === boardId ? [m.cardId] : [];
    }));
    return (c) => c.agents.some((id) => liveIds.has(id)) || autopilotCards.has(c.id);
  }

  /** The board's status (without the governor's global lines) and its eligible cards in order. */
  private async evalBoard(meta: ArtifactMeta, enabled: boolean): Promise<BoardEval> {
    const base: AutopilotBoardStatus = {
      boardId: meta.id,
      title: meta.title.slice(0, 200),
      ...(meta.projectId ? { projectId: meta.projectId } : {}),
      enabled,
      eligible: 0,
      waiting: 0,
      unapproved: 0,
      running: 0,
      startsToday: this.startsToday(meta.id),
    };
    const live = this.d.agents();
    base.running = live.filter((a) => this.d.spec(a.id)?.autopilot?.boardId === meta.id && WORKING.has(a.status)).length;
    const project = meta.projectId ? this.d.project(meta.projectId) : undefined;
    let board: KanbanBoard;
    let approvals: Record<string, { at?: number; state: 'approved' | 'changed'; triage?: { at: number; verdict?: 'ready' | 'needs_person' } }>;
    try {
      ({ board } = await this.d.readBoard(meta.id));
      approvals = await this.d.approvals(meta.id);
    } catch (err) {
      this.d.log?.('autopilot: board could not be read', err);
      return { meta, status: { ...base, holding: 'nothing_eligible' }, eligible: [] };
    }
    const queue = resolveRoles(board).queue;
    const queueName = board.columns.find((c) => c.id === queue)?.name;
    if (queueName) base.queueName = queueName.slice(0, 200);
    const inQueue = queue ? board.cards.filter((c) => c.column === queue) : [];
    const hasAgent = this.hasAgent(meta.id);
    const eligible: BoardCard[] = [];
    let unapproved = 0;
    let blocked = 0;
    let withAgent = 0;
    // Triage before dispatch (ADR 0057): approved cards wait for the triage agent's verdict `ready`.
    const triageOn = this.triageOn();
    const toTriage: BoardCard[] = [];
    const verdicts = new Map<string, 'ready' | 'needs_person'>();
    let needsPerson = 0;
    const waits = new Map<string, WaitingCard>();
    // Fix main on its own: oIDE's fixer card, approved by the setting while it reads as oIDE wrote it.
    const fix = project?.trusted && meta.projectId ? this.d.mainFix?.fixerFor(meta.projectId, meta.id) : undefined;
    let fixer: BoardCard | undefined;
    for (const c of inQueue) {
      const busy = hasAgent(c);
      if (fix && c.id === fix.cardId && cardContentHash(c) === fix.hash) {
        if (isBlocked(board, c)) blocked++;
        else if (busy) withAgent++;
        else fixer = c;
        continue;
      }
      const approved = approvals[c.id]?.state === 'approved';
      if (!approved) {
        unapproved++;
        continue;
      }
      // The wait ledger asks for the blockers first, whatever triage said.
      const at = approvals[c.id]?.at;
      const wait: WaitingCard = { approvedAt: at ?? 0, blocked: isBlocked(board, c), busy };
      if (wait.blocked) wait.stuck = isStuck(board, c, hasAgent, (b) => approvals[b.id]?.state === 'approved' || b.id === fix?.cardId);
      if (at !== undefined) waits.set(c.id, wait);
      if (triageOn && !busy) {
        const triage = approvals[c.id]?.triage;
        if (triage?.verdict) verdicts.set(c.id, triage.verdict);
        if (triage?.verdict !== 'ready') {
          // Sent back to the person: it waits, until the person edits it (a re-approval clears the verdict).
          if (triage?.verdict === 'needs_person' && !this.editedSinceSentBack(meta.id, c, triage.at)) {
            needsPerson++;
            wait.triage = 'needs_person';
          } else {
            toTriage.push(c);
            wait.triage = 'triaging';
          }
          continue;
        }
      }
      if (wait.blocked) blocked++;
      else if (busy) withAgent++;
      else eligible.push(c);
    }
    const ordered = orderQueue(board, eligible);
    const all = fixer ? [fixer, ...ordered] : ordered;
    const fixStatus = meta.projectId ? this.d.mainFix?.status(meta.projectId) : undefined;
    const status: AutopilotBoardStatus = {
      ...base,
      eligible: all.length,
      waiting: inQueue.length - all.length,
      unapproved,
      blocked,
      busy: withAgent,
      ...(all[0] ? { next: all[0].id, nextTitle: all[0].title.slice(0, 200) } : {}),
      ...(fixStatus ? { mainFix: fixStatus } : {}),
      ...(triageOn ? { untriaged: toTriage.length, needsPerson } : {}),
    };
    if (triageOn) this.triageStatus(meta.id, status);
    const holdOn = this.d.settings().agents.autopilot.holdWhileMainFails !== false;
    const mainFailing = project?.trusted && meta.projectId && holdOn && (all.length || fixStatus) ? this.d.mainFailing?.(meta.projectId) : undefined;
    if (!project?.trusted) status.holding = 'untrusted';
    else if (fixer) {
      // The fixer starts despite the hold (the only card that does); the others wait for its fix.
      if (mainFailing) status.mainFailing = mainFailing.check.slice(0, 100);
    } else if (mainFailing) {
      // The gate found one of the project's checks failing on main: a new agent would start from a broken base.
      status.holding = 'main_failing';
      status.mainFailing = mainFailing.check.slice(0, 100);
      if (mainFailing.unknown) status.mainUnknown = mainFailing.unknown;
    } else if (!all.length) status.holding = toTriage.length ? 'triaging' : 'nothing_eligible';
    const approvedAt = Object.fromEntries(ordered.flatMap((c) => (approvals[c.id]?.at !== undefined ? [[c.id, approvals[c.id]!.at!]] : [])));
    // While main fails (and the hold is on), only the fixer may start.
    const startable = project?.trusted ? (fixer && mainFailing ? [fixer] : all) : [];
    return {
      meta,
      board,
      status,
      eligible: startable,
      approvedAt,
      waits,
      ...(fixer ? { fixer: fixer.id } : {}),
      ...(triageOn ? { toTriage: orderQueue(board, toTriage), verdicts } : {}),
    };
  }

  /**
   * A `needs_person` card a person edited since Autopilot first saw that verdict: it goes to triage again. The verdict's
   * time tells a new verdict from the old one (the person's edit keeps the verdict, ADR 0057).
   */
  private editedSinceSentBack(boardId: string, card: BoardCard, verdictAt: number): boolean {
    const sentBack = this.triageOf(boardId).sentBack;
    const hash = cardContentHash(card);
    const seen = sentBack.get(card.id);
    if (!seen || seen.at !== verdictAt) {
      sentBack.set(card.id, { at: verdictAt, hash });
      return false;
    }
    return seen.hash !== hash;
  }

  /**
   * Evaluate every board with Autopilot on and start at most one agent. Serial: a call while one runs
   * makes that one go round again once (never two starts racing for the same slot).
   */
  evaluate(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.evaluating) {
      // The running evaluation goes round once more; awaiting it covers that pass too.
      this.again = true;
      return this.evaluating;
    }
    const run = (async () => {
      try {
        do {
          this.again = false;
          await this.evaluateOnce(true);
        } while (this.again && !this.disposed);
      } catch (err) {
        this.d.log?.('autopilot evaluation failed', err);
      } finally {
        this.evaluating = undefined;
      }
    })();
    this.evaluating = run;
    return run;
  }

  private async evaluateOnce(dispatch: boolean): Promise<void> {
    if (dispatch) this.waits.begin(this.now);
    const s = this.d.settings();
    const metas = new Map((await this.d.boards()).filter((m) => m.kind === 'board').map((m) => [m.id, m]));
    // Boards that were deleted lose their switch.
    const gone = this.state.boards.filter((id) => !metas.has(id));
    if (gone.length) {
      this.state.boards = this.state.boards.filter((id) => metas.has(id));
      for (const id of gone) {
        delete this.state.lastServed[id];
        this.waits.forget(id, this.now);
        this.longWarned.delete(id);
      }
      this.save();
    }
    const evals: BoardEval[] = [];
    for (const id of this.state.boards) evals.push(await this.evalBoard(metas.get(id)!, true));
    this.notePace();

    // The global lines: Pause, the review limit, then the account's.
    const { reviewWip } = s.agents.autopilot;
    const waiting = this.d.agents().flatMap((a) => {
      const wait = this.d.spec(a.id)?.autopilot ? personWaitOf(a, this.now) : undefined;
      return wait ? [{ id: a.id, wait }] : [];
    });
    const global: AutopilotHoldReason | undefined = this.state.paused ? 'paused' : waiting.length >= reviewWip ? 'review_wip' : undefined;
    // A fixer of a failing main goes past the review limit and the daily cap, never past Pause or the account's lines.
    const fixerFirst = (ev: BoardEval) => !!ev.fixer && ev.eligible[0]?.id === ev.fixer;
    const choice = this.state.paused || (global && !evals.some(fixerFirst)) ? undefined : this.chooseMember(this.pool(), 'builder');
    const account = choice?.hold;
    // The account the next start would use, named while Autopilot picks from a pool (Spawn's default needs no name).
    const pool = choice?.pool ?? this.pool();
    const nextAccount: AutopilotNextAccount | undefined =
      choice?.member && pool.pick !== 'spawn_default' ? { provider: choice.member.provider, label: poolMemberLabel(s.accounts, choice.member) } : undefined;
    const poolSize = pool.members.length > 1 ? pool.members.length : undefined;
    const cap = s.agents.autopilot.startsPerDay;
    // Keep a slot free for work being verified: only when the account lines let a start go ahead (a full computer is `no_slot`).
    const reserve = choice?.member ? this.gateReserve() : 0;
    const reserveHolds = reserve > 0 && s.agents.maxRunning - this.d.runningCount() <= reserve;
    for (const ev of evals) {
      if (ev.status.holding === 'untrusted') continue;
      if (poolSize !== undefined) ev.status.poolSize = poolSize;
      if (nextAccount && ev.status.next) ev.status.nextAccount = nextAccount;
      if (global && !(global === 'review_wip' && fixerFirst(ev))) {
        ev.status.holding = global;
        if (global === 'review_wip') ev.status.waitingForYou = { count: waiting.length, limit: reviewWip, agents: waiting.slice(0, AUTOPILOT_WAITING_AGENTS_MAX) };
      } else if (ev.status.holding) continue; // nothing eligible, or main fails
      else if (ev.status.startsToday >= cap && !fixerFirst(ev)) ev.status.holding = 'daily_cap';
      else if (account) {
        applyAccountHold(ev.status, account);
      } else if (reserveHolds && !fixerFirst(ev)) ev.status.holding = 'gate_reserve';
    }
    // One start per evaluation, and the boards take turns (round robin): a fixer of a failing main goes
    // first, whatever board it is on; then the board with the fewest live Autopilot agents (one with
    // nothing running before one that holds slots); then the board served longest ago (never served
    // first). Ties keep the switch order (the sort is stable). A board that holds keeps its place.
    const served = (ev: BoardEval) => this.state.lastServed[ev.meta.id] ?? -Infinity;
    const ready = evals
      .filter((ev) => !ev.status.holding && ev.eligible.length)
      .sort((a, b) => Number(fixerFirst(b)) - Number(fixerFirst(a)) || a.status.running - b.status.running || served(a) - served(b));
    let started = false;
    const pick = dispatch ? ready[0] : undefined;
    if (pick && choice?.member) {
      try {
        started = await this.startNext(pick, choice.member, choice.pool);
      } catch (err) {
        // The status still goes out; the 60 s tick tries again.
        this.d.log?.('autopilot: the start failed', err);
      }
    }
    if (!dispatch) {
      // A status read before the first evaluation: an answer, never an event (a real pass may be newer).
      if (!this.evaluated) this.last = { paused: this.state.paused, boards: evals.map((e) => e.status) };
      return;
    }
    // Triage before dispatch (ADR 0057): start or feed each board's triage conversation (no running slot).
    for (const ev of evals) {
      if (!ev.toTriage || this.disposed) continue;
      try {
        await this.triageBoard(ev);
      } catch (err) {
        this.d.log?.('autopilot: triage failed', err);
      }
      this.triageStatus(ev.meta.id, ev.status);
    }
    const when = this.evaluated ? 'running' : 'start';
    this.noteWaits(evals, global === 'paused');
    this.publish(evals, pool);
    this.warnLongWaits(evals, when);
    await this.warnSwitchedOff(metas, when);
    // A start changes the slots and the pace: look again (the next start waits for the pace anyway).
    if (started) this.again = true;
  }

  /** The wait ledger after a dispatching pass: what each approved card that did not start waits on now. */
  private noteWaits(evals: readonly BoardEval[], paused: boolean): void {
    const out = new Map<string, Map<string, { approvedAt: number; reason: DispatchWaitReason }>>();
    for (const { meta, status, waits, triageHold } of evals) {
      // A board that could not be read keeps its entries; one switched off meanwhile waits on `off`.
      if (!waits || !this.state.boards.includes(meta.id)) continue;
      const board = { paused, holding: status.holding, triageHold, mainFailing: status.mainFailing !== undefined };
      out.set(meta.id, new Map([...waits].map(([id, w]) => [id, { approvedAt: w.approvedAt, reason: dispatchWaitReason(w, board) }])));
    }
    this.waits.update(out, this.now);
    for (const { meta, status, waits } of evals) {
      const longWait = waits && out.has(meta.id) ? this.longWait(meta.id, waits) : undefined;
      if (longWait) status.longWait = longWait;
    }
  }

  /**
   * The board's cards that have waited too long, by the ledger: not one a live agent works on, and a blocked one only
   * when it is stuck (otherwise the card that blocks it is the one that waits, or is being worked on).
   */
  private longWait(boardId: string, waits: ReadonlyMap<string, WaitingCard>): AutopilotLongWait | undefined {
    const counts = new Map<DispatchWaitReason, number>();
    let cards = 0;
    let since = Infinity;
    for (const [id, { approvedAt, reason }] of this.waits.longWaits(boardId, this.now, AUTOPILOT_LONG_WAIT_MS)) {
      const w = waits.get(id);
      if (!w || w.approvedAt !== approvedAt || w.busy || (w.blocked && !w.stuck)) continue;
      cards++;
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
      since = Math.min(since, approvedAt);
    }
    if (!cards) return undefined;
    // The reason of the most cards; a tie keeps the order of the reasons.
    const reason = DISPATCH_WAIT_REASONS.reduce((most, r) => ((counts.get(r) ?? 0) > (counts.get(most) ?? 0) ? r : most));
    const others = cards - counts.get(reason)!;
    return { cards, reason, ...(others ? { others } : {}), since };
  }

  /**
   * One warning per board and reason, until the board has no long wait (then it may come again). A reason that comes back
   * meanwhile (a full computer, then the plan, then a full computer) is not said twice.
   */
  private warnLongWaits(evals: readonly BoardEval[], when: 'running' | 'start'): void {
    for (const { meta, status, waits } of evals) {
      // Not read this time: nothing is known about its cards.
      if (!waits || !this.state.boards.includes(meta.id)) continue;
      if (!status.longWait) {
        this.longWarned.delete(meta.id);
        continue;
      }
      const said = this.longWarned.get(meta.id) ?? new Set();
      if (said.has(status.longWait.reason)) continue;
      this.longWarned.set(meta.id, said.add(status.longWait.reason));
      this.warnLongWait(status, status.longWait, when);
    }
  }

  /**
   * A board switched off while approved cards waited: one warning once they have waited too long (the ledger knows only
   * boards that were on). Its approvals are read first, so cards started, moved or no longer approved do not count.
   */
  private async warnSwitchedOff(metas: ReadonlyMap<string, ArtifactMeta>, when: 'running' | 'start'): Promise<void> {
    for (const id of this.waits.offWithLongWaits(this.state.boards, this.now, AUTOPILOT_LONG_WAIT_MS)) {
      const meta = metas.get(id);
      if (!meta) continue;
      const waits = new Map<string, WaitingCard>();
      try {
        const { board } = await this.d.readBoard(id);
        const approvals = await this.d.approvals(id);
        const hasAgent = this.hasAgent(id);
        const approved = (c: BoardCard) => approvals[c.id]?.state === 'approved';
        for (const c of board.cards) {
          if (approved(c)) waits.set(c.id, { approvedAt: approvals[c.id]!.at, blocked: isBlocked(board, c), stuck: isStuck(board, c, hasAgent, approved), busy: hasAgent(c) });
        }
      } catch (err) {
        this.d.log?.('autopilot: a board that is off could not be read', err);
        continue;
      }
      // Switched on again, or quitting, while it was read.
      if (this.disposed) return;
      if (this.state.boards.includes(id)) continue;
      this.waits.keep(id, waits, this.now);
      const longWait = this.longWait(id, waits);
      if (!longWait) continue;
      this.waits.warnedOff(id, this.now);
      this.warnLongWait({ boardId: id, title: meta.title.slice(0, 200), longWait }, longWait, when);
    }
  }

  private warnLongWait(status: Parameters<typeof boardLongWaitText>[0] & { boardId: string }, longWait: AutopilotLongWait, when: 'running' | 'start'): void {
    this.d.notifyLongWait?.(`${boardLongWaitText(status, this.d.settings().agents.autopilot.usageCeiling)}.`, status.boardId);
    this.d.track?.('autopilot_long_wait', { reason: longWait.reason, cards: countBucket(longWait.cards), when });
  }

  private publish(evals: BoardEval[], pool: Pool): void {
    const status: AutopilotStatus = { paused: this.state.paused, boards: evals.map((e) => e.status) };
    this.last = status;
    this.evaluated = true;
    for (const ev of evals) {
      const reason = ev.status.holding;
      if (this.trackedHold.get(ev.meta.id) === reason && this.trackedHold.has(ev.meta.id)) continue;
      this.trackedHold.set(ev.meta.id, reason);
      if (reason) this.d.track?.('autopilot_start', { outcome: 'held', reason, ...this.poolProps(pool) });
    }
    const key = JSON.stringify(status);
    if (key !== this.lastEmitted) {
      this.lastEmitted = key;
      this.d.emit(status);
    }
  }

  /**
   * One board's triage (autopilot.md › Triage before dispatch): end the round in flight once its conversation is off its
   * turn (cards still without a verdict are a `triageProblem`, tried again 10 minutes later); then, after 30 s of quiet,
   * send the cards that wait for a verdict (at most 20) to the board's idle triage conversation, or start one on the
   * account the pick chooses (also when the live one's account holds and another is free). Never while paused, while the
   * account lines hold (rate limit and its margin, signed out, usage ceiling) or within the pace.
   */
  private async triageBoard(ev: BoardEval): Promise<void> {
    const triage = this.d.triage;
    const { meta } = ev;
    const projectId = meta.projectId;
    if (!triage || !ev.toTriage || !projectId || ev.status.holding === 'untrusted') return;
    const t = this.triageOf(meta.id);
    const now = this.now;
    const waiting = new Set(ev.toTriage.map((c) => c.id));
    // When each waiting card was first seen (approvals during a turn coalesce too), and the verdicts still standing.
    for (const id of [...t.seen.keys()]) if (!waiting.has(id)) t.seen.delete(id);
    for (const id of waiting) if (!t.seen.has(id)) t.seen.set(id, now);
    for (const id of [...t.sentBack.keys()]) if (ev.verdicts?.get(id) !== 'needs_person') t.sentBack.delete(id);
    if (t.round) {
      const round = t.round;
      const a = this.d.agents().find((x) => x.id === round.agentId && !x.archived);
      const limited = a?.status === 'rate-limited';
      if (a && TRIAGE_ON_TURN.has(a.status)) round.seenOnTurn = true;
      else if (!a || round.seenOnTurn || now - round.at >= TRIAGE_ROUND_STALL_MS) {
        // The round ended: what it decided, and what it left without a verdict.
        t.round = undefined;
        this.trackVerdicts(ev, round.cardIds, waiting);
        const left = round.cardIds.filter((id) => waiting.has(id));
        if (left.length) this.triageFailed(t, !a || a.status === 'error' ? 'error' : 'no_verdict', left.length);
      } else if (now - round.at < TRIAGE_ROUND_STALL_MS) this.wakeAt(round.at + TRIAGE_ROUND_STALL_MS);
      // Cards approved meanwhile wait for the next round. A rate-limited conversation does not go on by itself (oIDE never
      // retries), so its round may move to a free account below.
      if (t.round && !limited) return;
    }
    if (!waiting.size) return;
    // Never retried in a loop: a failed start or round waits 10 minutes (or the person's Triage again).
    if (t.retryAt !== undefined && now < t.retryAt) {
      this.wakeAt(t.retryAt);
      return;
    }
    // New approvals coalesce: one round for a person approving several cards.
    const due = Math.min(...t.seen.values()) + AUTOPILOT_TRIAGE_COALESCE_MS;
    if (now < due) {
      this.wakeAt(due);
      return;
    }
    if (this.state.paused) return;
    const live = this.liveTriage(meta.id);
    if (live && live.status !== 'rate-limited' && TRIAGE_ON_TURN.has(live.status)) return;
    // The account lines (hard rule 6), but not Max running: an artifact agent takes no running slot (ADR 0017).
    // A live conversation stays on the account it started on: only when an account line holds that one does a new
    // conversation start on another member (the governor holds the account of a rate-limited one until it goes on or
    // ends). Its pace is at most a minute, so that is waited for.
    let choice = live ? this.chooseMember(oneAccount(accountKeyOf(this.d.spec(live.id) ?? live)), 'triage') : undefined;
    const next = choice && (choice.member || choice.hold.reason === 'no_slot') ? live : undefined;
    if (!next) choice = this.chooseMember(await this.triagePool(projectId, (id) => triage.account(id)), 'triage');
    if (!choice?.member) {
      // `no_slot` here is the pace: nothing to name, and `chooseMember` set the wake-up at its end.
      if (choice && choice.hold.reason !== 'no_slot') ev.triageHold = choice.hold.reason;
      if (choice && choice.hold.reason !== 'no_slot' && ev.status.holding === 'triaging') {
        applyAccountHold(ev.status, choice.hold);
        // An account hold is said of `poolSize` members: here the ones triage may use, not a Codex member that is free.
        if (choice.pool.members.length > 1) ev.status.poolSize = choice.pool.members.length;
        else delete ev.status.poolSize;
      }
      return;
    }
    const account = poolMemberAccount(choice.member);
    const cardIds = ev.toTriage.slice(0, AUTOPILOT_TRIAGE_ROUND_MAX).map((c) => c.id);
    // Pause, the switch and trust again after the awaits.
    if (this.disposed || this.state.paused || !this.state.boards.includes(meta.id) || !this.d.project(projectId)?.trusted) return;
    t.problem = undefined;
    t.retryAt = undefined;
    if (next) {
      try {
        await triage.sendRound(next.id, cardIds);
      } catch (err) {
        this.d.log?.('autopilot: the triage round could not be sent', err);
        this.triageFailed(t, 'error', cardIds.length);
        return;
      }
      t.round = { agentId: next.id, cardIds, at: now, seenOnTurn: false };
      this.d.track?.('autopilot_triage', { outcome: 'round', cards: countBucket(cardIds.length) });
      return;
    }
    // A new conversation is a CLI start on the account: it keeps the pace, as a builder's start does. It does not move
    // round robin's cursor (`lastPicked`): the builders keep their turn order.
    this.state.lastStart[account] = now;
    this.lastAgent.delete(account);
    this.save();
    let started: Awaited<ReturnType<NonNullable<AutopilotDeps['triage']>['start']>>;
    try {
      started = await triage.start(meta.id, cardIds, account);
    } catch (err) {
      this.d.log?.('autopilot: the triage agent could not be started', err);
      this.triageFailed(t, 'error', cardIds.length);
      return;
    }
    if (started.status === 'busy') {
      this.triageFailed(t, 'busy', cardIds.length);
      return;
    }
    this.lastAgent.set(account, { id: started.agentId });
    // A rate-limited conversation's round ends here: the new one took over its cards (ArtifactAgentService.triage).
    if (t.round) this.trackVerdicts(ev, t.round.cardIds, waiting);
    t.round = { agentId: started.agentId, cardIds, at: now, seenOnTurn: false };
    this.d.track?.('autopilot_triage', { outcome: 'started', cards: countBucket(cardIds.length), ...this.poolProps(this.pool()) });
  }

  /** Telemetry of a round that ended: how many of its cards got each verdict. */
  private trackVerdicts(ev: BoardEval, cardIds: readonly string[], waiting: ReadonlySet<string>): void {
    for (const outcome of ['ready', 'needs_person'] as const) {
      const n = cardIds.filter((id) => !waiting.has(id) && ev.verdicts?.get(id) === outcome).length;
      if (n) this.d.track?.('autopilot_triage', { outcome, cards: countBucket(n) });
    }
  }

  /** A triage start or round that left cards without a verdict: say why, and wait 10 minutes before the next try. */
  private triageFailed(t: BoardTriage, problem: AutopilotTriageProblem, cards: number): void {
    t.problem = problem;
    t.retryAt = this.now + AUTOPILOT_TRIAGE_RETRY_MS;
    this.d.track?.('autopilot_triage', { outcome: 'failed', cards: countBucket(cards) });
  }

  /**
   * Cards that touch different files first (autopilot.md): among the eligible cards of the first card's
   * priority, the first whose named files do not touch what running work on the project names (the
   * bodies of cards with a live agent) or changed (those agents' worktrees). Undefined: start the first.
   */
  private async leastOverlapping(ev: BoardEval): Promise<OverlapPick<BoardCard> | undefined> {
    const { meta, board } = ev;
    const first = ev.eligible[0];
    const second = ev.eligible[1];
    // The fixer of a failing main always goes first; one card, or a lower priority next, has no choice.
    if (!board || !meta.projectId || !first || !second || ev.fixer === first.id) return undefined;
    const rank = priorityRank(board);
    if (rank(second) !== rank(first)) return undefined;
    const live = this.d.agents().filter((a) => a.projectId === meta.projectId && !ENDED.has(a.status));
    if (!live.length) return undefined;
    const liveIds = new Set(live.map((a) => a.id));
    const liveCards = new Set(live.flatMap((a) => {
      const m = this.d.spec(a.id)?.autopilot;
      return m?.boardId === meta.id ? [m.cardId] : [];
    }));
    const busy = new Set<string>();
    for (const c of board.cards) {
      if (liveCards.has(c.id) || c.agents.some((id) => liveIds.has(id))) for (const f of cardFiles(c.body)) busy.add(f);
    }
    if (this.d.changedFiles) {
      const changed = await Promise.all(live.map((a) => this.d.changedFiles!(a).catch(() => [] as string[])));
      for (const files of changed) for (const f of files.slice(0, 5000)) busy.add(foldPath(f));
    }
    const filesOf = new Map(ev.eligible.map((c) => [c.id, cardFiles(c.body)]));
    return pickLeastOverlapping(ev.eligible, { rank, files: (c) => filesOf.get(c.id) ?? [], busy: [...busy] });
  }

  /**
   * Start an agent for the board's first eligible card (cards that touch different files first), on the pool
   * member the pick chose. True when one started.
   */
  private async startNext(ev: BoardEval, member: PoolMember, pool: Pool): Promise<boolean> {
    const { meta, board } = ev;
    if (!board || !ev.eligible[0] || !meta.projectId) return false;
    const choice = await this.leastOverlapping(ev).catch((err: unknown) => {
      this.d.log?.('autopilot: could not compare the cards with running work', err);
      return undefined;
    });
    const card = choice?.pick ?? ev.eligible[0];
    if (choice?.reordered) {
      // The status keeps its usual text; the debug log says why.
      this.d.debug?.('autopilot: passed over cards that name files running work touches', {
        board: meta.id,
        started: card.id,
        passed: choice.passed.map((p) => ({ card: p.card.id, files: p.files.slice(0, 20) })),
      });
    }
    const projectId = meta.projectId;
    if (!this.d.project(projectId)?.trusted) return false;
    const plan = await this.startPlan(projectId, member);
    const techniques = await this.d.defaultTechniques(projectId);
    // A failed look never stops the start: the goal only goes without the line.
    const codeIndex = await Promise.resolve(this.d.codeIndexReady?.(projectId, autopilotExtensionsFor(this.d.settings(), projectId)) ?? false).catch((err: unknown) => {
      this.d.log?.('autopilot: could not tell whether the project has a code index', err);
      return false;
    });
    const isFix = ev.fixer === card.id && !!this.d.mainFix;
    // Linked designs (kanban-boards.md › Designs): the ones still there and visible to the project, as
    // the brief's lines and as context chips (the agent is told each one's entry file).
    const designs = buildableDesigns(card, projectId, (id) => this.d.metaOf(id), (id) => this.d.project(id)?.trusted === true);
    const cardGoal = goalForCard(board, card, { boardId: meta.id, boardTitle: meta.title }, { approvedOnly: true, designs, codeIndex });
    // The fixer's goal: its card (what oIDE wrote), and how to fix main without undoing other people's work.
    const goal = isFix ? `${cardGoal.replace('a person approved this card for work', "the person's setting Fix main on its own approved this card")}\n\n${MAIN_FIX_GOAL}` : cardGoal;
    // Pause, the switch and trust are checked again after the awaits: Pause stops starts at once.
    if (this.disposed || this.state.paused || !this.state.boards.includes(meta.id) || !this.d.project(projectId)?.trusted) return false;
    if (isFix) {
      // The setting approves only the card as oIDE wrote it: read it again right before spending its one start.
      const fresh = (await this.d.readBoard(meta.id).catch(() => undefined))?.board.cards.find((c) => c.id === card.id);
      const fix = this.d.mainFix!.fixerFor(projectId, meta.id);
      if (!fresh || !fix || fix.cardId !== card.id || cardContentHash(fresh) !== fix.hash || cardContentHash(fresh) !== cardContentHash(card)) return false;
      if (!this.d.mainFix!.spend(projectId, card.id)) return false;
    }
    // One approval, one start: spend it first, under the board's lock, only if the card still reads
    // as the goal above was built from. A crash after this never starts the card again.
    else if (!(await this.d.consumeApproval(meta.id, card.id, cardContentHash(card)))) return false;
    // Its approval is spent: started or not, the card waits no longer.
    ev.waits?.delete(card.id);
    // Paused, switched off or quitting while the approval was being spent: nothing starts. The approval
    // is spent (one approval, one start, even an abandoned one), so the person is told.
    if (this.disposed || this.state.paused || !this.state.boards.includes(meta.id)) {
      if (isFix) this.d.mainFix!.startFailed(projectId);
      else this.d.notify?.('info', `Autopilot did not start "${titleOf(card.title)}": it was paused or switched off just then. Approve the card again to start it.`);
      return false;
    }
    const now = this.now;
    // Counted before the spawn, so a failing start still keeps the pace (no tight retry).
    this.state.lastStart[plan.account] = now;
    // Until this start's agent is known and seen running, the full minute holds (a spawn that throws keeps it).
    this.lastAgent.delete(plan.account);
    // Round robin's cursor moves with the start, before the spawn too (a failed start does not retry the same member at once).
    if (pool.pick !== 'spawn_default') this.state.lastPicked = poolMemberKey(member);
    // Its turn is taken (fixers too): the next start goes to a board served longer ago.
    this.state.lastServed[meta.id] = now;
    // The fixer is not counted in the board's starts of the day (the daily cap does not apply to it).
    if (!isFix) {
      const from = dayStart(now) - 24 * 60 * 60 * 1000;
      this.state.starts[meta.id] = [...(this.state.starts[meta.id] ?? []).filter((t) => t >= from), now].slice(-500);
    }
    this.save();
    // The project's own list is exact (`[]`: none) and fixed with this start; without one, every extension that is on.
    const allowed = autopilotExtensionsFor(this.d.settings(), projectId);
    let agent: AgentSummary | undefined;
    try {
      [agent] = await this.d.spawn({
        projectId,
        title: titleOf(card.title),
        goal,
        workIn: 'worktree-from-main',
        mode: plan.mode,
        strategy: plan.strategy,
        ...(plan.provider !== 'claude' ? { provider: plan.provider } : {}),
        ...(plan.accountId ? { accountId: plan.accountId } : {}),
        // The board by id: its title is not part of what the person approved (ADR 0039).
        context: [{ kind: 'artifact', id: meta.id, title: 'The kanban board of this card' }, ...designs.map((d) => ({ kind: 'artifact' as const, id: d.id, title: 'A design linked to this card' }))],
        techniques,
        extensions: allowed ? [...allowed] : [],
        ...(allowed ? { extensionsOnly: true as const } : {}),
        autopilot: { boardId: meta.id, cardId: card.id, cardTitle: card.title.slice(0, 500), ...(isFix ? { mainFix: true as const } : {}) },
      });
    } catch (err) {
      this.d.log?.('autopilot: the agent could not be started', err);
      if (isFix) this.d.mainFix!.startFailed(projectId);
      this.d.notify?.('warning', `Autopilot could not start an agent for "${titleOf(card.title)}": ${(err as Error).message} The card stays in the queue; approve it again to retry.`);
      return false;
    }
    if (!agent) {
      if (isFix) this.d.mainFix!.startFailed(projectId);
      return false;
    }
    this.lastAgent.set(plan.account, { id: agent.id });
    if (isFix) this.d.mainFix!.started(projectId, agent);
    const approvedAt = ev.approvedAt?.[card.id];
    const startedAt = this.now;
    const waits = approvedAt === undefined ? undefined : this.waits.take(meta.id, card.id, approvedAt, startedAt);
    const most = waits && waitedMost(waits);
    this.d.track?.('autopilot_start', {
      outcome: 'started',
      reordered: !!choice?.reordered,
      ...this.poolProps(pool),
      ...(approvedAt !== undefined ? { waited: durationBucket(startedAt - approvedAt) } : {}),
      ...(most ? { waited_most: most } : {}),
    });
    // Flow (Usage › Flow): the card it started on, when the person approved it (the approval is spent now) and why it waited.
    try {
      this.d.onStarted?.(agent.id, meta.id, card.id, approvedAt, waits);
    } catch {}
    // Link the agent and move the card to the in-progress column, in one batch (author `oide`).
    const doing = resolveRoles(board).inProgress;
    const ops: BoardOp[] = [{ op: 'link_agent', cardId: card.id, agentId: agent.id }];
    if (doing && doing !== card.column) ops.push({ op: 'move_card', cardId: card.id, column: doing });
    await this.d.applyBoard(meta.id, ops).catch((err: unknown) => {
      this.d.log?.('autopilot: could not link the agent to its card', err);
      this.d.notify?.('warning', `Autopilot started an agent for "${titleOf(card.title)}" but could not link it to the card or move the card. Move the card yourself.`, agent.id);
    });
    this.d.notify?.('info', `Autopilot started an agent for "${titleOf(card.title)}".`, agent.id);
    return true;
  }
}

/** The agent's title: the card's title, cut to 120 characters. */
function titleOf(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim() || 'Board card';
  return t.length > 120 ? `${t.slice(0, 119)}…` : t;
}
