/**
 * Past runs and live agents on the Autopilot line (wiki screen-autopilot.md › Past runs, Live agents): the
 * `autopilot.runs` answer turned into what each node and edge says, and the live agents placed on their stages.
 * Pure: no store, no DOM.
 */
import {
  DISPATCH_WAIT_GROUPS,
  DISPATCH_WAIT_REASONS,
  LINE_EDGES,
  LINE_NODES,
  NEEDS_YOU,
  dispatchUnrecordedMs,
  dispatchWaitGroup,
  lineNodeOf,
  type AgentSummary,
  type AutopilotRuns,
  type DispatchWaitGroup,
  type DispatchWaitReason,
  type LineDispatch,
  type LineGraph,
  type LineGraphEdge,
  type LineNode,
  type LineRun,
  type LineRunOutcome,
  type LineRunStep,
  type UsageRange,
} from '@oide/protocol';
import { agentStatusMeta, statusColors } from '@oide/ui';
import { flowDuration, plural } from '../../lib/format';
import { isNeedsYou, isReview, isRunning } from '../../stores/agents';
import { heldByVault } from '../../stores/vaultRequests';
import { asksQuestion } from '../Wall/logic';

/** Entered, never stayed in: they show only their count. */
export const LINE_MILESTONES: ReadonlySet<LineNode> = new Set(['approved', 'verified', 'shipped', 'closed']);

/** The loop for gate rounds recorded before the step that sent them back was: one lane from the gate to Build. */
export const UNRECORDED_EDGE = 'gate-build';

export const RANGE_OPTIONS: Array<{ value: UsageRange; label: string }> = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '1y', label: 'Year' },
];

/** "the last 7 days", for the empty state and the inspector. */
export const RANGE_PHRASE: Record<UsageRange, string> = { '7d': 'the last 7 days', '30d': 'the last 30 days', '1y': 'the last year' };

export interface NodeStat {
  runs: number;
  medianMs?: number;
  p90Ms?: number;
  /** Time all listed runs spent in it. */
  totalMs: number;
  /** Its share of the lead time of the listed runs (0..1). */
  share: number;
}

export interface LineStats {
  /** Runs in the range (every outcome). */
  total: number;
  nodes: Partial<Record<LineNode, NodeStat>>;
  /** Edge id → times taken; `UNRECORDED_EDGE` for rounds whose step was not recorded. */
  edges: Record<string, number>;
  outcomes: AutopilotRuns['outcomes'];
}

/** Per stage and edge, from the answer. Times and shares come from the listed runs (at most `LINE_RUNS_LIMIT`). */
export function lineStats(data: AutopilotRuns): LineStats {
  const totals = new Map<LineNode, number>();
  let lead = 0;
  let unrecorded = 0;
  for (const r of data.runs) {
    for (const [n, ms] of Object.entries(r.msByNode) as Array<[LineNode, number]>) {
      totals.set(n, (totals.get(n) ?? 0) + ms);
      lead += ms;
    }
    unrecorded += r.sentBack.unknown;
  }
  const nodes: LineStats['nodes'] = {};
  for (const n of LINE_NODES) {
    const s = data.nodes[n];
    if (!s) continue;
    const totalMs = totals.get(n) ?? 0;
    nodes[n] = { ...s, totalMs, share: lead > 0 ? totalMs / lead : 0 };
  }
  const edges: Record<string, number> = {};
  for (const e of data.edges) edges[e.id] = e.n;
  if (unrecorded > 0) edges[UNRECORDED_EDGE] = unrecorded;
  const o = data.outcomes;
  return { total: o.merged + o.discarded + o.archived + o.open, nodes, edges, outcomes: o };
}

/**
 * "12 runs · median 14m"; a milestone, or a stage nobody stayed in, only "12 runs". Dispatch adds "· 90th 2.5 d": a few
 * cards that wait for days make most of its time, which its median hides. Undefined: no run reached it.
 */
export function nodeStatText(id: LineNode, s: NodeStat | undefined): string | undefined {
  if (!s || s.runs === 0) return undefined;
  const runs = plural(s.runs, 'run');
  if (LINE_MILESTONES.has(id) || s.medianMs === undefined) return runs;
  const p90 = id === 'dispatch' && s.p90Ms !== undefined ? ` · 90th ${flowDuration(s.p90Ms)}` : '';
  return `${runs} · median ${flowDuration(s.medianMs)}${p90}`;
}

