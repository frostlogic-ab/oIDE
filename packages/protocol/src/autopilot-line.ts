/**
 * The Autopilot line as a graph (wiki autopilot.md › The line as a graph): the stages work goes through from a
 * person's approval to a merge, the edges between them, what the current settings make of them, and which stage a
 * live agent is in now. Pure: main counts past runs per stage with it and the Autopilot screen draws and edits it.
 */
import { z } from 'zod';
import { AGENT_PROVIDER_LABELS, budgetHours, budgetTokens, isOverBudget, type AgentProvider, type AgentSummary } from './agent.js';
import { landingModeOf, reviewerCandidates, type ReviewerCli, type Settings } from './settings.js';

/**
 * The stages, in the order the line draws them. `checks` and `review` are the verification gate (one Gate group);
 * `verified` is a milestone; `closed` is discarded, or archived without a merge.
 */
export const LINE_NODES = ['approved', 'dispatch', 'setup', 'build', 'checks', 'review', 'needs_you', 'verified', 'landing', 'shipped', 'closed'] as const;
export const LineNode = z.enum(LINE_NODES);
export type LineNode = z.infer<typeof LineNode>;

/**
 * What the Autopilot screen's inspector edits (wiki screen-autopilot.md › Changing the line), for the
 * `autopilot_line_setting_changed` event: the part it was changed from (a stage, or the send-back edges) and which
 * setting. Names only, never a value.
 */
export const LINE_SETTING_PARTS = ['approved', 'dispatch', 'setup', 'build', 'checks', 'review', 'send_back', 'needs_you', 'landing'] as const;
export type LineSettingPart = (typeof LINE_SETTING_PARTS)[number];
export const LINE_SETTING_KEYS = [
  'usage_ceiling',
  'starts_per_day',
  'review_wip',
  'gate_reserve',
  'hold_while_main_fails',
  'triage',
  'pause',
  'default_provider',
  'technique_default',
  'max_tokens',
  'max_hours',
  'budget_hand_started',
  'checks',
  'rerun_failed_checks',
  'rerun_only_failed',
  'reviewer',
  'review_while_checking',
  'reviewer_cli',
  'reviewer_order',
  'max_rounds',
  'keep_current',
  'auto_fix_prs',
  // A project's own settings, with a project in the screen's scope (screen-autopilot.md › A project's settings).
  'board_autopilot',
  'ready_worktrees',
  'checks_accept',
  'gate_batch',
  'human_paths',
  'landing_mode',
  'landing_push',
  'landing_batch',
  'forge_auto_merge',
  'keep_both',
  'fix_main',
] as const;
export type LineSettingKey = (typeof LINE_SETTING_KEYS)[number];

/** The stages drawn together as the verification gate. */
export const LINE_GATE_NODES: readonly LineNode[] = ['checks', 'review'];

/**
 * `flow`: the way work goes when nothing goes wrong; `send_back`: the gate sent failures back to the builder;
 * `hand_over`: the gate gave the work to a person; `feedback`: the person answered the builder; `retry`: landing
 * found conflicts or a failed re-check and the builder fixes them; `close`: the work ends without a merge.
 */
export const LINE_EDGE_KINDS = ['flow', 'send_back', 'hand_over', 'feedback', 'retry', 'close'] as const;
export const LineEdgeKind = z.enum(LINE_EDGE_KINDS);
export type LineEdgeKind = z.infer<typeof LineEdgeKind>;

export interface LineEdgeDef {
  /** Stable: `<from>-<to>`. */
  id: string;
  from: LineNode;
  to: LineNode;
  kind: LineEdgeKind;
}

const edge = (from: LineNode, to: LineNode, kind: LineEdgeKind): LineEdgeDef => ({ id: `${from}-${to}`, from, to, kind });

