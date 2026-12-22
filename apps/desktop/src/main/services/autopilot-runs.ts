import { DISPATCH_WAIT_REASONS, LINE_EDGES, LINE_NODES, LINE_RUNS_LIMIT, dispatchTotals, type AgentProvider, type AgentSpec, type AutopilotRuns, type FlowDispatch, type FlowStage, type LineEdgeKind, type LineNode, type LineRun, type LineRunStep, type UsageRange } from '@oide/protocol';
import { localOffsetMs, type FlowEvent, type Store } from '@oide/store';
import { rangeStart } from './usage-stats.js';
import { stagesOf, trails, type Trail } from './usage-flow.js';

/**
 * Past runs on the Autopilot line (wiki autopilot.md › Past runs): each agent's `flow_events` trail turned into the
 * line's stages and edges. Time per stage reuses Usage › Flow's `stagesOf` (its numbers stay as they are); the steps
 * and edges come from the trail's events in order. Pure but for `autopilotRuns`, the store reader. Local only: titles
 * go to the window that asked, never to telemetry, an MCP tool or an extension.
 */

/** What a run needs of the agent's row (`AgentRecord`, archived agents included). */
export interface LineAgent {
  id: string;
  projectId: string;
  title: string;
  spec: Partial<Pick<AgentSpec, 'provider' | 'autopilot' | 'schedule' | 'workIn' | 'reviewOf' | 'artifactId' | 'purpose' | 'boardPlan'>>;
}

export interface LineRunsOptions {
  from: number;
  to: number;
  now: number;
  projectId?: string | undefined;
  /** `autopilot` (default): agents whose spec has `autopilot`; `any` adds schedule and hand-started branch agents. */
  startedBy?: 'autopilot' | 'any' | undefined;
  /**
   * `event` (default, a range): every run with a flow event in `[from, to]`. `began` (a window, Before and after): only
   * the runs that began (approval, else start, else first event) in `[from, to)`, so a run counts on one side of a change.
   */
  match?: 'event' | 'began' | undefined;
}

/** Usage › Flow's stages on the line's. */
const NODE_OF_STAGE: Record<FlowStage, LineNode> = {
  before_start: 'dispatch',
  slot_wait: 'dispatch',
  setup: 'setup',
  working: 'build',
  checks: 'checks',
  review: 'review',
  waiting_for_you: 'needs_you',
  landing: 'landing',
};

/** Milestones: entered, never stayed in. */
const MILESTONES: ReadonlySet<LineNode> = new Set(['approved', 'verified', 'shipped', 'closed']);

const EDGE_IDS: ReadonlySet<string> = new Set(LINE_EDGES.map((e) => e.id));
const FLOW_EDGE_IDS: ReadonlySet<string> = new Set(LINE_EDGES.filter((e) => e.kind === 'flow').map((e) => e.id));

/** A branch agent that works a card or a goal: not a reviewer, an artifact agent, a board planner or a video export. */
function isBranchAgent(a: LineAgent): boolean {
  const s = a.spec;
  if (s.reviewOf || s.artifactId || s.boardPlan || s.purpose) return false;
  return s.workIn === undefined || s.workIn === 'worktree-from-main' || s.workIn === 'worktree-from-current';
}

const starterOf = (a: LineAgent): LineRun['startedBy'] => (a.spec.autopilot ? 'autopilot' : a.spec.schedule ? 'schedule' : 'hand');

/** Nearest-rank percentile of sorted values (p in 0..1), as Usage › Flow. */
const rank = (sorted: readonly number[], p: number): number => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;

interface Walk {
  steps: LineRunStep[];
  /** Edge id → times taken by this run (flow edges at most once). */
  edges: Map<string, number>;
  sentBack: LineRun['sentBack'];
  gate?: LineRun['gate'];
  reachedVerified: boolean;
}

/** Events the walk reads, with the starts of timed spans (setup, review) placed at their own time. */
type WalkEvent = FlowEvent | { kind: 'setup_start' | 'review_start'; at: number };

/**
 * The run's steps along the line, the edges they took and its send-backs by step. Rounds a gate end counts beyond
 * the `sent_back` events since the gate end before it were recorded before those events existed: `unknown`.
 */
