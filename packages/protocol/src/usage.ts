import { z } from 'zod';
import { AgentProvider, Id, TokenUsage } from './agent.js';
import { DispatchWaitReason } from './autopilot.js';
import { GateBatchEnd } from './gate-batch.js';
import { LocalLandingHold } from './local-landing.js';

/**
 * The Usage screen (status bar › Tokens today): how you work with oIDE over a range of days.
 * Everything is measured locally from oIDE's own store (token samples the CLI reports, agent rows);
 * nothing is asked of Anthropic. "Tokens" means input + output + cache read + cache creation, the
 * same sum the status bar shows.
 */
export const USAGE_RANGES = ['7d', '30d', '1y'] as const;
export const UsageRange = z.enum(USAGE_RANGES);
export type UsageRange = z.infer<typeof UsageRange>;
export const USAGE_RANGE_DAYS: Record<UsageRange, number> = { '7d': 7, '30d': 30, '1y': 365 };

const Count = z.number().int().nonnegative();

export const UsageStatsDay = z.object({
  /** Local calendar day, `YYYY-MM-DD`. */
  date: z.string(),
  tokens: TokenUsage,
  /** Agent sessions started that day. */
  sessions: Count,
});
export type UsageStatsDay = z.infer<typeof UsageStatsDay>;

/* ------------------------------------------------------------------ flow */

/**
 * Moments in an agent's flow from start (or a person's card approval) to merge, recorded by main in
 * the local `flow_events` table: ids, kinds, times and small numbers only (never titles, goals or
 * paths). Shown on the Usage screen's Flow section and the board header; never sent anywhere.
 *
 * - `started`: the agent first ran. `submitted`: each `review-submitted`.
 * - `gate_verified` / `gate_needs_person` / `gate_failed`: the verification gate (ADR 0036) ended Verified,
 *   passed but touching paths that always need a person (ADR 0035, never Verified), or handed over;
 *   `value` is its send-back rounds (0 = no send-back).
 * - `feedback_sent`: the user sent review feedback. `pr_opened`: oIDE created its pull request.
 * - `merged` (`value`: the agent's tokens then; `landing`, only when the landing queue merged it: `FlowLanding`) / `discarded` / `archived` (done, or archived by hand):
 *   it left the Wall that way.
 * - `card_started`: it was linked to a board card; `card_approved`: when a person approved that card
 *   (ADR 0037), recorded at link time with the approval's own time. Both carry the board and card ids.
 *   When Autopilot started it, `card_approved` also has `dispatch` (`FlowDispatch`): why it waited until then.
 * - `checks_flaky`: a gate's checks run ended with checks that failed, then passed on the rerun;
 *   `value` is how many.
 * - `not_branch`: a round on check failures not caused by the branch: the gate found them failing on
 *   main too and kept them from the agent (`base-failing`), or the agent answered a check-failure round
 *   with no change. `value` is 1.
 * - `budget_hit`: it went over its budget per card and oIDE paused it (`value`: 0 tokens, 1 working time).
 * - `setup`: its worktree setup ran (`.oide/setup` or the lockfile install); `value` is how long it took, in milliseconds.
 * - `checks_done`: a gate's checks run for this submission ended with an answer (alone or in a gate batch), so the
 *   reviewer could start: submit → checks done.
 * - `gate_batch`: a gate batch (ADR 0050) ended, its hunt for a culprit included; on its first member (oldest submit),
 *   with `gateBatch` (`FlowGateBatch`): how many it checked, the check runs it cost and how it ended.
 * - `slot_wait`: it left `queued` after waiting for a Max running slot (a first start, a resume); `value` is how long, in
 *   milliseconds. A reviewer's wait is written on its builder (reviewers stay out of the flow).
 * - `review_done`: a review of it ended; `value` is the milliseconds from `ReviewerService.start` to the verdict, or to
 *   the review's end without one (a fallback review included). Cancelled reviews are not written.
 * - `asked`: it left `needs-permission` or `has-question`; `value` is the milliseconds it waited for a person's answer.
 *   Waits are timed in memory (one cut short by a restart is not written) and only from one second up.
 * - `sent_back`: the verification gate sent the work back to the agent and the send was delivered; `value` says which
 *   step did: 0 = the checks, 1 = the reviewer, 2 = merge conflicts with main (a gated conflicts round). A failed send
 *   writes nothing. The `gate_*` value keeps the total rounds; this splits them.
 */
