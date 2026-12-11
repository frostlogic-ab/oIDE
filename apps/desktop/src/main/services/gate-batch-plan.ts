/**
 * Gate batches (ADR 0050, wiki verification.md › Gate batches): which waiting gate runs of one project to check
 * together on one stacked tree, how many, and whether to hold a free check slot for a moment so more can join.
 *
 * A pure function: no fs, no git, no timers, no clock. Every input is a parameter (`now` included), so the caller
 * (the gate's run queue) decides when to ask again: at `waitUntil`, or when a submission, a slot or a builder's
 * turn changes.
 *
 * Rules:
 * - Only runs with the same accepted list hash and the same base go together; the oldest waiting run picks the group.
 * - A run marked `neverBatch` (a fixer of a failing main, work that touches paths that always need a person or that
 *   the package.json rule flags, or one that conflicted when stacked) runs alone. A fixer goes first.
 * - The batch size shrinks as the recent failure rate grows (`batchSizeFor`): a failed batch costs extra runs to
 *   pin the failure on one member, so a high rate makes small batches cheaper.
 * - With fewer runs waiting than that size, a free slot is held only while builders of the project work on a turn
 *   or its Autopilot cards are about to start (with an agent slot left for them), never longer than `holdBoundMs`
 *   after the oldest run was submitted.
 * - One waiting run with nothing coming starts alone at once.
 */

/** One gate run of the project waiting for a check slot. */
export interface WaitingGateRun {
  agentId: string;
  /** The hash of the accepted checks list the run would use (ADR 0033). */
  listHash: string;
  /** The branch the work lands on (its base): members are stacked onto it, so a batch has one. */
  base: string;
  /** When the agent submitted (ms since the epoch). */
  submittedAt: number;
  /** Why this run is never checked with others (ADR 0050). Absent: it may join a batch. */
  neverBatch?: GateBatchExclusion;
}

/** Why a submission is never batched (ADR 0050 › Never batched). */
export type GateBatchExclusion =
  /** A fixer of a failing main (`fixesMain`): it runs alone and first. */
  | 'fixes-main'
  /** Its diff touches paths that always need a person, or the package.json rule flags it (ADR 0035). */
  | 'needs-person'
  /** It conflicted when stacked onto the others. */
  | 'conflicts';

/** One recent check outcome of the project's gate: a batch, or a single run (size 1). */
export interface GateCheckOutcome {
  /** Members checked together (1 for a run alone). */
  size: number;
  failed: boolean;
}

export interface GateBatchPlanInput {
  /** The project's gate runs waiting for a check slot, any order. */
  waiting: readonly WaitingGateRun[];
  /** Builders of the project working on a turn right now: their submits are likely soon. */
  buildersWorking: number;
  /** Autopilot cards eligible to start, across all boards, that will work in this project. */
  cardsEligible: number;
  /**
   * Agent slots those cards could start in soon: Max running for the whole computer, less the agents running and the
   * cards of other projects about to start. A card with no slot left is not coming soon.
   */
  agentSlots: number;
  /** Check slots free right now (the gate's limit minus the runs going). */
  freeSlots: number;
  /** The typical full run of the project's checks (`checks:typical:<projectId>`), in ms; undefined when unknown. */
  typicalRunMs: number | undefined;
  /** The project's last check outcomes (at most `RECENT_OUTCOMES` are read, newest last). */
  recent: readonly GateCheckOutcome[];
  /** The setting's cap (`gateBatchCap(gateBatchOf(settings, projectId))`): 1 turns batching off. */
  cap: number;
  /** Now, in ms since the epoch. */
  now: number;
}

export type GateBatchPlan =
  /** Check these runs together on one stacked tree (two or more, oldest first). */
  | { take: string[] }
  /** Hold the free slot: ask again at this time (or sooner, when something changes). `more`: the submissions it waits for. */
  | { waitUntil: number; more: number }
  /** Run this one alone, in its own worktree, as before batches. */
  | { alone: string }
  /** Nothing to start: no run waits, or no slot is free. */
  | { idle: true };