function walk(events: readonly FlowEvent[], end: number | undefined, now: number): Walk {
  const list: WalkEvent[] = [];
  for (const e of events) {
    if (e.kind === 'setup' && e.value) list.push({ kind: 'setup_start', at: Math.max(0, e.at - e.value) });
    if (e.kind === 'review_done' && e.value) list.push({ kind: 'review_start', at: Math.max(0, e.at - e.value) });
    list.push(e);
  }
  // Stable: events at the same time keep their recorded order.
  list.sort((a, b) => a.at - b.at);

  const w: Walk = { steps: [], edges: new Map(), sentBack: { checks: 0, review: 0, conflicts: 0, unknown: 0 }, reachedVerified: false };
  const take = (id: string) => {
    if (EDGE_IDS.has(id)) w.edges.set(id, (w.edges.get(id) ?? 0) + 1);
  };
  let cur: LineNode | undefined;
  const go = (node: LineNode, kind: LineEdgeKind, at: number) => {
    if (kind === 'flow' && cur !== undefined && FLOW_EDGE_IDS.has(`${cur}-${node}`) && !w.edges.has(`${cur}-${node}`)) take(`${cur}-${node}`);
    w.steps.push({ node, kind, at });
    cur = node;
  };
  const early = () => cur === undefined || cur === 'approved' || cur === 'dispatch';
  let approved = false;
  let sentSinceGate = 0;
  let retried = false;
  let ended = false;
  for (const e of list) {
    if (ended) break;
    switch (e.kind) {
      case 'card_approved':
        if (approved || !early()) break;
        approved = true;
        go('approved', 'flow', e.at);
        go('dispatch', 'flow', e.at);
        break;
      case 'setup_start':
        if (early()) go('setup', 'flow', e.at);
        break;
      case 'setup':
        if (cur === 'setup') go('build', 'flow', e.at);
        break;
      case 'started':
        if (early()) go('build', 'flow', e.at);
        break;
      case 'submitted':
        if (cur !== 'checks' && cur !== 'review') go('checks', 'flow', e.at);
        break;
      case 'review_start':
        if (cur === 'checks') go('review', 'flow', e.at);
        break;
      case 'sent_back': {
        const by = e.value === 1 ? 'review' : e.value === 2 ? 'conflicts' : 'checks';
        w.sentBack[by]++;
        sentSinceGate++;
        if (cur === 'landing') {
          retried = true;
          take('landing-build');
          go('build', 'retry', e.at);
        } else {
          take(`${by === 'review' ? 'review' : 'checks'}-build`);
          go('build', 'send_back', e.at);
        }
        break;
      }
      case 'gate_verified':
      case 'gate_needs_person':
      case 'gate_failed': {
        w.sentBack.unknown += Math.max(0, (e.value ?? 0) - sentSinceGate);
        sentSinceGate = 0;
        if (e.kind === 'gate_verified') {
          w.gate = 'verified';
          w.reachedVerified = true;
          go('verified', 'flow', e.at);
          go('landing', 'flow', e.at);
        } else {
          w.gate = e.kind === 'gate_needs_person' ? 'needs_person' : 'failed';
          take(`${cur === 'review' ? 'review' : 'checks'}-needs_you`);
          go('needs_you', 'hand_over', e.at);
        }
        break;
      }
      case 'feedback_sent':
        if (cur === 'needs_you') {
          take('needs_you-build');
          go('build', 'feedback', e.at);
        }
        break;
      case 'merged':
        // A landing that spent time `out` went back to the builder (conflicts or a failed re-check).
        if (!retried && e.landing?.ms.out) take('landing-build');
        if (cur !== 'landing' && cur !== undefined && !MILESTONES.has(cur)) go('landing', 'flow', e.at);
        go('shipped', 'flow', e.at);
        ended = true;
        break;
      case 'discarded':
      case 'archived':
        if (cur !== undefined) take(`${cur}-closed`);
        go('closed', 'close', e.at);
        ended = true;
        break;
    }
  }
  // A stage's time: until the next step, or until the cut (now) for an open run's last one.
  for (let i = 0; i < w.steps.length; i++) {
    const s = w.steps[i]!;
    if (MILESTONES.has(s.node)) continue;
    const next = w.steps[i + 1]?.at ?? end ?? now;
    if (next >= s.at) s.ms = next - s.at;
  }
  return w;
}

