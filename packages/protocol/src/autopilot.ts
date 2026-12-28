import { z } from 'zod';
import { AccountKey } from './accounts.js';
import { AGENT_PROVIDER_LABELS, AgentProvider } from './agent.js';
import { AUTOPILOT_HOLD_REASONS, AutopilotHoldReason } from './autopilot-holds.js';

/**
 * Autopilot dispatch (ADR 0039): with Autopilot on for a board (on this machine only), oIDE starts an
 * agent for the next card a person approved into the board's queue column whenever the governor
 * allows it. The governor's lines, each of which can hold a start back:
 *
 * - `no_slot`: this computer has no free running slot (Max running, one limit across every account and CLI),
 *   an agent is still queued for one, or the account started an agent less than a minute ago (pace; 10 s after
 *   that agent reached `running`, when that comes first);
 * - `rate_limited`: the account is rate-limited, or its reset was less than two minutes ago;
 * - `signed_out`: the account's CLI reported that it is not signed in (every start would fail);
 * - `usage_ceiling`: the account's tightest plan window is at or above Settings › Agents › Autopilot's ceiling;
 * - `daily_cap`: the board used its starts per day already today (local day);
 * - `review_wip`: that many Autopilot agents are waiting for the person;
 * - `paused`: Autopilot is paused (status bar);
 * - `nothing_eligible`: no card in the queue is approved, unchanged, unblocked and without a live agent;
 * - `untrusted`: the board's project is not trusted (or not open): nothing starts.
 * - `main_failing`: the verification gate found one of the project's declared checks failing on main (its
 *   base comparison), so a new agent would start from a broken base (Settings › Agents › Autopilot › Hold
 *   starts while main fails a check, on by default).
 * - `gate_reserve`: a running slot is free, but Settings › Agents › Autopilot keeps it for work being verified (ADR 0039
 *   amendment 2026-12-14): while builders wait for their gate's checks with the reviewer on, that many slots (at most
 *   `gateReserve`) stay free so the reviewer or the builder's fix starts at once. The fixer of a failing main starts past it.
 * - `triaging` (ADR 0057): with Settings › Agents › Autopilot › Triage approved cards on, approved cards wait for the
 *   board's triage agent's verdict and none is triaged `ready` yet.
 */
export { AUTOPILOT_HOLD_REASONS, AutopilotHoldReason };

/**
 * Why one approved card waits for Autopilot to start it (autopilot.md › Why a card waited): a hold reason of its board, or
 *
 * - `blocked`: a card in Blocked by is not done;
 * - `needs_person`: triage sent it back to the person (ADR 0057);
 * - `off`: Autopilot is off for the board;
 * - `closed`: oIDE was closed, or the computer asleep.
 *
 * `no_slot` is also a card that waits its turn: nothing holds, and another card was started first.
 */
export const DISPATCH_WAIT_REASONS = [...AUTOPILOT_HOLD_REASONS.filter((r) => r !== 'nothing_eligible'), 'blocked', 'needs_person', 'off', 'closed'] as const;
export const DispatchWaitReason = z.enum(DISPATCH_WAIT_REASONS);
export type DispatchWaitReason = z.infer<typeof DispatchWaitReason>;

/**
 * An approved card has waited too long (autopilot.md › Cards that wait too long): this long without the time it was
 * `blocked`, or blocked this long with nobody working on what blocks it.
 */
export const AUTOPILOT_LONG_WAIT_MS = 4 * 60 * 60_000;

/** A board's approved cards that have waited too long. */
export const AutopilotLongWait = z.object({
  /** All of them. */
  cards: z.number().int().positive(),
  /** What most of them wait on now. */
  reason: DispatchWaitReason,
  /** How many of `cards` wait on something else (unset: none). */
  others: z.number().int().positive().optional(),
  /** When a person approved the one that waits the longest. */
  since: z.number().int().nonnegative(),
});
export type AutopilotLongWait = z.infer<typeof AutopilotLongWait>;

/** Margin after an account's rate-limit reset before Autopilot starts on it again (ms). */
export const AUTOPILOT_RATE_LIMIT_MARGIN_MS = 2 * 60_000;
/** At most one Autopilot start per account per this many ms (the pace: a start that fails is never retried in a tight loop). */
export const AUTOPILOT_PACE_MS = 60_000;
/**
 * The pace ends earlier once the account's last Autopilot agent reached `running` (its worktree, setup and CLI are
 * up, so the start worked): this many ms after oIDE saw it running, if that comes before `AUTOPILOT_PACE_MS`.
 */