export const FLOW_EVENT_KINDS = ['started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started', 'checks_flaky', 'budget_hit', 'not_branch', 'setup', 'checks_done', 'gate_batch', 'slot_wait', 'review_done', 'asked', 'sent_back'] as const;
export const FlowEventKind = z.enum(FLOW_EVENT_KINDS);
export type FlowEventKind = z.infer<typeof FlowEventKind>;

/** A gate end's oIDE version (`0.42.1`, or `unknown` for a build whose version is not one). */
export const FlowOideVersion = z.string().regex(/^(?:\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.]{1,20})?|unknown)$/);
/** Characters of a checks-list hash a gate end keeps (`GateProducedBy.checksList.hash`, shortened). */
export const FLOW_CHECKS_HASH_LENGTH = 12;
/** A gate end's checks list: the start of its sha256. */
export const FlowChecksList = z.string().regex(/^[0-9a-f]{6,64}$/);

/**
 * Where an agent's time went between its first Verified and its merge by the landing queue ("Merge into main"):
 * - `waiting`: in the queue behind other agents;
 * - `holding`: the project's queue held (`FlowLanding.holds` says why), Pause included;
 * - `updating`: main merged into its branch; `checking`: the gate on that merged tree, or the checks of a batch it is in;
 * - `merging` into main, then `pushing` it;
 * - `out`: out of the queue: fixing failed checks or conflicts, or until a merge git refused is tried again.
 */
export const LANDING_STATES = ['waiting', 'holding', 'updating', 'checking', 'merging', 'pushing', 'out'] as const;
export const LandingState = z.enum(LANDING_STATES);
export type LandingState = z.infer<typeof LandingState>;

const landingParts = {
  /** Milliseconds per state; a state it was never in is absent. Adds up to Verified → merged. */
  ms: z.partialRecord(LandingState, Count),
  /** The `holding` part by reason. */
  holds: z.partialRecord(LocalLandingHold, Count),
  /** Times it was checked again before it merged, by the gate or in a batch (0: main was already in the branch). */
  checkRuns: Count,
};

/** One landing by the queue, kept on its `merged` flow event. Local only. */
export const FlowLanding = z.object(landingParts);
export type FlowLanding = z.infer<typeof FlowLanding>;

/** Verified → merged (and pushed, with "and push") of one landing. */
export function landingTotalMs(l: Pick<FlowLanding, 'ms'>): number {
  return LANDING_STATES.reduce((n, s) => n + (l.ms[s] ?? 0), 0);
}

/**
 * Why a card waited from its approval until Autopilot started it, kept on its `card_approved` flow event: milliseconds
 * per reason; a reason it never waited on is absent. Adds up to approval → start. Local only.
 */
export const FlowDispatch = z.object({ ms: z.partialRecord(DispatchWaitReason, Count) });
export type FlowDispatch = z.infer<typeof FlowDispatch>;

/** One gate batch, kept on its `gate_batch` flow event. Local only. */
export const FlowGateBatch = z.object({
  /** Submissions checked together (2 or more). */
  size: z.number().int().min(2).max(1000),
  /** Check runs it cost: its own, each smaller group's and each member's own run while its culprit was looked for. */
  runs: z.number().int().nonnegative().max(10_000),
  outcome: GateBatchEnd,
});
export type FlowGateBatch = z.infer<typeof FlowGateBatch>;

/**
 * Gate batches of a scope or a week: how many ended, the submissions they checked and the check runs they cost (runs per
 * submission: below 1, batching saved runs), and of those that answered (`cancelled` and `fell_back` do not), how many failed.
 */
export const FlowGateBatches = z.object({ batches: Count, submissions: Count, runs: Count, answered: Count, failed: Count });
export type FlowGateBatches = z.infer<typeof FlowGateBatches>;

const Ms = z.number().nonnegative();
const Spread = z.object({ median: Ms, p90: Ms, n: Count });
/** Timed waits of one kind: how many, their median and their sum, in milliseconds. */
export const FlowWaitTotal = z.object({ n: Count, medianMs: Ms, totalMs: Ms });
export type FlowWaitTotal = z.infer<typeof FlowWaitTotal>;

