/**
 * The line's setting changes and the before-and-after compare (wiki screen-autopilot.md › Before and after): what a
 * change says in the Changes tab, and what the nodes and edges say while one is compared. Pure: no store, no DOM.
 */
import {
  AGENT_PROVIDER_LABELS,
  LINE_COMPARE_MIN_RUNS,
  LINE_EDGES,
  budgetHours,
  budgetTokens,
  type AutopilotRuns,
  type LineChange,
  type LineChangeSetting,
  type LineChangeValue,
  type LineGraph,
  type LineNode,
} from '@oide/protocol';
import { flowDuration, plural } from '../../lib/format';
import { LINE_MILESTONES, UNRECORDED_EDGE, lineStats, type DrawnEdge, type LineStats } from './runs';

/** What a setting is called in a change: "Send back at most 3 → 2". */
export const LINE_CHANGE_LABELS: Record<LineChangeSetting, string> = {
  max_running: 'Max running',
  default_provider: 'Builder CLI',
  technique_default: 'Techniques on by default',
  human_paths: 'Your paths that need a person',
  usage_ceiling: 'Usage ceiling',
  starts_per_day: 'Starts per day',
  review_wip: 'Review limit',
  gate_reserve: 'Gate reserve',
  hold_while_main_fails: 'Hold while main fails',
  triage: 'Triage',
  max_tokens: 'Tokens per card',
  max_hours: 'Working time per card',
  budget_hand_started: 'Budget for agents started by hand',
  checks: 'Run checks',
  rerun_failed_checks: 'Re-run failed checks',
  rerun_only_failed: 'Re-run only the failed checks',
  reviewer: 'Reviewer',
  review_while_checking: 'Review while checking',
  reviewer_cli: 'Reviewer CLI',
  max_rounds: 'Send back at most',
  keep_current: 'Keep branches current',
  builder_models: 'Builder model',
  builder_extensions: 'Builder extensions',
  gate_batch: 'Gate batch',
  landing_mode: 'How work lands',
  landing_push: 'Push after merging',
  landing_batch: 'Land together',
  forge_auto_merge: 'Ask the forge to merge',
  keep_both: 'Keep both sides',
  fix_main: 'Fix main on its own',
};

const ENUM_TEXT: Record<string, string> = {
  manual: 'Manual',
  pull_request: 'Pull request',
  merge_main: 'Merge into main',
  other: 'Another CLI',
  same: 'The same CLI',
  auto: 'Auto',
  project_default: 'Project’s default',
  cheap: 'Cheap',
  balanced: 'Balanced',
  quality: 'Quality',
  own: 'Own choice',
  all: 'All',
};

/** A recorded value as the setting shows it: "80%", "2M", "3 h", "on", "Codex", "Merge into main". */
export function changeValueText(setting: LineChangeSetting, v: LineChangeValue): string {
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v === 'string') return (AGENT_PROVIDER_LABELS as Record<string, string | undefined>)[v] ?? ENUM_TEXT[v] ?? v;
  switch (setting) {
    case 'usage_ceiling':
      return `${Math.round(v * 100)}%`;
    case 'max_tokens':
      return budgetTokens(v);
    case 'max_hours':
      return budgetHours(v * 3_600_000);
    case 'builder_extensions':
      return v > 0 ? String(v) : 'none';
    case 'gate_reserve':
      return v > 0 ? String(v) : 'off';
    default:
      return String(v);
  }
}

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
    return b || a ? { ...rest, n: a, count: compareEdgeText(e, b, a) } : { ...e, n: 0 };
  };
  const edges: DrawnEdge[] = graph.edges.map(edge);
  // Edges either side took that the settings no longer draw (the reviewer turned off by the change, say) stay.
  for (const e of LINE_EDGES) {
    if (!graph.edges.some((g) => g.id === e.id) && ((before.edges[e.id] ?? 0) || (after.edges[e.id] ?? 0))) edges.push(edge(e));
  }
  if (before.edges[UNRECORDED_EDGE] || after.edges[UNRECORDED_EDGE]) edges.push(edge({ id: UNRECORDED_EDGE, from: 'checks', to: 'build', kind: 'send_back' }));
  return { before, after, enough: before.total >= LINE_COMPARE_MIN_RUNS && after.total >= LINE_COMPARE_MIN_RUNS, nodes, edges };
}