export const AUTOPILOT_PACE_RUNNING_MS = 10_000;
/** Autopilot triage (ADR 0057): new approvals wait this long so a person approving several cards gets one round. */
export const AUTOPILOT_TRIAGE_COALESCE_MS = 30_000;
/** A triage start or round that failed (`triageProblem`) is tried again at most this often per board (hard rule 6). */
export const AUTOPILOT_TRIAGE_RETRY_MS = 10 * 60_000;
/** The most cards Autopilot puts in one triage round. */
export const AUTOPILOT_TRIAGE_ROUND_MAX = 20;
export const AUTOPILOT_TRIAGE_PROBLEMS = ['busy', 'error', 'no_verdict'] as const;
export type AutopilotTriageProblem = (typeof AUTOPILOT_TRIAGE_PROBLEMS)[number];
/** The longest account label `nextAccount` carries (an account's own label is at most 40 too). */
export const AUTOPILOT_ACCOUNT_LABEL_MAX = 40;

/**
 * The pool member the next Autopilot start would use (autopilot.md › Which account a start uses): its CLI and
 * its name (a Claude Code account's label; Codex or Antigravity for those). Shown on this machine only, never sent.
 */
export const AutopilotNextAccount = z.object({
  provider: AgentProvider,
  label: z.string().min(1).max(AUTOPILOT_ACCOUNT_LABEL_MAX),
});
export type AutopilotNextAccount = z.infer<typeof AutopilotNextAccount>;

/**
 * The CLI (and Claude Code account) that is signed out while a board holds with `signed_out`: what the hold's text names
 * and what Sign in beside the board's line signs in to. Shown on this machine only, never sent.
 */
export const AutopilotSignedOut = AutopilotNextAccount.extend({
  /** The Claude Code account; unset for a CLI with one sign-in (Codex, Antigravity). */
  account: AccountKey.optional(),
});
export type AutopilotSignedOut = z.infer<typeof AutopilotSignedOut>;

/** "Work (Claude Code)", "Codex", "Antigravity". */
export function autopilotAccountText(a: AutopilotNextAccount): string {
  const cli = AGENT_PROVIDER_LABELS[a.provider];
  return a.provider === 'claude' && a.label !== cli ? `${a.label} (${cli})` : a.label;
}

/** The safety-net evaluation interval (ms); every other evaluation is event-driven. */
export const AUTOPILOT_TICK_MS = 60_000;

/**
 * Why a check gave no answer on main's tip (BaseChecksService): it ran past its time limit, a tool or module
 * it needs is not installed, the machine was too busy, the project's `.oide/setup` failed, the project has no
 * `.oide/setup` (so no dependencies) and the failure was not recognisably the code's, or the throwaway
 * worktree could not be made (or oIDE was quitting).
 */
export const MAIN_UNKNOWN_WHY = ['timeout', 'missing_tool', 'machine', 'setup', 'no_setup', 'error'] as const;
export const MainUnknownWhy = z.enum(MAIN_UNKNOWN_WHY);
export type MainUnknownWhy = z.infer<typeof MainUnknownWhy>;

/**
 * Fix main on its own (ADR 0039 amendment 2026-12-07): where the fixer of a project's failing main is.
 * `queued`: its card waits at the top of the queue; `fixing`: its agent works (the gate included);
 * `waiting_person`: Verified, and the project lands through a person; `failed`: the gate gave up, its budget
 * ran out, it errored or was discarded, or main still failed after it landed (no second fixer for that failure).
 */
export const MAIN_FIX_STATES = ['queued', 'fixing', 'waiting_person', 'failed'] as const;
export const MainFixState = z.enum(MAIN_FIX_STATES);
export type MainFixState = z.infer<typeof MainFixState>;

export const MainFixStatus = z.object({
  state: MainFixState,
  cardId: z.string().min(1).max(64),
  /** The fixer agent, once started. */
  agentId: z.string().min(1).max(128).optional(),
  agentTitle: z.string().max(200).optional(),
});
export type MainFixStatus = z.infer<typeof MainFixStatus>;

/** The fixer card's title: "Fix main: Build fails on 9f5b307". */
export function mainFixCardTitle(check: string, sha: string): string {
  const name = check.replace(/\s+/g, ' ').trim().slice(0, 100) || 'a check';
  return `Fix main: ${name} fails on ${sha.slice(0, 7)}`;
}

/** What the status bar adds after "main fails Build": " · fixing (Fix main: …)", " · fix waiting for you". */
export function mainFixText(fix: MainFixStatus | undefined): string {
  if (!fix) return '';
  switch (fix.state) {
    case 'queued':
      return ' · starting a fix';
    case 'fixing':
      return ` · fixing${fix.agentTitle ? ` (${fix.agentTitle})` : ''}`;
    case 'waiting_person':
      return ' · fix waiting for you';
    case 'failed':
      return ' · the fix failed';
  }
}