// ── Why cards waited on Dispatch ────────────────────────────────────────────────────────────────────────────────────

/** Each reason in a few words, under Held and on one run's Dispatch step. */
export const WAIT_REASON_LABEL: Record<DispatchWaitReason, string> = {
  blocked: 'Blocked by another card',
  no_slot: 'Waiting for a slot',
  gate_reserve: 'Slot kept for work being verified',
  paused: 'Autopilot paused',
  off: 'Autopilot off for the board',
  closed: 'oIDE closed or computer asleep',
  usage_ceiling: 'Plan usage at the ceiling',
  rate_limited: 'Plan rate-limited',
  signed_out: 'CLI not signed in',
  daily_cap: 'Starts for the day used up',
  review_wip: 'Too many agents waiting for you',
  main_failing: 'Main failing a check',
  triaging: 'Waiting for triage',
  needs_person: 'Sent back to you by triage',
  untrusted: 'Project not trusted',
};

const WAIT_GROUP_LABEL: Record<DispatchWaitGroup, string> = { blocked: 'Blocked by another card', held: 'Held', slot: 'Waiting for a slot' };

/** Less than this shows as "0m": such a gap without a reason (Autopilot's start to the agent's) is not worth a line. */
const SHOWN_MS = 30_000;

/** "45m", "2.5 d"; "<1m" instead of "0m". */
export const waitText = (ms: number): string => (ms < SHOWN_MS ? '<1m' : flowDuration(ms));

export interface WaitGroup {
  id: DispatchWaitGroup | 'unrecorded';
  label: string;
  ms: number;
  /** Of all Dispatch time (0..1). */
  share: number;
  runs: number;
  /** Held only: its reasons, largest first. */
  reasons: Array<{ reason: DispatchWaitReason; label: string; ms: number; runs: number }>;
}

/** Dispatch time by what cards waited for, largest group first, Not recorded last. Empty: no reason was recorded. */
export function waitGroups(d: LineDispatch): WaitGroup[] {
  const reasons = DISPATCH_WAIT_REASONS.filter((r) => d.ms[r])
    .map((reason) => ({ reason, label: WAIT_REASON_LABEL[reason], ms: d.ms[reason]!, runs: d.runs[reason] ?? 0 }))
    .sort((a, b) => b.ms - a.ms);
  if (!reasons.length) return [];
  const total = reasons.reduce((n, r) => n + r.ms, d.unrecordedMs);
  const groups: WaitGroup[] = DISPATCH_WAIT_GROUPS.flatMap((id) => {
    const own = reasons.filter((r) => dispatchWaitGroup(r.reason) === id);
    const ms = own.reduce((n, r) => n + r.ms, 0);
    return ms > 0 ? [{ id, label: WAIT_GROUP_LABEL[id], ms, share: ms / total, runs: d.groupRuns[id] ?? 0, reasons: id === 'held' ? own : [] }] : [];
  }).sort((a, b) => b.ms - a.ms);
  if (d.unrecordedMs >= SHOWN_MS) groups.push({ id: 'unrecorded', label: 'Not recorded', ms: d.unrecordedMs, share: d.unrecordedMs / total, runs: d.unrecordedRuns, reasons: [] });
  return groups;
}

/** One run's reasons, largest first, then the time without one: "Autopilot paused · 1 h". Empty: nothing recorded. */
export function runWaits(r: Pick<LineRun, 'dispatch' | 'msByNode'>): string[] {
  const own = DISPATCH_WAIT_REASONS.filter((w) => r.dispatch?.[w]).sort((a, b) => r.dispatch![b]! - r.dispatch![a]!);
  if (!own.length) return [];
  const left = dispatchUnrecordedMs(r);
  return [...own.map((w) => `${WAIT_REASON_LABEL[w]} · ${waitText(r.dispatch![w]!)}`), ...(left >= SHOWN_MS ? [`Not recorded · ${waitText(left)}`] : [])];
}

