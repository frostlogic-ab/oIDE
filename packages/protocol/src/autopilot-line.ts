/**
 * The Autopilot line as a graph (wiki autopilot.md › The line as a graph): the stages work goes through from a
 * person's approval to a merge, the edges between them, what the current settings make of them, and which stage a
 * live agent is in now. Pure: main counts past runs per stage with it and the Autopilot screen draws and edits it.
 */
import { z } from 'zod';
import { AGENT_PROVIDER_LABELS, budgetHours, budgetTokens, isOverBudget, type AgentProvider, type AgentSummary } from './agent.js';
import { landingModeOf, reviewerCandidates, type ReviewerCli, type Settings } from './settings.js';
import type { LineNode } from './line-nodes.js';

/** The stages (`line-nodes.ts`, kept apart for `ui-open.ts`). */
export { LINE_NODES, LineNode } from './line-nodes.js';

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
  'builder_models',
  'builder_extensions',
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

/** Each stage's title, as the line draws it. */
export const LINE_NODE_TITLES: Readonly<Record<LineNode, string>> = {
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

  const node = (id: LineNode, runBy: string, chips: string[] = [], off = false): LineGraphNode => ({ id, title: LINE_NODE_TITLES[id], runBy, chips, ...(off ? { off: true as const } : {}) });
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

/** Statuses of a builder at work: running, waiting on a command it left running, or asking the person mid-turn. */
const BUILDING: ReadonlySet<AgentSummary['status']> = new Set(['running', 'waiting-on-job', 'needs-permission', 'has-question', 'rate-limited']);

/**
 * The stage a live branch agent is in now: queued for a slot → dispatch; starting or in setup → setup; running,
 * waiting on its background command, asking or fixing a send-back → build; the gate checking → checks; reviewing → review; the gate failed, paths that
 * need a person, checks that did not run, an error, a turn that ended without a submit or a question, or over budget → needs_you; Verified, waiting to land or in the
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
  if (a.status === 'error' || a.status === 'ready-for-review' || a.status === 'turn-ended') return 'needs_you';
  return undefined;
}

/** The send-back edge a send-back setting selects (the same limit holds for every send-back from the gate). */
export const LINE_SEND_BACK_EDGE = 'checks-build';

/**
 * A setting the Autopilot inspector shows, by its settings path (wiki screen-autopilot.md › Changing the line): the
 * stage (or the send-back edge) whose inspector holds its row, and a short label for the orchestrator's transcript
 * ("reviewer", "send back at most"). `perProject`: the path goes on with a project id (`agents.landing.mode.<project>`),
 * and the row shows only with that project in the screen's scope. `percent`: a 0–1 fraction shown as a percentage.
 */
export interface LineSettingDef {
  path: string;
  node?: LineNode;
  edge?: typeof LINE_SEND_BACK_EDGE;
  label: string;
  perProject?: true;
  percent?: true;
  /** The row that holds it, when another path's row does (`agents.autopilot.pick` is on the pool's row). */
  row?: string;
}

const def = (
  path: string,
  at: LineNode | 'send_back',
  label: string,
  more: Partial<Pick<LineSettingDef, 'perProject' | 'percent' | 'row'>> = {},
): LineSettingDef => ({
  path,
  ...(at === 'send_back' ? { edge: LINE_SEND_BACK_EDGE } : { node: at }),
  label,
  ...more,
});

/** Every setting the inspector shows, as `LineSettings` and `ProjectSettings` draw them (a test keeps them equal). */
export const LINE_SETTING_DEFS: readonly LineSettingDef[] = [
  def('agents.autopilot.usageCeiling', 'dispatch', 'usage ceiling', { percent: true }),
  def('agents.autopilot.startsPerDay', 'dispatch', 'starts per day'),
  def('agents.autopilot.reviewWip', 'dispatch', 'review limit'),
  def('agents.autopilot.gateReserve', 'dispatch', 'gate reserve'),
  def('agents.autopilot.holdWhileMainFails', 'dispatch', 'hold while main fails'),
  def('agents.autopilot.triage', 'dispatch', 'triage'),
  def('agents.autopilot.pool', 'dispatch', 'accounts Autopilot uses'),
  def('agents.autopilot.pick', 'dispatch', 'how Autopilot picks an account', {
    row: 'agents.autopilot.pool',
  }),
  def('spawn.defaultProvider', 'build', 'agent CLI'),
  def('agents.autopilot.maxTokens', 'build', 'tokens per card'),
  def('agents.autopilot.maxHours', 'build', 'working time'),
  def('agents.autopilot.budgetHandStarted', 'build', 'budget for hand-started agents'),
  def('agents.verification.checks', 'checks', 'checks'),
  def('agents.verification.rerunFailedChecks', 'checks', 're-run failed checks'),
  def('agents.verification.rerunOnlyFailed', 'checks', 're-run only the failed ones'),
  def('agents.verification.reviewer', 'review', 'reviewer'),
  def('agents.verification.reviewWhileChecking', 'review', 'review while checking'),
  def('agents.verification.reviewerCli', 'review', 'reviewer CLI'),
  def('agents.verification.reviewerOrder', 'review', 'reviewer order'),
  def('agents.verification.maxRounds', 'send_back', 'send back at most'),
  def('agents.landing.keepCurrent', 'landing', 'keep current with main'),
  def('agents.autoFixPrs', 'landing', 'fix pull requests on their own'),
  // Needs you's project part shows the paths that always need a person (yours and the project's).
  def('permissions.humanPaths', 'needs_you', 'paths that need a person'),
  // A project's own: with that project in the screen's scope.
  def('agents.worktrees.pool', 'setup', 'ready worktrees', { perProject: true }),
  def('agents.autopilot.models', 'build', 'builder model', { perProject: true }),
  def('agents.autopilot.extensions', 'build', 'builder extensions', { perProject: true }),
  def('agents.verification.gateBatch', 'checks', 'gate batch', { perProject: true }),
  def('agents.landing.mode', 'landing', 'how work lands', { perProject: true }),
  def('agents.landing.localMerge', 'landing', 'push main', { perProject: true }),
  def('agents.landing.batch', 'landing', 'changes checked together', { perProject: true }),
  def('agents.landing.autoMerge', 'landing', 'forge auto-merge', { perProject: true }),
  def('agents.landing.keepBoth', 'landing', 'keep both sides', { perProject: true }),
  def('agents.autopilot.fixMain', 'landing', 'fix main on its own', { perProject: true }),
];

/** Where a setting's row is on the line: the stage or edge to select, the row's `data-setting`, and the project to scope to. */
export interface LineSettingStage {
  /** The stage whose inspector holds the row; absent for the send-back edge. */
  node?: LineNode;
  /** The send-back edge, for `agents.verification.maxRounds`. */
  edge?: typeof LINE_SEND_BACK_EDGE;
  /** The row's `data-setting`: the setting's path, with the project for a project's own (`agents.landing.mode.p1`). */
  setting: string;
  /** For a project's own setting: the project the screen's scope switches to. */
  projectId?: string;
  def: LineSettingDef;
}

/**
 * The stage of the Autopilot line whose inspector shows the setting at `path` (a settings path, dot-separated, such as
 * `agents.verification.reviewer`, or a path inside one: `agents.autoFixPrs.prs`, `agents.landing.mode.p1`), or
 * undefined for a setting the inspector does not show (`ui.accent`). Drive mode routes a `settings.update` there.
 */
export function lineStageOfSetting(path: string): LineSettingStage | undefined {
  const parts = path.split('.');
  if (parts.some((p) => p.length === 0)) return undefined;
  // The longest known path the given one is, or is inside of (on whole segments).
  let best: LineSettingDef | undefined;
  for (const d of LINE_SETTING_DEFS) {
    const own = d.path.split('.');
    if (
      own.length <= parts.length &&
      own.every((p, i) => parts[i] === p) &&
      (!best || own.length > best.path.split('.').length)
    )
      best = d;
  }
  if (!best) return undefined;
  const depth = best.path.split('.').length;
  const at = best.node ? { node: best.node } : { edge: best.edge! };
  if (best.perProject) {
    const projectId = parts[depth];
    if (!projectId || projectId.length > 128) return undefined;
    return { ...at, setting: `${best.row ?? best.path}.${projectId}`, projectId, def: best };
  }
  return { ...at, setting: best.row ?? best.path, def: best };
}

/** Every leaf path of a settings patch (`{ agents: { verification: { maxRounds: 2 } } }` → `agents.verification.maxRounds`), with its value; arrays are leaves. */
export function settingsPatchLeaves(
  patch: unknown,
  prefix = '',
  depth = 0,
): Array<{ path: string; value: unknown }> {
  const isObj = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(patch) || depth > 8) return prefix ? [{ path: prefix, value: patch }] : [];
  const keys = Object.keys(patch);
  if (keys.length === 0) return prefix ? [{ path: prefix, value: patch }] : [];
  return keys.flatMap((k) => settingsPatchLeaves(patch[k], prefix ? `${prefix}.${k}` : k, depth + 1));
}