/** The card panel's approval line for oIDE's fixer card (approved by the person's setting, not a move). */
export const MAIN_FIX_APPROVAL_TEXT = 'Approved by setting: Fix main on its own';

/**
 * What an Autopilot agent that counts toward the review limit waits for (main's `personWaitOf`):
 *
 * - `review`: submitted work that is not Verified; `needs_person`: the gate passed it on, as it changes paths that always need a person;
 * - `question`, `permission`: an answer; `error`: it ended in an error; `turn_ended`: its turn ended without a submit or a question;
 * - `budget`: over its budget per card, paused until the person's Continue;
 * - `job`: more than an hour on a command it left running;
 * - `gate_failed`: the verification gate gave up on it; `checks_missing`: the project's checks did not run on it;
 * - `checks_list`: its checks wait until a person accepts the project's new or changed list.
 */
export const AUTOPILOT_PERSON_WAITS = ['review', 'needs_person', 'question', 'permission', 'error', 'turn_ended', 'budget', 'job', 'gate_failed', 'checks_missing', 'checks_list'] as const;
export const AutopilotPersonWait = z.enum(AUTOPILOT_PERSON_WAITS);
export type AutopilotPersonWait = z.infer<typeof AutopilotPersonWait>;

/** How many of the agents that wait for the person a board's status names. */
export const AUTOPILOT_WAITING_AGENTS_MAX = 20;

/** The agents behind a `review_wip` hold: Autopilot's, over every board and project. */
export const AutopilotWaitingForYou = z.object({
  /** All of them, also those `agents` leaves out. */
  count: z.number().int().nonnegative(),
  /** `agents.autopilot.reviewWip` when they were counted. */
  limit: z.number().int().positive(),
  agents: z.array(z.object({ id: z.string().min(1).max(128), wait: AutopilotPersonWait })).max(AUTOPILOT_WAITING_AGENTS_MAX),
});
export type AutopilotWaitingForYou = z.infer<typeof AutopilotWaitingForYou>;

/** One board's Autopilot state, for its header, its queue column and the status bar. */
export const AutopilotBoardStatus = z.object({
  boardId: z.string().min(1).max(128),
  /** The board's title and project, so the status bar can name the board (and group by project) without loading it. */
  title: z.string().max(200).optional(),
  projectId: z.string().max(128).optional(),
  enabled: z.boolean(),
  /** The card that starts first when the governor allows it. */
  next: z.string().max(64).optional(),
  /** That card's title, for the status bar's popover ("Next: <title> · starting"). */
  nextTitle: z.string().max(200).optional(),
  /**
   * The account the next start would use, when Autopilot picks from a pool (`agents.autopilot.pick` is not
   * `spawn_default`) and some member may start: "Next: <card> · starting on Work (Claude Code)".
   */
  nextAccount: AutopilotNextAccount.optional(),
  /**
   * How many CLIs and accounts Autopilot may use, when more than one: an account hold (`no_slot`,
   * `rate_limited`, `usage_ceiling`, `signed_out`) then means every one of them holds.
   */
  poolSize: z.number().int().min(2).max(64).optional(),
  /** The name of the board's queue column ("Nothing to start: approve cards into <name>"). */
  queueName: z.string().max(200).optional(),
  /** Why nothing starts right now (unset while a start can go ahead). */
  holding: AutopilotHoldReason.optional(),
  /** With `holding: 'usage_ceiling'`: the account's tightest plan window (0..1), for "Plan usage 84%, ceiling 80%". */
  usage: z.number().min(0).max(1).optional(),
  /**
   * With `holding: 'rate_limited'` or `'usage_ceiling'`: when the hold is known to end by itself (the rate limit's margin
   * is over, the plan window resets), rounded up to the minute; with a pool, for the first of its members.
   */
  holdUntil: z.number().int().nonnegative().optional(),
  /** With `holding: 'signed_out'`: the CLI to sign in to; with a pool, the first of its members that is signed out. */
  signedOut: AutopilotSignedOut.optional(),
  /** With `holding: 'review_wip'`: how many agents wait for the person, the limit, and the first of them (unset: an older main). */
  waitingForYou: AutopilotWaitingForYou.optional(),
  /** With `holding: 'main_failing'`: the name of a declared check that fails on main ("Test"). */
  mainFailing: z.string().max(100).optional(),
  /**
   * With `holding: 'main_failing'`: oIDE could not run that check on main's tip twice in a row (the hold is
   * about this machine, not the code), and why.
   */
  mainUnknown: MainUnknownWhy.optional(),
  /** Fix main on its own: the fixer of the board's project, while there is one. */
  mainFix: MainFixStatus.optional(),
  /** Cards that would start (approved, unchanged, unblocked, no live agent). */
  eligible: z.number().int().nonnegative(),
  /** Cards in the queue column that wait for something else: not approved by a person, changed since, or blocked. */
  waiting: z.number().int().nonnegative(),
  /** Cards in the queue column that a person has not approved (or that changed since). */
  unapproved: z.number().int().nonnegative(),
  /** Approved cards in the queue column that wait for a blocker (a card in Blocked by not yet done). */
  blocked: z.number().int().nonnegative().optional(),
  /** Approved, unblocked cards in the queue column that already have a live agent. */
  busy: z.number().int().nonnegative().optional(),
  /** With triage on (ADR 0057): approved cards in the queue column that wait for the triage agent's verdict. */
  untriaged: z.number().int().nonnegative().optional(),
  /** With triage on (ADR 0057): approved cards the triage agent sent back to the person (`needs_person`). */
  needsPerson: z.number().int().nonnegative().optional(),
  /** With triage on: the board's live triage conversation (the line opens the board's Agent panel on it). */
  triageAgentId: z.string().min(1).max(128).optional(),
  /**
   * With triage on: why the last triage start or round did not give every card a verdict (autopilot.md › Triage before
   * dispatch): the board had the most live conversations already (`busy`), the triage turn ended in an error, or it
   * ended without a verdict for some cards. Autopilot tries again at `triageRetryAt`, or at once on Triage again.
   */
  triageProblem: z.enum(AUTOPILOT_TRIAGE_PROBLEMS).optional(),
  triageRetryAt: z.number().int().nonnegative().optional(),
  /** Autopilot agents of this board still on the Wall and working (running, starting or queued). */
  running: z.number().int().nonnegative(),
  /** Starts from this board today (local day). */
  startsToday: z.number().int().nonnegative(),
  /** Approved cards that have waited more than `AUTOPILOT_LONG_WAIT_MS`, also while paused (unset: none). */
  longWait: AutopilotLongWait.optional(),
});
export type AutopilotBoardStatus = z.infer<typeof AutopilotBoardStatus>;

