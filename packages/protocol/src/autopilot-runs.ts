/**
 * Past runs on the Autopilot line (wiki autopilot.md › Past runs): for a range and a project, how many runs went
 * through each stage of the line, how long they stayed, how often each loop was taken, and the runs themselves with
 * their steps. Main builds it from the local `flow_events` trails and the agents' rows (`autopilot.runs`). Local only:
 * titles go to this window only; no telemetry event, MCP tool or extension API reaches it.
 */
import { z } from 'zod';
import { AgentProvider, Id } from './agent.js';
import { LineEdgeKind, LineNode } from './autopilot-line.js';

const Count = z.number().int().nonnegative();
const Ms = z.number().nonnegative();
const At = z.number().int().nonnegative();

/** How many runs past runs list at most (newest first); `more` says there were others. */
export const LINE_RUNS_LIMIT = 200;

/** Who started a run: Autopilot (`spec.autopilot`), a schedule (`spec.schedule`) or a person by hand. */
export const LINE_RUN_STARTERS = ['autopilot', 'schedule', 'hand'] as const;
export const LineRunStarter = z.enum(LINE_RUN_STARTERS);
export type LineRunStarter = z.infer<typeof LineRunStarter>;

/** How a run ended: merged, discarded, archived without a merge, or still open. */
export const LINE_RUN_OUTCOMES = ['merged', 'discarded', 'archived', 'open'] as const;
export const LineRunOutcome = z.enum(LINE_RUN_OUTCOMES);
export type LineRunOutcome = z.infer<typeof LineRunOutcome>;

/** How the run's last verification gate ended. */
export const LineRunGate = z.enum(['verified', 'needs_person', 'failed']);
export type LineRunGate = z.infer<typeof LineRunGate>;

/**
 * One move of a run along the line: the stage it entered, by which kind of edge, when, and (for a stage, not a
 * milestone) how long until its next step (or until the cut, for an open run's last step).
 */
export const LineRunStep = z.object({ node: LineNode, kind: LineEdgeKind, at: At, ms: Ms.optional() });
export type LineRunStep = z.infer<typeof LineRunStep>;

export const LineRun = z.object({
  agentId: Id,
  projectId: Id,
  boardId: Id.optional(),
  cardId: z.string().min(1).max(64).optional(),
  /** The agent's title (archived agents included). Local only. */
  title: z.string(),
  /** The card's title from `spec.autopilot`. Local only. */
  cardTitle: z.string().optional(),
  provider: AgentProvider,
  startedBy: LineRunStarter,
  approvedAt: At.optional(),
  startedAt: At.optional(),
  /** Its merge, discard or archive; absent while open. */
  endedAt: At.optional(),
  outcome: LineRunOutcome,
  gate: LineRunGate.optional(),
  /** Send-back rounds in all: the sum of `sentBack`. */
  rounds: Count,
  /**
   * Send-backs by the step that sent them (`sent_back` flow events); `unknown`: gate rounds recorded before those
   * events existed.
   */
  sentBack: z.object({ checks: Count, review: Count, conflicts: Count, unknown: Count }),
  /**
   * From the approval (or, without a card, the start) to the merge, or to the cut of a run that did not merge: its
   * discard, its archive, or now while open. `msByNode` adds up to it.
   */
  leadMs: Ms.optional(),
  /** Milliseconds in each stage (dispatch, setup, build, checks, review, needs_you, landing); absent: none. */
  msByNode: z.partialRecord(LineNode, Ms),
  steps: z.array(LineRunStep),
});
export type LineRun = z.infer<typeof LineRun>;

export const LineNodeRuns = z.object({
  /** Runs that reached the stage. */
  runs: Count,
  /** Of the runs that spent time in it: the median and 90th percentile of that time. */
  medianMs: Ms.optional(),
  p90Ms: Ms.optional(),
});
export type LineNodeRuns = z.infer<typeof LineNodeRuns>;

export const AutopilotRuns = z.object({
  from: At,
  to: At,
  /** Per stage, over every run of the range (not only the listed ones). */
  nodes: z.partialRecord(LineNode, LineNodeRuns),
  /** How often each edge of `LINE_EDGES` was taken (by id); `flow` edges once per run that took them. */
  edges: z.array(z.object({ id: z.string().min(1).max(64), n: Count })),
  outcomes: z.object({ merged: Count, discarded: Count, archived: Count, open: Count }),
  /** Newest first (by approval, else start), at most `LINE_RUNS_LIMIT`. */
  runs: z.array(LineRun).max(LINE_RUNS_LIMIT),
  more: z.boolean(),
});
export type AutopilotRuns = z.infer<typeof AutopilotRuns>;