/**
 * Why a run waited on Dispatch: its recorded reasons (`FlowDispatch`, approval → start), cut in proportion when they
 * exceed the time before its start, and its waits for a running slot after the start under `no_slot`. Undefined: nothing recorded.
 */
function dispatchOf(recorded: FlowDispatch | undefined, parts: Partial<Record<FlowStage, number>>): LineRun['dispatch'] {
  const out: NonNullable<LineRun['dispatch']> = {};
  const before = parts.before_start ?? 0;
  const reasons = DISPATCH_WAIT_REASONS.filter((r) => recorded?.ms[r]);
  const total = reasons.reduce((n, r) => n + recorded!.ms[r]!, 0);
  let left = Math.min(total, before);
  // Largest first, so what rounding leaves over goes to the smallest, never past the whole.
  reasons.sort((a, b) => recorded!.ms[b]! - recorded!.ms[a]!);
  reasons.forEach((r, i) => {
    const ms = total <= before ? recorded!.ms[r]! : i === reasons.length - 1 ? left : Math.min(left, Math.round((recorded!.ms[r]! * before) / total));
    left -= ms;
    if (ms > 0) out[r] = ms;
  });
  if (parts.slot_wait) out.no_slot = (out.no_slot ?? 0) + parts.slot_wait;
  return Object.keys(out).length ? out : undefined;
}