/** How many recent outcomes the failure rate is read from. */
export const RECENT_OUTCOMES = 20;
/** Fewer outcomes than this say nothing yet: the cap applies. */
export const MIN_OUTCOMES = 3;
/** The longest a free slot is held for more members, whatever the typical run. */
export const HOLD_MAX_MS = 3 * 60_000;

/**
 * Batch size by the estimated chance p that one member fails (ADR 0050 › Batch size): under 3 % the cap, under 10 % 4,
 * under 20 % 3, else 1 (no batches). With a failed batch costing one run per member to pin the failure, a batch of k
 * costs 1/k + 1 - (1 - p)^k runs per member; each row is that cost's optimum over most of its range, and within 0.03 of it everywhere.
 * From 20 % on, about half the batches fail and the saving is under a fifth of a run: not worth the second wait.
 */
export const SIZE_BY_FAILURE: readonly { below: number; size: number | 'cap' }[] = [
  { below: 0.03, size: 'cap' },
  { below: 0.1, size: 4 },
  { below: 0.2, size: 3 },
];

/**
 * The chance that one member fails, from recent outcomes of any size: with f the share of outcomes that failed and s
 * their mean size, 1 - (1 - f)^(1/s) (a batch of s passes when each of its members does). Undefined with fewer than
 * `MIN_OUTCOMES` outcomes.
 */
export function memberFailureRate(recent: readonly GateCheckOutcome[]): number | undefined {
  const last = recent.slice(-RECENT_OUTCOMES).filter((o) => Number.isFinite(o.size) && o.size >= 1);
  if (last.length < MIN_OUTCOMES) return undefined;
  const f = last.filter((o) => o.failed).length / last.length;
  const s = last.reduce((n, o) => n + o.size, 0) / last.length;
  return 1 - Math.pow(1 - f, 1 / s);
}

/** The batch size for a member failure rate under a cap (1 or more): the cap while the rate is unknown. */
export function batchSizeFor(rate: number | undefined, cap: number): number {
  const c = Math.max(1, Math.floor(cap));
  if (rate === undefined) return c;
  const row = SIZE_BY_FAILURE.find((r) => rate < r.below);
  if (!row) return 1;
  return row.size === 'cap' ? c : Math.min(c, row.size);
}

/** The longest a free slot is held for more members: a quarter of the typical run, at most `HOLD_MAX_MS`. */
export function holdBoundMs(typicalRunMs: number | undefined): number {
  if (typicalRunMs === undefined || !Number.isFinite(typicalRunMs) || typicalRunMs <= 0) return HOLD_MAX_MS;
  return Math.min(typicalRunMs / 4, HOLD_MAX_MS);
}

const byAge = (a: WaitingGateRun, b: WaitingGateRun): number => a.submittedAt - b.submittedAt || (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0);

/** The plan for the project's next free check slot (ADR 0050). */
export function planGateBatch(input: GateBatchPlanInput): GateBatchPlan {
  if (input.freeSlots < 1 || input.waiting.length === 0) return { idle: true };
  const waiting = [...input.waiting].sort(byAge);
  const fixer = waiting.find((w) => w.neverBatch === 'fixes-main');
  if (fixer) return { alone: fixer.agentId };
  const oldest = waiting[0]!;
  if (oldest.neverBatch) return { alone: oldest.agentId };

  const size = batchSizeFor(memberFailureRate(input.recent), input.cap);
  if (size <= 1) return { alone: oldest.agentId };
  const group = waiting.filter((w) => !w.neverBatch && w.listHash === oldest.listHash && w.base === oldest.base);
  if (group.length >= size) return { take: group.slice(0, size).map((w) => w.agentId) };

  const coming = input.buildersWorking + Math.min(input.cardsEligible, input.agentSlots);
  const until = oldest.submittedAt + holdBoundMs(input.typicalRunMs);
  if (coming > 0 && input.now < until) return { waitUntil: until, more: Math.min(coming, size - group.length) };
  return group.length >= 2 ? { take: group.map((w) => w.agentId) } : { alone: oldest.agentId };
}