/** The flow numbers of one scope (overall, or one project). A spread is absent when the range has no data for it. */
export const FlowNumbers = z.object({
  /** Agents (on branch work) started in the range, by where they are now: merged, discarded, archived without a merge (done or by hand), still open. */
  outcome: z.object({ merged: Count, discarded: Count, closed: Count, open: Count }),
  /** Merges in the range. */
  shipped: Count,
  /** Card approved (or, without a card, agent started) → merged, of the merges in the range. */
  leadMs: Spread.extend({ fromApproval: Count }).optional(),
  /** Started → last submit before the merge, of the merges in the range. */
  workingMs: Spread.optional(),
  /** Ready for a person (last submit, or the gate's end) → the person's feedback or merge, of the waits that ended in the range. */
  waitingMs: Spread.optional(),
  /** Verification gate ends (Verified, needs a person, or handed over) in the range, and those Verified with no send-back. */
  gated: Count,
  firstPass: Count,
  /** Gate ends by send-back rounds: 0, 1, 2, 3 or more. */
  rounds: z.array(Count).length(4),
  /** Agents (cards) that went over their budget per card in the range, each counted once; absent when none. */
  budgetHits: Count.optional(),
  /** Tokens of each merged agent (subagents included), of the merges in the range. */
  tokensPerMerge: z.object({ median: Count, n: Count }).optional(),
  /** Checks that failed, then passed when the gate ran them once more (`checks_flaky`), in the range. Absent when none. */
  flaky: Count.optional(),
  /** Rounds on check failures not caused by the branch (`not_branch`), in the range. Absent when none. */
  notBranch: Count.optional(),
  /** Submit → the gate's checks done (`checks_done`), of the check runs that ended in the range. */
  checkedMs: Spread.optional(),
  /** Gate batches that ended in the range (`gate_batch`). Absent when none. */
  gateBatches: FlowGateBatches.optional(),
  /** Waits for a Max running slot (`slot_wait`, reviewers' on their builders) that ended in the range. Absent when none. */
  slotWaitMs: FlowWaitTotal.optional(),
  /** Reviews that ended in the range, review asked → verdict (`review_done`). Absent when none. */
  reviewMs: FlowWaitTotal.optional(),
  /** Waits for a person's answer (`needs-permission`, `has-question`: `asked`) that ended in the range. Absent when none. */
  askedMs: FlowWaitTotal.optional(),
});
export type FlowNumbers = z.infer<typeof FlowNumbers>;

/**
 * Stages of a merged card's lead time (Usage › Flow, "Where the time went"), in the order work goes through them:
 * - `before_start`: the card approved → the agent's first run;
 * - `setup`: its worktree setup (`setup`); `slot_wait`: waiting for a Max running slot (`slot_wait`);
 * - `working`: what is left of the lead time (the agent at work, and any time no event accounts for);
 * - `checks`: each submit → its gate checks done (`checks_done`); `review`: its reviews (`review_done`);
 * - `waiting_for_you`: waits for a person's answer (`asked`), and each gate end that needed a person → feedback or merge;
 * - `landing`: its first Verified → merged.
 * Where two overlap, one instant counts once: landing first, then waiting for you, slot, setup, checks, review, before the start.
 */
export const FLOW_STAGES = ['before_start', 'setup', 'slot_wait', 'working', 'checks', 'review', 'waiting_for_you', 'landing'] as const;
export const FlowStage = z.enum(FLOW_STAGES);
export type FlowStage = z.infer<typeof FlowStage>;

/** One project's merged cards in the range: how many, their mean lead time and the mean per card in each stage (absent: none in it). The stages add up to the mean lead time. */
export const FlowStages = z.object({ n: Count, leadMeanMs: Ms, meanMs: z.partialRecord(FlowStage, Ms) });
export type FlowStages = z.infer<typeof FlowStages>;

/** The queue landings of one project in the range: Verified → merged, and its parts summed over those landings. */
export const FlowLandings = z.object({ totalMs: Spread, ...landingParts });
export type FlowLandings = z.infer<typeof FlowLandings>;