/** Every edge the line can have. `checks-verified` is drawn only while the reviewer is off, the review edges only while it is on. */
export const LINE_EDGES: readonly LineEdgeDef[] = [
  edge('approved', 'dispatch', 'flow'),
  edge('dispatch', 'setup', 'flow'),
  edge('setup', 'build', 'flow'),
  edge('build', 'checks', 'flow'),
  edge('checks', 'review', 'flow'),
  edge('review', 'verified', 'flow'),
  edge('checks', 'verified', 'flow'),
  edge('verified', 'landing', 'flow'),
  edge('landing', 'shipped', 'flow'),
  edge('checks', 'build', 'send_back'),
  edge('review', 'build', 'send_back'),
  edge('checks', 'needs_you', 'hand_over'),
  edge('review', 'needs_you', 'hand_over'),
  edge('needs_you', 'build', 'feedback'),
  edge('landing', 'build', 'retry'),
  edge('needs_you', 'closed', 'close'),
  edge('landing', 'closed', 'close'),
];

const TITLES: Record<LineNode, string> = {
  approved: 'Approved',
  dispatch: 'Dispatch',
  setup: 'Setup',
  build: 'Build',
  checks: 'Checks',
  review: 'Review',
  needs_you: 'Needs you',
  verified: 'Verified',
  landing: 'Landing',
  shipped: 'Shipped',
  closed: 'Closed',
};

export interface LineGraphNode {
  id: LineNode;
  title: string;
  /** Who runs the stage: "You", "Autopilot", "oIDE", "Builder agent · Claude Code", "Reviewer agent · Antigravity". */
  runBy: string;
  /** The settings that shape it, short ("Usage ceiling 80%", "Merge into main"). */
  chips: string[];
  /** Switched off in the settings: work passes it by. */
  off?: true;
}

export interface LineGraphEdge {
  id: string;
  from: LineNode;
  to: LineNode;
  kind: LineEdgeKind;
  label?: string;
}

export interface LineGraph {
  nodes: LineGraphNode[];
  edges: LineGraphEdge[];
}

export interface LineGraphOptions {
  /** The project whose landing the line shows; without one the landing chip reads "Per project". */
  projectId?: string | undefined;
  /** How many checks the project declares (`.oide/checks.json`), for the checks chip. */
  checksCount?: number | undefined;
  /** How many paths always need a person (built-in and the project's), for the Needs you chip. */
  humanPathsCount?: number | undefined;
}

/**
 * The CLI that would review an Autopilot agent's work (it starts on Spawn's default CLI), if it can run. Mirrors main's
 * `wantedReviewerCli`: `other` is the first other CLI in the preference order.
 */
export function reviewingCli(setting: ReviewerCli | undefined, builder: AgentProvider, order?: readonly AgentProvider[]): AgentProvider {
  return reviewerCandidates(setting, builder, order)[0] ?? builder;
}