/** What an edge says it was taken: "Sent back · 7", "Handed to you · 2", "4 runs". */
export function edgeCountText(edge: Pick<LineGraphEdge, 'id' | 'kind'>, n: number): string {
  if (edge.id === UNRECORDED_EDGE) return `Sent back (step not recorded) · ${n}`;
  switch (edge.kind) {
    case 'flow':
      return plural(n, 'run');
    case 'send_back':
      return `Sent back · ${n}`;
    case 'hand_over':
      return `Handed to you · ${n}`;
    case 'feedback':
      return `Your feedback · ${n}`;
    case 'retry':
      return `Retried · ${n}`;
    case 'close':
      return `Closed · ${n}`;
  }
}

/** An edge as drawn: with past runs, how often it was taken (`n`, 0 for none) and its count text. */
export interface DrawnEdge extends LineGraphEdge {
  n?: number;
  /** While a change is compared: how often it was taken before it (`n` is after). */
  before?: number;
  count?: string;
  /** While a run is traced: how often it took the edge (absent: not taken, drawn dimmed). */
  traced?: number;
}

/**
 * The graph's edges with the range's counts. The gate's rounds whose step was not recorded get their own loop from
 * the gate to Build. Without stats the edges stay as the settings make them.
 */
export function edgesWithRuns(graph: LineGraph, stats: LineStats | undefined): DrawnEdge[] {
  if (!stats) return graph.edges;
  const out: DrawnEdge[] = graph.edges.map((e) => {
    const n = stats.edges[e.id] ?? 0;
    return { ...e, n, ...(n > 0 ? { count: edgeCountText(e, n) } : {}) };
  });
  // Edges runs took that the settings no longer draw (the reviewer turned off since, say) stay, so no count is lost.
  for (const e of LINE_EDGES) {
    const n = stats.edges[e.id] ?? 0;
    if (n > 0 && !graph.edges.some((g) => g.id === e.id)) out.push({ ...e, n, count: edgeCountText(e, n) });
  }
  const unrecorded = stats.edges[UNRECORDED_EDGE];
  if (unrecorded) {
    out.push({ id: UNRECORDED_EDGE, from: 'checks', to: 'build', kind: 'send_back', n: unrecorded, count: edgeCountText({ id: UNRECORDED_EDGE, kind: 'send_back' }, unrecorded) });
  }
  return out;
}

/** The loops that leave a stage, with how often each was taken in the range (taken ones only). */
export function loopsFrom(node: LineNode, edges: readonly DrawnEdge[]): Array<{ id: string; text: string }> {
  return edges.filter((e) => e.from === node && e.kind !== 'flow' && (e.n ?? 0) > 0).map((e) => ({ id: e.id, text: e.count! }));
}

/** "4 merged · 1 discarded · 0 archived without a merge · 1 still open". */
export function outcomesText(o: AutopilotRuns['outcomes']): string {
  return `${o.merged} merged · ${o.discarded} discarded · ${o.archived} archived without a merge · ${o.open} still open`;
}

/** "42%", "<1%". */
export function shareText(share: number): string {
  const p = share * 100;
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
}

/**
 * The accent fill that marks where time goes: strength follows the node's share relative to the largest share, so
 * the bottleneck stands out. Quiet (at most 22% accent over the card); never a status colour.
 */
export function timeFill(share: number, maxShare: number): string | undefined {
  if (share <= 0 || maxShare <= 0) return undefined;
  const pct = Math.round(4 + 18 * Math.min(1, share / maxShare));
  return `color-mix(in srgb, var(--color-accent) ${pct}%, var(--color-card))`;
}

export interface LiveMarker {
  agentId: string;
  title: string;
  /** "Running", "Needs permission", "Waits for the vault", "Has a question", "Ready for review", "Error". */
  status: string;
  color: string;
}

/** A live agent's status as the marker shows it: running green, needs you amber, review blue, error red. */
export function liveStatus(a: AgentSummary): { status: string; color: string } {
  if (a.status === 'error') return { status: 'Error', color: statusColors.bad };
  if (heldByVault(a)) return { status: 'Waits for the vault', color: statusColors.warn };
  if (asksQuestion(a)) return { status: 'Has a question', color: statusColors.warn };
  if (isNeedsYou(a)) return { status: NEEDS_YOU.has(a.status) ? agentStatusMeta(a.status).label : 'Needs you', color: statusColors.warn };
  if (isReview(a)) return { status: 'Ready for review', color: statusColors.review };
  if (isRunning(a)) return { status: a.verification?.state === 'checking' ? 'Checking' : a.verification?.state === 'reviewing' ? 'Being reviewed' : 'Running', color: statusColors.ok };
  if (a.status === 'waiting-on-job') return { status: agentStatusMeta(a.status).label, color: statusColors.ok };
  return { status: agentStatusMeta(a.status).label, color: statusColors.dim };
}

