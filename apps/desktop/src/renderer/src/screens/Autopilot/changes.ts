/**
 * The line's setting changes and the before-and-after compare (wiki screen-autopilot.md › Before and after): what a
 * change says in the Changes tab, and what the nodes and edges say while one is compared. Pure: no store, no DOM.
 */
import {
  LINE_CHANGE_LABELS,
  LINE_COMPARE_MIN_RUNS,
  LINE_EDGES,
  changeValueText,
  type AutopilotRuns,
  type LineChange,
  type LineGraph,
  type LineNode,
} from '@oide/protocol';
import { flowDuration, plural } from '../../lib/format';
import { LINE_MILESTONES, UNRECORDED_EDGE, lineStats, type DrawnEdge, type LineStats } from './runs';

/** "Send back at most 3 → 2". */
export function changeText(c: Pick<LineChange, 'setting' | 'from' | 'to'>): string {
  return `${LINE_CHANGE_LABELS[c.setting]} ${changeValueText(c.setting, c.from)} → ${changeValueText(c.setting, c.to)}`;
}

/** "just now", "5 minutes ago", "3 hours ago", "4 days ago". */
export function agoText(at: number, now = Date.now()): string {
  const m = Math.floor(Math.max(0, now - at) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${plural(m, 'minute')} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${plural(h, 'hour')} ago`;
  return `${plural(Math.floor(h / 24), 'day')} ago`;
}

/** "4 days", "6 hours", "30 days": the length of each side. */
export function spanText(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return plural(Math.max(1, Math.round(ms / 60_000)), 'minute');
  if (h < 48) return plural(h, 'hour');
  return plural(Math.floor(h / 24), 'day');
}

/** A change's key in the route: its time, setting and project. */
export function changeKey(c: Pick<LineChange, 'at' | 'setting' | 'projectId'>): string {
  return `${c.at}.${c.setting}${c.projectId ? `.${c.projectId}` : ''}`;
}

export interface Compared {
  before: LineStats;
  after: LineStats;
  /** Both sides have at least `LINE_COMPARE_MIN_RUNS` runs. */
  enough: boolean;
  /** What each node says: "median 14m → 9m", or for a milestone "12 → 9 runs". */
  nodes: Partial<Record<LineNode, string>>;
  /** The graph's edges with "Sent back · 7 → 2" as their count. */
  edges: DrawnEdge[];
}

const ms = (v: number | undefined) => (v === undefined ? '–' : flowDuration(v));

/** "median 14m → 9m"; "12 → 9 runs" for a milestone or a stage nobody stayed in; undefined when neither side reached it. */
export function compareNodeText(id: LineNode, b: LineStats['nodes'][LineNode], a: LineStats['nodes'][LineNode]): string | undefined {
  if (!b?.runs && !a?.runs) return undefined;
  if (LINE_MILESTONES.has(id) || (b?.medianMs === undefined && a?.medianMs === undefined)) return `${b?.runs ?? 0} → ${a?.runs ?? 0} runs`;
  return `median ${ms(b?.medianMs)} → ${ms(a?.medianMs)}`;
}

/** "Sent back · 7 → 2", "Handed to you · 1 → 0", "4 → 6 runs". */
export function compareEdgeText(edge: Pick<DrawnEdge, 'id' | 'kind'>, b: number, a: number): string {
  const both = `${b} → ${a}`;
  if (edge.id === UNRECORDED_EDGE) return `Sent back (step not recorded) · ${both}`;
  switch (edge.kind) {
    case 'flow':
      return `${both} runs`;
    case 'send_back':
      return `Sent back · ${both}`;
    case 'hand_over':
      return `Handed to you · ${both}`;
    case 'feedback':
      return `Your feedback · ${both}`;
    case 'retry':
      return `Retried · ${both}`;
    case 'close':
      return `Closed · ${both}`;
  }
}

/** The two sides of a change on the line: node texts, edge counts, and whether there are enough runs to compare. */
export function compareRuns(graph: LineGraph, beforeData: AutopilotRuns, afterData: AutopilotRuns): Compared {
  const before = lineStats(beforeData);
  const after = lineStats(afterData);
  const nodes: Compared['nodes'] = {};
  for (const n of graph.nodes) {
    const t = compareNodeText(n.id, before.nodes[n.id], after.nodes[n.id]);
    if (t) nodes[n.id] = t;
  }
  const edge = (e: DrawnEdge): DrawnEdge => {
    const b = before.edges[e.id] ?? 0;
    const a = after.edges[e.id] ?? 0;
    const { label: _l, ...rest } = e;
    return b || a ? { ...rest, n: a, before: b, count: compareEdgeText(e, b, a) } : { ...e, n: 0 };
  };
  const edges: DrawnEdge[] = graph.edges.map(edge);
  // Edges either side took that the settings no longer draw (the reviewer turned off by the change, say) stay.
  for (const e of LINE_EDGES) {
    if (!graph.edges.some((g) => g.id === e.id) && ((before.edges[e.id] ?? 0) || (after.edges[e.id] ?? 0))) edges.push(edge(e));
  }
  if (before.edges[UNRECORDED_EDGE] || after.edges[UNRECORDED_EDGE]) edges.push(edge({ id: UNRECORDED_EDGE, from: 'checks', to: 'build', kind: 'send_back' }));
  return { before, after, enough: before.total >= LINE_COMPARE_MIN_RUNS && after.total >= LINE_COMPARE_MIN_RUNS, nodes, edges };
}
