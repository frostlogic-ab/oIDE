import { z } from 'zod';

/**
 * Autopilot dispatch (ADR 0039): with Autopilot on for a board (on this machine only), oIDE starts an
 * agent for the next card a person approved into the board's queue column whenever the governor
 * allows it. The governor's lines, each of which can hold a start back:
 *
 * - `no_slot`: the account has no free running slot (Max running), an agent on it is still queued,
 *   or it started an agent less than a minute ago (pace);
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
 */
export const AUTOPILOT_HOLD_REASONS = ['no_slot', 'rate_limited', 'usage_ceiling', 'daily_cap', 'review_wip', 'paused', 'nothing_eligible', 'untrusted', 'signed_out', 'main_failing'] as const;
export const AutopilotHoldReason = z.enum(AUTOPILOT_HOLD_REASONS);
export type AutopilotHoldReason = z.infer<typeof AutopilotHoldReason>;

/** Margin after an account's rate-limit reset before Autopilot starts on it again (ms). */
export const AUTOPILOT_RATE_LIMIT_MARGIN_MS = 2 * 60_000;
/** At most one Autopilot start per account per this many ms. */
export const AUTOPILOT_PACE_MS = 60_000;
/** The safety-net evaluation interval (ms); every other evaluation is event-driven. */
export const AUTOPILOT_TICK_MS = 60_000;

/** One board's Autopilot state, for its header, its queue column and the status bar. */
export const AutopilotBoardStatus = z.object({
  boardId: z.string().min(1).max(128),
  enabled: z.boolean(),
  /** The card that starts first when the governor allows it. */
  next: z.string().max(64).optional(),
  /** Why nothing starts right now (unset while a start can go ahead). */
  holding: AutopilotHoldReason.optional(),
  /** With `holding: 'usage_ceiling'`: the account's tightest plan window (0..1), for "Plan usage 84%, ceiling 80%". */
  usage: z.number().min(0).max(1).optional(),
  /** With `holding: 'main_failing'`: the name of a declared check that fails on main ("Test"). */
  mainFailing: z.string().max(100).optional(),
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
  /** Autopilot agents of this board still on the Wall and working (running, starting or queued). */
  running: z.number().int().nonnegative(),
  /** Starts from this board today (local day). */
  startsToday: z.number().int().nonnegative(),
});
export type AutopilotBoardStatus = z.infer<typeof AutopilotBoardStatus>;

export const AutopilotStatus = z.object({
  paused: z.boolean(),
  boards: z.array(AutopilotBoardStatus),
});
export type AutopilotStatus = z.infer<typeof AutopilotStatus>;

/** What the board header says about a hold, in plain words. */
export function autopilotHoldText(reason: AutopilotHoldReason, opts: { usageCeiling?: number; mainFailing?: string } = {}): string {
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
      return 'too many agents wait for your review';
    case 'paused':
      return 'Autopilot is paused';
    case 'nothing_eligible':
      return 'no card is ready';
    case 'untrusted':
      return 'the project is not trusted';
    case 'signed_out':
      return 'the Claude Code CLI is not signed in (sign in from Settings › Claude Code)';
    case 'main_failing':
      return opts.mainFailing ? `main fails ${opts.mainFailing}` : 'main fails a check';
  }
}