/** One trail on the line: its run, the edges it took and the stages it reached. */
function lineRun(t: Trail, events: readonly FlowEvent[], a: LineAgent, now: number): { run: LineRun; edges: Map<string, number>; reached: Set<LineNode> } {
  const outcome: LineRun['outcome'] = t.mergedAt !== undefined ? 'merged' : t.discardedAt !== undefined ? 'discarded' : t.closedAt !== undefined ? 'archived' : 'open';
  const endedAt = outcome === 'merged' ? t.mergedAt : outcome === 'discarded' ? t.discardedAt : outcome === 'archived' ? t.closedAt : undefined;
  const parts = outcome === 'merged' ? stagesOf(t) : stagesOf(t, endedAt ?? now);
  const msByNode: LineRun['msByNode'] = {};
  let leadMs: number | undefined;
  if (parts) {
    leadMs = 0;
    for (const [stage, ms] of Object.entries(parts) as Array<[FlowStage, number]>) {
      if (!ms) continue;
      const node = NODE_OF_STAGE[stage];
      msByNode[node] = (msByNode[node] ?? 0) + ms;
      leadMs += ms;
    }
  }
  const dispatch = parts && dispatchOf(events.find((e) => e.kind === 'card_approved' && e.dispatch)?.dispatch, parts);
  const w = walk(events, endedAt, now);
  const card = events.find((e) => e.kind === 'card_approved' || e.kind === 'card_started');
  const boardId = a.spec.autopilot?.boardId ?? card?.boardId;
  const cardId = a.spec.autopilot?.cardId ?? card?.cardId;
  const rounds = w.sentBack.checks + w.sentBack.review + w.sentBack.conflicts + w.sentBack.unknown;
  const reached = new Set<LineNode>(w.steps.map((s) => s.node));
  for (const n of Object.keys(msByNode) as LineNode[]) reached.add(n);
  const provider: AgentProvider = a.spec.provider ?? 'claude';
  const run: LineRun = {
    agentId: a.id,
    projectId: a.projectId,
    ...(boardId ? { boardId } : {}),
    ...(cardId ? { cardId } : {}),
    title: a.title,
    ...(a.spec.autopilot?.cardTitle ? { cardTitle: a.spec.autopilot.cardTitle } : {}),
    provider,
    startedBy: starterOf(a),
    ...(t.approvedAt !== undefined ? { approvedAt: t.approvedAt } : {}),
    ...(t.startedAt !== undefined ? { startedAt: t.startedAt } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    outcome,
    ...(w.gate ? { gate: w.gate } : {}),
    rounds,
    sentBack: w.sentBack,
    ...(leadMs !== undefined ? { leadMs } : {}),
    msByNode,
    ...(dispatch ? { dispatch } : {}),
    steps: w.steps,
  };
  return { run, edges: w.edges, reached };
}

/**
 * The past runs of `[from, to]`: every branch agent with a flow event in it, of the project and starter asked for.
 * A run that merged is timed approval (or start) → merge, as Usage › Flow; one that did not is cut at its discard,
 * its archive, or `now` while open. Trails without an agent row are left out.
 */
export function lineRuns(events: readonly FlowEvent[], agents: readonly LineAgent[], opts: LineRunsOptions): AutopilotRuns {
  const { from, to, now } = opts;
  const byId = new Map(agents.map((a) => [a.id, a]));
  const eventsOf = new Map<string, FlowEvent[]>();
  for (const e of events) {
    let l = eventsOf.get(e.agentId);
    if (!l) eventsOf.set(e.agentId, (l = []));
    l.push(e);
  }
  const all: Array<ReturnType<typeof lineRun> & { key: number }> = [];
  for (const t of trails(events)) {
    const a = byId.get(t.agentId);
    if (!a || !isBranchAgent(a)) continue;
    if (opts.projectId !== undefined && a.projectId !== opts.projectId) continue;
    if ((opts.startedBy ?? 'autopilot') === 'autopilot' && !a.spec.autopilot) continue;
    const list = eventsOf.get(t.agentId)!;
    const began = opts.match === 'began';
    if (!began && !list.some((e) => e.at >= from && e.at <= to)) continue;
    const r = lineRun(t, list, a, now);
    const key = r.run.approvedAt ?? r.run.startedAt ?? Math.min(...list.map((e) => e.at));
    if (began && !(key >= from && key < to)) continue;
    all.push({ ...r, key });
  }
  all.sort((x, y) => y.key - x.key || (x.run.agentId < y.run.agentId ? -1 : x.run.agentId > y.run.agentId ? 1 : 0));

  const outcomes = { merged: 0, discarded: 0, archived: 0, open: 0 };
  const reached = new Map<LineNode, number>();
  const times = new Map<LineNode, number[]>();
  const edges = new Map<string, number>();
  for (const r of all) {
    outcomes[r.run.outcome]++;
    for (const n of r.reached) reached.set(n, (reached.get(n) ?? 0) + 1);
    for (const [n, ms] of Object.entries(r.run.msByNode) as Array<[LineNode, number]>) {
      let l = times.get(n);
      if (!l) times.set(n, (l = []));
      l.push(ms);
    }
    for (const [id, n] of r.edges) edges.set(id, (edges.get(id) ?? 0) + n);
  }
  const nodes: AutopilotRuns['nodes'] = {};
  for (const n of LINE_NODES) {
    const runs = reached.get(n);
    if (!runs) continue;
    const ms = times.get(n)?.sort((a, b) => a - b);
    nodes[n] = { runs, ...(ms?.length ? { medianMs: rank(ms, 0.5), p90Ms: rank(ms, 0.9) } : {}) };
  }
  const dispatch = dispatchTotals(all.map((r) => r.run));
  return {
    from,
    to,
    nodes,
    ...(dispatch ? { dispatch } : {}),
    edges: LINE_EDGES.flatMap((e) => (edges.get(e.id) ? [{ id: e.id, n: edges.get(e.id)! }] : [])),
    outcomes,
    runs: all.slice(0, LINE_RUNS_LIMIT).map((r) => r.run),
    more: all.length > LINE_RUNS_LIMIT,
  };
}

export interface AutopilotRunsInput {
  range?: UsageRange | undefined;
  /** A window instead of a range (Before and after): the runs that began in `[from, to)`, `to` cut at now. */
  from?: number | undefined;
  to?: number | undefined;
  projectId?: string | undefined;
  startedBy?: 'autopilot' | 'any' | undefined;
}

/**
 * `autopilot.runs`: read the trails of the range (local calendar days, as Usage), or of the `from`/`to` window, and the
 * agents' rows, archived ones included.
 */
export function autopilotRuns(store: Store, input: AutopilotRunsInput, now = Date.now()): AutopilotRuns {
  const agents = store.agents.list(input.projectId ? { projectId: input.projectId } : {});
  const common = { now, projectId: input.projectId, startedBy: input.startedBy };
  if (input.from !== undefined && input.to !== undefined) {
    const to = Math.min(input.to, now);
    const from = Math.min(input.from, to);
    return lineRuns(store.flow.trailsSince(from), agents, { ...common, from, to, match: 'began' });
  }
  const { sinceTs } = rangeStart(input.range ?? '7d', now, localOffsetMs(now));
  return lineRuns(store.flow.trailsSince(sinceTs), agents, { ...common, from: sinceTs, to: now });
}