export const UsageFlowWeek = z.object({
  /** Local calendar day the week starts on (Monday, or the range's first day), `YYYY-MM-DD`. */
  start: z.string(),
  merged: Count,
  /** Median lead time of that week's merges. */
  leadMs: Ms.optional(),
  gated: Count,
  firstPass: Count,
  /** Flaky checks that week (absent when none). */
  flaky: Count.optional(),
  /** Rounds on failures not caused by the branch that week (absent when none). */
  notBranch: Count.optional(),
  /** Agent setups that ran that week (`setup` events): how many, their median and their sum (absent when none). */
  setup: z.object({ n: Count, medianMs: Ms, totalMs: Ms }).optional(),
  /** Gate batches that ended that week (absent when none). */
  gateBatches: FlowGateBatches.optional(),
});
export type UsageFlowWeek = z.infer<typeof UsageFlowWeek>;

/** Gate ends in the range under one oIDE version or one checks list: how many, and how many Verified with no send-back. */
const GateSplit = z.object({ gated: Count, firstPass: Count });

export const UsageFlow = FlowNumbers.extend({
  weeks: z.array(UsageFlowWeek),
  /** Per project with any flow in the range, most merges first. No `projectId`: removed or unknown. */
  projects: z.array(
    FlowNumbers.extend({
      projectId: Id.optional(),
      name: z.string(),
      /** Merges the landing queue made in the range; absent when it made none. */
      landings: FlowLandings.optional(),
      /** Where the lead time of its merges in the range went, stage by stage; absent when none merged. */
      stages: FlowStages.optional(),
    }),
  ),
  /**
   * Gate ends in the range by the oIDE version that ran them, newest version first; no `version`: gate ends
   * from before oIDE recorded it. Always over every version, so the filter can offer them all. Absent when no gate ended.
   */
  versions: z.array(GateSplit.extend({ version: FlowOideVersion.optional() })).optional(),
  /** Gate ends in the range by the checks list they used (short hash), most first; no `list`: none recorded or no list. Follows the filter. Absent when no gate ended. */
  checksLists: z.array(GateSplit.extend({ list: FlowChecksList.optional() })).optional(),
  /**
   * The oIDE version the numbers are filtered to (`usage.stats { oideVersion }`): only gate ends that version
   * ran count, and only the agents with one of them.
   */
  oideVersion: FlowOideVersion.optional(),
});
export type UsageFlow = z.infer<typeof UsageFlow>;

/** The board header's quiet line: the board's cards merged in the last 30 days. */
export const BoardFlow = z.object({
  shipped: Count,
  /** Median lead time of those merges, and where it runs from: a person's approval for every one, the agent's start for every one, or some of each. */
  medianLeadMs: Ms.optional(),
  leadFrom: z.enum(['approval', 'start', 'mixed']).optional(),
});
export type BoardFlow = z.infer<typeof BoardFlow>;

/**
 * A file that conflicted often (Usage › Flow, "Conflict hotspots", ADR 0038 amendment 2026-12-02): how many
 * times over the last 30 days merging main into an agent's branch, or a branch into main, conflicted in it,
 * and how many of those oIDE resolved by keeping both sides. Local only; never sent.
 */
export const ConflictHotspot = z.object({
  path: z.string(),
  /** No `projectId`: a removed project. */
  projectId: Id.optional(),
  project: z.string().optional(),
  count: Count,
  keptBoth: Count,
  lastAt: z.number(),
});
export type ConflictHotspot = z.infer<typeof ConflictHotspot>;

export const UsageStats = z.object({
  range: UsageRange,
  /** One entry per day of the range, oldest first, today last. */
  days: z.array(UsageStatsDay),
  totals: TokenUsage,
  /** Total tokens of the same number of days just before the range (for the change). */
  previousTotal: Count,
  sessions: z.object({
    total: Count,
    merged: Count,
    discarded: Count,
    completed: Count,
    errored: Count,
    /** Started in their own git worktree. */
    inWorktree: Count,
    /** Part of a parallel-attempts group. */
    parallel: Count,
    subagents: Count,
    /** Median time from start to end, of the sessions that ended. */
    medianMs: z.number().nonnegative().optional(),
  }),
  /** Sessions and tokens per project, most tokens first. No `projectId`: a removed project or unknown. */
  projects: z.array(z.object({ projectId: Id.optional(), name: z.string(), sessions: Count, tokens: Count })),
  /** Tokens per model as the CLI named it, most first. */
  models: z.array(z.object({ model: z.string(), tokens: Count })),
  /** Sessions started per local hour of day (0-23). */
  hours: z.array(Count).length(24),
  /** Sessions started per weekday, Monday first. */
  weekdays: z.array(Count).length(7),
  /** Days with any tokens or sessions. */
  activeDays: Count,
  longestStreak: Count,
  /** Consecutive active days ending today (or yesterday, if today has nothing yet). */
  currentStreak: Count,
  busiestDay: z.object({ date: z.string(), tokens: Count }).optional(),
  /** Flow numbers (lead time, first-pass yield, fix rounds, …): see `UsageFlow`. */
  flow: UsageFlow.optional(),
  /** The files that conflicted most often over the last 30 days, whatever the range (at most 10, most first). Absent when none. */
  conflictHotspots: z.array(ConflictHotspot).max(10).optional(),
});
export type UsageStats = z.infer<typeof UsageStats>;