const LANDING_CHIPS = { manual: 'Manual', pull_request: 'Pull request', merge_main: 'Merge into main' } as const;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The line as the current settings make it: which stages are off, who runs each, their chips and the edges' labels. */
export function lineGraph(settings: Settings, opts: LineGraphOptions = {}): LineGraph {
  const v = settings.agents.verification;
  const a = settings.agents.autopilot;
  const builder = settings.spawn.defaultProvider;
  const reviewer = reviewingCli(v.reviewerCli, builder, v.reviewerOrder);
  const landing = opts.projectId ? landingModeOf(settings, opts.projectId) : undefined;
  const landedBy = landing === 'manual' ? 'You' : 'oIDE';

  const node = (id: LineNode, runBy: string, chips: string[] = [], off = false): LineGraphNode => ({ id, title: TITLES[id], runBy, chips, ...(off ? { off: true as const } : {}) });
  const nodes: LineGraphNode[] = [
    node('approved', 'You'),
    node('dispatch', 'Autopilot', [
      `Usage ceiling ${Math.round(a.usageCeiling * 100)}%`,
      `${plural(a.startsPerDay, 'start')} per day`,
      `Review limit ${a.reviewWip}`,
      a.gateReserve > 0 ? `Gate reserve ${a.gateReserve}` : 'Gate reserve off',
    ]),
    node('setup', 'oIDE'),
    node('build', `Builder agent · ${AGENT_PROVIDER_LABELS[builder]}`, [
      AGENT_PROVIDER_LABELS[builder],
      ...settings.techniques.filter((t) => t.enabledByDefault).map((t) => t.name),
      `Budget ${budgetTokens(a.maxTokens)} tokens · ${budgetHours(a.maxHours * 3_600_000)}`,
    ]),
    node('checks', 'oIDE', opts.checksCount !== undefined ? [plural(opts.checksCount, 'check')] : [], !v.checks),
    node('review', `Reviewer agent · ${AGENT_PROVIDER_LABELS[reviewer]}`, [], !v.reviewer),
    node('needs_you', 'You', opts.humanPathsCount !== undefined ? [`${opts.humanPathsCount} ${opts.humanPathsCount === 1 ? 'path needs' : 'paths need'} a person`] : []),
    node('verified', 'oIDE'),
    node('landing', landing ? landedBy : 'oIDE', [landing ? LANDING_CHIPS[landing] : 'Per project']),
    node('shipped', landing ? landedBy : 'oIDE'),
    node('closed', 'You'),
  ];

  const off = new Set(nodes.filter((n) => n.off).map((n) => n.id));
  const rounds = `at most ${plural(v.maxRounds, 'round')}`;
  const edges: LineGraphEdge[] = [];
  for (const e of LINE_EDGES) {
    // The reviewer off draws checks → verified; on, checks → review → verified.
    if (e.id === 'checks-verified' ? v.reviewer : (e.from === 'review' || e.to === 'review') && !v.reviewer) continue;
    // A stage that is off sends nothing back and hands nothing over; work passes it by on its flow edges.
    if (e.kind !== 'flow' && off.has(e.from)) continue;
    const label = e.kind === 'send_back' ? rounds : e.kind === 'retry' ? 'Conflicts or a failed re-check' : e.kind === 'close' ? 'Discarded or archived' : undefined;
    edges.push({ ...e, ...(label ? { label } : {}) });
  }
  return { nodes, edges };
}

/** Statuses of a builder at work: running, or asking the person mid-turn. */
const BUILDING: ReadonlySet<AgentSummary['status']> = new Set(['running', 'needs-permission', 'has-question', 'rate-limited']);

/**
 * The stage a live branch agent is in now: queued for a slot → dispatch; starting or in setup → setup; running,
 * asking or fixing a send-back → build; the gate checking → checks; reviewing → review; the gate failed, paths that
 * need a person, checks that did not run, an error or over budget → needs_you; Verified, waiting to land or in the
 * landing queue → landing. A gate held because main fails the same checks waits at checks (it runs again when main
 * is merged in). Undefined for reviewers, artifact agents, agents in the project folder and archived ones.
 */
export function lineNodeOf(summary: AgentSummary): LineNode | undefined {
  const a = summary;
  if (a.reviewOf || a.artifactId || a.boardPlan || a.purpose || a.archived) return undefined;
  const branch = a.workIn ? a.workIn === 'worktree-from-main' || a.workIn === 'worktree-from-current' : Boolean(a.worktreePath || a.branch);
  if (!branch) return undefined;

  if (isOverBudget(a)) return 'needs_you';
  if (a.status === 'queued') return 'dispatch';
  if (a.status === 'starting') return 'setup';
  if (BUILDING.has(a.status)) return 'build';
  switch (a.verification?.state) {
    case 'checking':
    case 'base-failing':
      return 'checks';
    case 'reviewing':
      return 'review';
    case 'fixing':
      return 'build';
    case 'failed':
    case 'needs-person':
    case 'checks-missing':
      return 'needs_you';
    case 'verified':
      return 'landing';
    case undefined:
      break;
  }
  if (a.status === 'error' || a.status === 'ready-for-review') return 'needs_you';
  return undefined;
}