export const AutopilotStatus = z.object({
  paused: z.boolean(),
  boards: z.array(AutopilotBoardStatus),
});
export type AutopilotStatus = z.infer<typeof AutopilotStatus>;

/** "oIDE could not run Build on main: <this>." */
export function mainUnknownText(why: MainUnknownWhy): string {
  switch (why) {
    case 'timeout':
      return 'it ran past its time limit';
    case 'missing_tool':
      return 'a tool or module it needs is not installed';
    case 'machine':
      return 'the machine was too busy';
    case 'setup':
      return "the project's setup (.oide/setup) failed";
    case 'no_setup':
      return 'the project has no .oide/setup, so its dependencies were not installed';
    case 'error':
      return 'its throwaway worktree could not be made';
  }
}

/**
 * Check main again (the hold's action): what the declared checks of the hold said on main's tip just now.
 * `none`: nothing held for that project (any more). `check` is the check named in the answer, `sha` the
 * tip (short), `why` set with `unknown`.
 */
export const MainCheckOutcome = z.object({
  state: z.enum(['passing', 'failing', 'unknown', 'none']),
  check: z.string().max(100).optional(),
  sha: z.string().max(64).optional(),
  why: MainUnknownWhy.optional(),
});
export type MainCheckOutcome = z.infer<typeof MainCheckOutcome>;

/** The holds that come from the account lines (the governor's, plus Autopilot's pace). */
const ACCOUNT_HOLDS: ReadonlySet<AutopilotHoldReason> = new Set(['no_slot', 'rate_limited', 'usage_ceiling', 'signed_out']);

/**
 * What the board header says about a hold, in plain words. With `pool` (more than one CLI or account Autopilot
 * may use), an account hold says it is the whole pool: the pool reports the first hold any member has, in the
 * order no slot, rate limit, usage ceiling, signed out (`chooseAccount`). `signedOut` names the CLI that is signed out;
 * without it no CLI is named. `waiting`: how many agents wait for the person, and the limit; they are not all reviews.
 */