export function tokenSum(u: TokenUsage): number {
  return u.input + u.output + u.cacheRead + u.cacheCreation;
}

/* ------------------------------------------------------- per subscription */

/**
 * A plan a token or a plan-usage reading counts against (Usage › Per subscription): a Claude Code account
 * (`claude:default`, `claude:acc-…`, ADR 0021), or the sign-in of another agent CLI (`codex`, `antigravity`).
 * The same mapping as `UsageRepo.totalsByAccount` and `plan_usage_samples.subscription`.
 */
export const SubscriptionKey = z.string().regex(/^(claude:(default|acc-[a-z0-9]{6,32})|codex|antigravity)$/, 'Not a valid subscription');
export type SubscriptionKey = z.infer<typeof SubscriptionKey>;

const Rate = z.number().nonnegative();

/** One day (one week in the year view) of one subscription. Rates are per active hour. */
export const SubscriptionBucket = z.object({
  /** Epoch ms the bucket starts at (a local midnight) and ends at (the next bucket's start). */
  start: z.number(),
  end: z.number(),
  /** Short label for the axis: `Tue 15` for a day, `14 Dec` (the first day) for a week. */
  label: z.string().max(32),
  /** Hour slots in the bucket with any tokens on this subscription. */
  activeHours: Count,
  /** Input + output + cache read + cache creation, over `activeHours` (0 when none). */
  tokensPerHour: Rate,
  /** Cache-read tokens over `activeHours`; never above `tokensPerHour`. */
  cacheReadPerHour: Rate,
  /**
   * Percentage points of the selected plan window used in the bucket, over `activeHours`. Absent (never 0) when the
   * bucket has no reading of that window, or no active hour.
   */
  burnPerHour: Rate.optional(),
});
export type SubscriptionBucket = z.infer<typeof SubscriptionBucket>;

export const SubscriptionUsage = z.object({
  range: UsageRange,
  /**
   * Subscriptions with any tokens or plan readings in the range, plus every configured Claude Code account (default
   * first, Settings order), then removed accounts, Codex and Antigravity. `windows`: plan windows with readings in the
   * range (none for Antigravity, whose CLI reports no plan usage).
   */
  subscriptions: z.array(z.object({ key: SubscriptionKey, label: z.string(), provider: AgentProvider, windows: z.array(z.string().max(64)) })),
  /** The subscription the series are for: the one asked for, else the one with the most tokens in the range. */
  key: SubscriptionKey.optional(),
  /** The plan window burn is measured on: the one asked for when the subscription has it, else `seven_day`, else its longest. */
  window: z.string().max(64).optional(),
  /** Oldest first, the last one today's (this week's). Empty for a subscription oIDE knows nothing of. */
  buckets: z.array(SubscriptionBucket),
  /** Over the whole range: summed tokens (burn) over summed active hours; `burnPerHour` over the buckets that have one. */
  averages: z.object({ tokensPerHour: Rate, cacheReadPerHour: Rate, burnPerHour: Rate.optional() }),
  /** Reset times (epoch ms) of the window that fall in the range, oldest first. */
  resets: z.array(z.number()),
  /**
   * Per-subscription samples are kept 90 days (older ones are rolled up without an account): in the year view the
   * buckets start here (epoch ms of a local midnight), not a year ago.
   */
  historyFrom: z.number().optional(),
});
export type SubscriptionUsage = z.infer<typeof SubscriptionUsage>;