/** The live agents on each stage (`lineNodeOf`), in the order given. */
export function liveByNode(agents: readonly AgentSummary[]): Partial<Record<LineNode, LiveMarker[]>> {
  const out: Partial<Record<LineNode, LiveMarker[]>> = {};
  for (const a of agents) {
    const node = lineNodeOf(a);
    if (!node) continue;
    (out[node] ??= []).push({ agentId: a.id, title: a.title, ...liveStatus(a) });
  }
  return out;
}

/**
 * What an arrow says, as a line of text on the stage it leaves (the line on a phone, `LineColumn`): "Sends back to Build,
 * 3 times · at most 3 rounds", with both sides while a change is compared ("7 → 2 times") and how often the run took it
 * while one is traced. An arrow nothing took carries no number.
 */
export function edgeLine(edge: DrawnEdge, to: string, tracing = false): string {
  const verb = { flow: 'Goes on to', send_back: 'Sends back to', hand_over: 'Hands over to', feedback: 'Your answer goes back to', retry: 'Sends back to', close: 'Ends in' }[edge.kind];
  const count = tracing
    ? edge.traced && `${plural(edge.traced, 'time')} by this run`
    : edge.before !== undefined
      ? `${edge.before} → ${edge.n ?? 0} ${edge.kind === 'flow' ? 'runs' : 'times'}`
      : edge.n && plural(edge.n, edge.kind === 'flow' ? 'run' : 'time');
  const note = edge.id === UNRECORDED_EDGE ? 'step not recorded' : edge.label && `${edge.label.charAt(0).toLowerCase()}${edge.label.slice(1)}`;
  return `${verb} ${to}${count ? `, ${count}` : ''}${note ? ` · ${note}` : ''}`;
}

// ── One run traced through the line (the Runs tab) ──────────────────────────────────────────────────────────────────

/** "Merged", "Discarded", "Archived", "Open". */
export const OUTCOME_LABEL: Record<LineRunOutcome, string> = { merged: 'Merged', discarded: 'Discarded', archived: 'Archived', open: 'Open' };

/** How a run says who started it, under Anyone. */
export const STARTER_LABEL: Record<LineRun['startedBy'], string> = { autopilot: 'By Autopilot', schedule: 'By schedule', hand: 'By hand' };

/** The name a run goes by: its card's title, else its agent's. */
export const runTitle = (r: Pick<LineRun, 'title' | 'cardTitle'>): string => r.cardTitle || r.title;