export function autopilotHoldText(
  reason: AutopilotHoldReason,
  opts: { usageCeiling?: number; mainFailing?: string; pool?: number; signedOut?: AutopilotNextAccount; waiting?: Pick<AutopilotWaitingForYou, 'count' | 'limit'> } = {},
): string {
  if ((opts.pool ?? 0) > 1 && ACCOUNT_HOLDS.has(reason)) {
    switch (reason) {
      case 'no_slot':
        return 'waiting for a free slot on any account Autopilot may use';
      case 'rate_limited':
        return 'every account Autopilot may use is rate-limited or held';
      case 'usage_ceiling':
        return `every account Autopilot may use is at the usage ceiling (${Math.round((opts.usageCeiling ?? 0.8) * 100)}%)`;
      default:
        return 'every account Autopilot may use is signed out';
    }
  }
  switch (reason) {
    case 'no_slot':
      return 'waiting for a free slot';
    case 'rate_limited':
      return 'the plan is rate-limited until its reset';
    case 'usage_ceiling':
      return `plan usage above ${Math.round((opts.usageCeiling ?? 0.8) * 100)}%`;
    case 'daily_cap':
      return 'the starts for today are used up';
    case 'review_wip':
      if (!opts.waiting) return 'too many agents wait for you';
      return `${opts.waiting.count} ${opts.waiting.count === 1 ? 'agent waits' : 'agents wait'} for you (limit ${opts.waiting.limit})`;
    case 'paused':
      return 'Autopilot is paused';
    case 'nothing_eligible':
      return 'no card is ready';
    case 'untrusted':
      return 'the project is not trusted';
    case 'signed_out':
      return `${opts.signedOut ? autopilotAccountText(opts.signedOut) : 'the agent CLI'} is not signed in`;
    case 'main_failing':
      return opts.mainFailing ? `main fails ${opts.mainFailing}` : 'main fails a check';
    case 'gate_reserve':
      return 'keeping a slot free for work being verified';
    case 'triaging':
      return 'triaging approved cards';
  }
}

/** The numbers and names `autopilotHoldText` puts in its words. */
type HoldTextOpts = NonNullable<Parameters<typeof autopilotHoldText>[1]>;

/** `autopilotHoldText` for every reason a card can wait on. */
export function dispatchWaitText(reason: DispatchWaitReason, opts: HoldTextOpts = {}): string {
  switch (reason) {
    case 'blocked':
      return 'blocked by cards that are not approved and have no agent';
    case 'needs_person':
      return 'triage sent them back to you';
    case 'off':
      return 'Autopilot is off';
    case 'closed':
      return 'oIDE was closed';
    default:
      return autopilotHoldText(reason, opts);
  }
}

/** The reason after a count: "because Autopilot is paused", "waiting for a free slot". */
function becauseText(reason: DispatchWaitReason, opts: HoldTextOpts): string {
  const text = dispatchWaitText(reason, opts);
  if (reason === 'no_slot' || reason === 'blocked') return text;
  if (reason === 'gate_reserve' || reason === 'triaging') return `because Autopilot is ${text}`;
  return `because ${text.replace(/^plan usage above/, 'plan usage is above')}`;
}

/**
 * "6 approved cards on Backlog have waited more than 4 hours: Autopilot is paused", or with several reasons
 * "…: 4 because Autopilot is paused, 2 for other reasons". No full stop: the toast adds it.
 */
export function autopilotLongWaitText(wait: AutopilotLongWait, opts: HoldTextOpts & { board?: string } = {}): string {
  const { cards, reason, others = 0 } = wait;
  const what = `${cards} approved card${cards === 1 ? '' : 's'}${opts.board ? ` on ${opts.board}` : ''}`;
  const why = others > 0 ? `${cards - others} ${becauseText(reason, opts)}, ${others} for other reasons` : dispatchWaitText(reason, opts);
  return `${what} ${cards === 1 ? 'has' : 'have'} waited more than ${AUTOPILOT_LONG_WAIT_MS / 3_600_000} hours: ${why}`;
}

/** `autopilotLongWaitText` of a board's status, with the names and numbers the status carries. Undefined: no long wait. */
export function boardLongWaitText(status: Pick<AutopilotBoardStatus, 'longWait' | 'title' | 'mainFailing' | 'poolSize' | 'signedOut' | 'waitingForYou'>, usageCeiling?: number): string | undefined {
  if (!status.longWait) return undefined;
  return autopilotLongWaitText(status.longWait, {
    ...(status.title ? { board: status.title } : {}),
    ...(usageCeiling !== undefined ? { usageCeiling } : {}),
    ...(status.mainFailing ? { mainFailing: status.mainFailing } : {}),
    ...(status.poolSize !== undefined ? { pool: status.poolSize } : {}),
    ...(status.signedOut ? { signedOut: status.signedOut } : {}),
    ...(status.waitingForYou ? { waiting: status.waitingForYou } : {}),
  });
}