/**
 * The one place on the line a settings patch changes: every setting it touches is one the inspector shows, all on the
 * same stage (or the send-back edge) and for the same project. The first changed row's `setting` is the one to pulse.
 * Undefined for an empty patch, a setting the inspector does not show (`ui.accent`), or settings on several stages.
 */
export function lineStageOfPatch(patch: unknown): LineSettingStage | undefined {
  const stages = settingsPatchLeaves(patch).map((l) => lineStageOfSetting(l.path));
  const first = stages[0];
  if (!first || stages.some((s) => !s || s.node !== first.node || s.edge !== first.edge || s.projectId !== first.projectId)) return undefined;
  return first;
}

/** A changed value in a few words, for the orchestrator's transcript: on / off, a percentage, a number or a choice. */
function settingValueText(d: LineSettingDef, value: unknown): string | undefined {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number' && Number.isFinite(value)) return d.percent ? `${Math.round(value * 100)}%` : String(value);
  if (typeof value === 'string' && value.length <= 40) return `: ${LINE_CHOICE_WORDS[value] ?? value.replace(/_/g, ' ')}`;
  return undefined;
}

/** Choices in words (landing modes; CLIs keep their ids). */
export const LINE_CHOICE_WORDS: Readonly<Record<string, string>> = { manual: 'manual', pull_request: 'pull request', merge_main: 'merge into main', same: 'same CLI', other: 'another CLI' };

/**
 * A settings patch that changes only the Autopilot line's settings on one stage, in words: the stage ("Review", "Send
 * back") and what changed ("reviewer on"). The orchestrator's transcript says "Changed Review on the Autopilot line:
 * reviewer on". Undefined for any other patch.
 */
export function lineSettingsChangeText(patch: unknown): { stage: LineSettingStage; title: string; what: string } | undefined {
  const leaves = settingsPatchLeaves(patch);
  const first = lineStageOfPatch(patch);
  if (!first) return undefined;
  const parts: string[] = [];
  leaves.forEach((l) => {
    const d = lineStageOfSetting(l.path)!.def;
    const v = settingValueText(d, l.value);
    const text = v ? `${d.label}${v.startsWith(':') ? '' : ' '}${v}` : d.label;
    if (!parts.some((p) => p.startsWith(d.label))) parts.push(text);
  });
  return { stage: first, title: first.node ? LINE_NODE_TITLES[first.node] : 'Send back', what: parts.join(', ') };
}