/** "No send-backs", "1 send-back: checks 1", "2 send-backs: checks 1, review 1" (conflicts, and rounds not recorded). */
export function roundsText(r: Pick<LineRun, 'rounds' | 'sentBack'>): string {
  if (r.rounds === 0) return 'No send-backs';
  const by = r.sentBack;
  const parts = [
    ...(by.checks ? [`checks ${by.checks}`] : []),
    ...(by.review ? [`review ${by.review}`] : []),
    ...(by.conflicts ? [`conflicts ${by.conflicts}`] : []),
    ...(by.unknown ? [`not recorded ${by.unknown}`] : []),
  ];
  return `${plural(r.rounds, 'send-back')}${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

/** The stages a run went through and the edges it took, with how often (the gate's unrecorded rounds on `UNRECORDED_EDGE`). */
export interface RunTrace {
  nodes: ReadonlySet<LineNode>;
  edges: ReadonlyMap<string, number>;
}

const EDGE_IDS: ReadonlySet<string> = new Set(LINE_EDGES.map((e) => e.id));

/** A run's path from its steps: each step entered a stage from the one before, along `<from>-<to>` when the line has that edge. */
export function runTrace(r: Pick<LineRun, 'steps' | 'msByNode' | 'sentBack'>): RunTrace {
  const nodes = new Set<LineNode>(r.steps.map((s) => s.node));
  for (const n of Object.keys(r.msByNode) as LineNode[]) nodes.add(n);
  const edges = new Map<string, number>();
  for (let i = 1; i < r.steps.length; i++) {
    const id = `${r.steps[i - 1]!.node}-${r.steps[i]!.node}`;
    if (EDGE_IDS.has(id)) edges.set(id, (edges.get(id) ?? 0) + 1);
  }
  if (r.sentBack.unknown > 0) {
    edges.set(UNRECORDED_EDGE, r.sentBack.unknown);
    nodes.add('checks');
    nodes.add('build');
  }
  return { nodes, edges };
}

/**
 * The drawn edges with one run's path: the edges it took carry "×2" when taken more than once (no count or settings
 * label otherwise), the others no text at all. Edges it took that are not drawn (the reviewer turned off since, the
 * unrecorded rounds) are added.
 */
export function edgesWithTrace(edges: readonly DrawnEdge[], trace: RunTrace): DrawnEdge[] {
  const strip = ({ count: _c, label: _l, ...e }: DrawnEdge): DrawnEdge => e;
  const out: DrawnEdge[] = edges.map((e) => {
    const n = trace.edges.get(e.id);
    return n ? { ...strip(e), traced: n, ...(n > 1 ? { count: `×${n}` } : {}) } : strip(e);
  });
  for (const [id, n] of trace.edges) {
    if (out.some((e) => e.id === id)) continue;
    const def = id === UNRECORDED_EDGE ? ({ id, from: 'checks', to: 'build', kind: 'send_back' } as const) : LINE_EDGES.find((e) => e.id === id);
    if (def) out.push({ ...def, traced: n, ...(n > 1 ? { count: `×${n}` } : {}) });
  }
  return out;
}

/** The Runs tab's filter chip for an edge: "Sent back by the review", "Handed to you by the checks", "Build → Checks". */
export function tookText(edgeId: string, title: (n: LineNode) => string): string {
  if (edgeId === UNRECORDED_EDGE) return 'Sent back (step not recorded)';
  const e = LINE_EDGES.find((d) => d.id === edgeId);
  if (!e) return edgeId;
  const gate = e.from === 'review' ? 'the review' : e.from === 'checks' ? 'the checks' : title(e.from);
  switch (e.kind) {
    case 'send_back':
      return `Sent back by ${gate}`;
    case 'hand_over':
      return `Handed to you by ${gate}`;
    case 'feedback':
      return 'Your answer to Build';
    case 'retry':
      return 'Back to Build from Landing';
    case 'close':
      return `Closed from ${title(e.from)}`;
    case 'flow':
      return `${title(e.from)} → ${title(e.to)}`;
  }
}

/** The runs a filter keeps, in the order given: through a stage, along an edge, and a title search (any case). */
export function filterRuns(runs: readonly LineRun[], f: { through?: LineNode | undefined; took?: string | undefined; query?: string }): LineRun[] {
  const q = f.query?.trim().toLowerCase() ?? '';
  return runs.filter((r) => {
    if (q && !runTitle(r).toLowerCase().includes(q) && !r.title.toLowerCase().includes(q)) return false;
    if (!f.through && !f.took) return true;
    const t = runTrace(r);
    if (f.through && !t.nodes.has(f.through)) return false;
    if (f.took && !t.edges.has(f.took)) return false;
    return true;
  });
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "12:04", local time. */
export function clockText(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "Dec 20, 12:04" (with the year when it is not this one), local time. */
export function startedText(at: number, now = Date.now()): string {
  const d = new Date(at);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
  return `${day}, ${clockText(at)}`;
}

/** How a step entered its stage, when not the plain way forward. */
const STEP_KIND: Partial<Record<LineRunStep['kind'], string>> = {
  send_back: 'sent back',
  hand_over: 'handed to you',
  feedback: 'your answer',
  retry: 'retried',
};

/** "Checks · 12:04 · 6m", "Build · 12:10 · 20m · sent back", "Approved · 11:50". */
export function stepText(s: LineRunStep, title: (n: LineNode) => string): string {
  return [title(s.node), clockText(s.at), ...(s.ms !== undefined && !LINE_MILESTONES.has(s.node) ? [flowDuration(s.ms)] : []), ...(STEP_KIND[s.kind] ? [STEP_KIND[s.kind]!] : [])].join(' · ');
}

/** The gate's end: "Gate: verified", "Gate: handed to you", "Gate: gave up". */
export const GATE_TEXT: Record<NonNullable<LineRun['gate']>, string> = { verified: 'Gate: verified', needs_person: 'Gate: handed to you', failed: 'Gate: gave up' };
