/**
 * Past runs on the Autopilot line (wiki autopilot.md › Past runs): for a range and a project, how many runs went
 * through each stage of the line, how long they stayed, how often each loop was taken, and the runs themselves with
 * their steps. Main builds it from the local `flow_events` trails and the agents' rows (`autopilot.runs`). Local only:
 * titles go to this window only; no telemetry event, MCP tool or extension API reaches it.
 */
import { z } from 'zod';
import { AgentProvider, Id, type AgentSummary } from './agent.js';
import { DISPATCH_WAIT_REASONS, DispatchWaitReason } from './autopilot.js';
import { LINE_EDGES, LineEdgeKind, LineNode, lineNodeOf } from './autopilot-line.js';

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
  /**
   * Why it waited on Dispatch: milliseconds per reason, a wait for a running slot after the start under `no_slot`. Never
   * more than `msByNode.dispatch`; what is missing from it was not recorded (`dispatchUnrecordedMs`). Absent: nothing was.
   */
  dispatch: z.partialRecord(DispatchWaitReason, Ms).optional(),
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

/** What the reasons a card waited on come down to: another card, something that held it (a setting, a person, oIDE), a slot. */
export const DISPATCH_WAIT_GROUPS = ['blocked', 'held', 'slot'] as const;
export const DispatchWaitGroup = z.enum(DISPATCH_WAIT_GROUPS);
export type DispatchWaitGroup = z.infer<typeof DispatchWaitGroup>;

export function dispatchWaitGroup(reason: DispatchWaitReason): DispatchWaitGroup {
  return reason === 'blocked' ? 'blocked' : reason === 'no_slot' || reason === 'gate_reserve' ? 'slot' : 'held';
}

/** Why the runs of a range waited on Dispatch. `ms` and `unrecordedMs` add up to their `msByNode.dispatch`. */
export const LineDispatch = z.object({
  ms: z.partialRecord(DispatchWaitReason, Ms),
  /** Runs that waited on each reason; a run can count under several. */
  runs: z.partialRecord(DispatchWaitReason, Count),
  /** Runs that waited on any reason of a group, each once. */
  groupRuns: z.partialRecord(DispatchWaitGroup, Count),
  /** Dispatch time with no reason: runs from before the reasons were recorded, and short gaps. */
  unrecordedMs: Ms,
  /** Runs with such time. */
  unrecordedRuns: Count,
});
export type LineDispatch = z.infer<typeof LineDispatch>;

/** The part of a run's Dispatch time no reason was recorded for. */
export function dispatchUnrecordedMs(r: Pick<LineRun, 'dispatch' | 'msByNode'>): number {
  const recorded = Object.values(r.dispatch ?? {}).reduce((a, b) => a + b, 0);
  return Math.max(0, (r.msByNode.dispatch ?? 0) - recorded);
}

/** The Dispatch waits of runs, summed. Undefined when none of them spent time there. */
export function dispatchTotals(runs: Iterable<Pick<LineRun, 'dispatch' | 'msByNode'>>): LineDispatch | undefined {
  const out: LineDispatch = { ms: {}, runs: {}, groupRuns: {}, unrecordedMs: 0, unrecordedRuns: 0 };
  let any = false;
  for (const r of runs) {
    if (!r.msByNode.dispatch) continue;
    any = true;
    const groups = new Set<DispatchWaitGroup>();
    for (const reason of DISPATCH_WAIT_REASONS) {
      const ms = r.dispatch?.[reason];
      if (!ms) continue;
      out.ms[reason] = (out.ms[reason] ?? 0) + ms;
      out.runs[reason] = (out.runs[reason] ?? 0) + 1;
      groups.add(dispatchWaitGroup(reason));
    }
    for (const g of groups) out.groupRuns[g] = (out.groupRuns[g] ?? 0) + 1;
    const left = dispatchUnrecordedMs(r);
    if (left > 0) {
      out.unrecordedMs += left;
      out.unrecordedRuns++;
    }
  }
  return any ? out : undefined;
}

export const AutopilotRuns = z.object({
  from: At,
  to: At,
  /** Per stage, over every run of the range (not only the listed ones). */
  nodes: z.partialRecord(LineNode, LineNodeRuns),
  /** Why cards waited on Dispatch, over every run of the range; absent when none waited there. */
  dispatch: LineDispatch.optional(),
  /** How often each edge of `LINE_EDGES` was taken (by id); `flow` edges once per run that took them. */
  edges: z.array(z.object({ id: z.string().min(1).max(64), n: Count })),
  outcomes: z.object({ merged: Count, discarded: Count, archived: Count, open: Count }),
  /** Newest first (by approval, else start), at most `LINE_RUNS_LIMIT`. */
  runs: z.array(LineRun).max(LINE_RUNS_LIMIT),
  more: z.boolean(),
});
export type AutopilotRuns = z.infer<typeof AutopilotRuns>;

/**
 * The Autopilot line in one project, as `project_status` reports it (wiki orchestrator.md › The feature map and project
 * status): the last 7 days of `autopilot.runs` (its own answer, never a second count) in a few numbers, and the live
 * agents on each stage. Absent for a project with no Autopilot run in the last 7 days.
 */
export interface StatusLine {
  range: '7d';
  /** Runs in the range, every outcome (`outcomes` added up). */
  runs: number;
  merged: number;
  /** Still open (not merged, discarded or archived). */
  open: number;
  /** The median lead time of the merged runs (approval, else start, to merge); absent with none merged. */
  medianLeadMs?: number;
  /**
   * The stage the runs spent the most time in (the bottleneck the screen shades): its share of all their time (0..1,
   * two decimals) and the stage's median. Absent when no run spent time anywhere.
   */
  mostTime?: { stage: LineNode; share: number; medianMs?: number };
  /** Send-backs by the step that sent them, over the runs (`unknown`: rounds recorded before the step was). */
  sentBack: LineRun['sentBack'];
  /** How many edges of each kind the runs took, by edge id (`checks-build`, `review-build`, `review-needs_you`, …). */
  loops: Record<string, number>;
  /** Live agents of the project on each stage now (`lineNodeOf`), any starter: as the screen's markers. */
  live: Partial<Record<LineNode, number>>;
  /** More than `LINE_RUNS_LIMIT` runs: times and send-backs cover the newest `LINE_RUNS_LIMIT`. */
  more?: true;
}

/**
 * `project_status`'s `line` part from an `autopilot.runs` answer (range `7d`, `startedBy: 'autopilot'`, the project)
 * and the project's live agents. Times and send-backs come from the listed runs, as the screen's own stats do.
 * Undefined when the answer holds no run.
 */
export function lineSummary(data: AutopilotRuns, liveAgents: readonly AgentSummary[]): StatusLine | undefined {
  const o = data.outcomes;
  const runs = o.merged + o.discarded + o.archived + o.open;
  if (runs === 0) return undefined;
  const totals = new Map<LineNode, number>();
  let all = 0;
  const sentBack = { checks: 0, review: 0, conflicts: 0, unknown: 0 };
  const leads: number[] = [];
  for (const r of data.runs) {
    for (const [n, ms] of Object.entries(r.msByNode) as Array<[LineNode, number]>) {
      totals.set(n, (totals.get(n) ?? 0) + ms);
      all += ms;
    }
    sentBack.checks += r.sentBack.checks;
    sentBack.review += r.sentBack.review;
    sentBack.conflicts += r.sentBack.conflicts;
    sentBack.unknown += r.sentBack.unknown;
    if (r.outcome === 'merged' && r.leadMs !== undefined) leads.push(r.leadMs);
  }
  let mostTime: StatusLine['mostTime'];
  if (all > 0) {
    let best: LineNode | undefined;
    for (const [n, ms] of totals) if (best === undefined || ms > totals.get(best)!) best = n;
    const median = data.nodes[best!]?.medianMs;
    mostTime = { stage: best!, share: Math.round((totals.get(best!)! / all) * 100) / 100, ...(median !== undefined ? { medianMs: median } : {}) };
  }
  leads.sort((a, b) => a - b);
  const loops: Record<string, number> = {};
  for (const e of data.edges) {
    const def = LINE_EDGES.find((d) => d.id === e.id);
    if (def && def.kind !== 'flow') loops[e.id] = e.n;
  }
  const live: StatusLine['live'] = {};
  for (const a of liveAgents) {
    const node = lineNodeOf(a);
    if (node) live[node] = (live[node] ?? 0) + 1;
  }
  return {
    range: '7d',
    runs,
    merged: o.merged,
    open: o.open,
    // Nearest-rank median, as `lineRuns` takes its stage medians.
    ...(leads.length ? { medianLeadMs: leads[Math.max(0, Math.ceil(0.5 * leads.length) - 1)]! } : {}),
    ...(mostTime ? { mostTime } : {}),
    sentBack,
    loops,
    live,
    ...(data.more ? { more: true as const } : {}),
  };
}
