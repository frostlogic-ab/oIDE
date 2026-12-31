/**
 * Pure helpers for the Wall (docs/wiki/pages/screen-wall.md). No React, no stores: easy to test.
 */
import { ASK_USER_QUESTION_TOOL, askedQuestions, EXIT_PLAN_TOOL, isOverBudget, type AgentSummary, type PermissionMode, type PermissionRequest, type Project, type Scope, type SubagentInfo } from '@oide/protocol';
import { modelFamily } from '@oide/ui';
import { formatDuration } from '../../lib/format';
import { matchesWords, queryWords } from '../../lib/search';
import { serverCommand } from '../../lib/serverCommand';
import { firstOfLine, isNeedsYou, isReview, isRunning, isVerifying, onWall } from '../../stores/agents';
import { projectName } from '../../stores/projects';
import { heldByVault } from '../../stores/vaultRequests';
import type { WallFilter } from './wallState';

export function matchesFilter(a: AgentSummary, filter: WallFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'needs':
      return isNeedsYou(a);
    case 'running':
      return isRunning(a);
    case 'review':
      return isReview(a);
  }
}

export { queryWords };

/** The agent's latest activity line without its marker ("⎿ 0 errors" → "0 errors"). */
export function latestActivity(a: Pick<AgentSummary, 'activity'>): string {
  const line = a.activity.at(-1) ?? '';
  return line.replace(/^\s*[⎿↳]\s*/, '');
}

/**
 * Wall search: every word of the query (case-insensitive) must appear in the agent's title, branch,
 * project name or latest activity line. An empty query matches everything.
 */
export function matchesQuery(a: Pick<AgentSummary, 'title' | 'branch' | 'activity'>, projectName: string, query: string | string[]): boolean {
  const words = typeof query === 'string' ? queryWords(query) : query;
  return matchesWords([a.title, a.branch ?? '', projectName, latestActivity(a)], words);
}

/** What the Line and the tiles show: Wall agents in the project scope that match the search (`words` from `queryWords`). */
export function inWallView(a: AgentSummary | undefined, { scope, words, projects }: { scope: Scope; words: string[]; projects: Project[] }): a is AgentSummary {
  return !!a && onWall(a) && (scope === 'all' || a.projectId === scope) && matchesQuery(a, projectName(projects, a.projectId), words);
}

export interface FilterCounts {
  all: number;
  needs: number;
  running: number;
  review: number;
}

export function filterCounts(agents: AgentSummary[]): FilterCounts {
  const c: FilterCounts = { all: agents.length, needs: 0, running: 0, review: 0 };
  // Agents held for one line alarm count once ("same failures in N agents" is one thing to look at).
  const lines = new Set<string>();
  for (const a of agents) {
    if (isNeedsYou(a) && firstOfLine(a, lines)) c.needs++;
    if (isRunning(a)) c.running++;
    if (isReview(a)) c.review++;
  }
  return c;
}

/**
 * "shell-layout" from "oide/shell-layout"; "video" for a video export session (ADR 0052); "artifact" for
 * an artifact agent (it works on an artifact from a scratch folder, never in the project folder);
 * "project folder" when the agent has no branch.
 */
export function branchLabel(a: Pick<AgentSummary, 'branch' | 'worktreePath' | 'artifactId' | 'workIn' | 'purpose'>): string {
  if (a.branch) return a.branch.split('/').filter(Boolean).pop() ?? a.branch;
  if (isVideoExport(a)) return 'video';
  if (a.artifactId || a.workIn === 'artifact-folder') return 'artifact';
  return 'project folder';
}

// ---------- subagents ----------

export interface SubagentCounts {
  total: number;
  running: number;
  needs: number;
  queued: number;
  done: number;
  failed: number;
  stopped: number;
}

export function subagentCounts(subs: SubagentInfo[]): SubagentCounts {
  const c: SubagentCounts = { total: subs.length, running: 0, needs: 0, queued: 0, done: 0, failed: 0, stopped: 0 };
  for (const s of subs) {
    if (s.status === 'running') c.running++;
    else if (s.status === 'needs-permission') c.needs++;
    else if (s.status === 'queued') c.queued++;
    else if (s.status === 'done') c.done++;
    else if (s.status === 'error') c.failed++;
    else c.stopped++;
  }
  return c;
}

/** Chip-row summary from the canvas: "2 of 3 running", "1 needs you", "1 running, 1 queued", "3 done". */
export function subagentSummary(subs: SubagentInfo[]): string {
  const c = subagentCounts(subs);
  if (!c.total) return 'No subagents';
  if (c.needs) return `${c.needs} ${c.needs === 1 ? 'needs' : 'need'} you`;
  if (c.running) return c.queued ? `${c.running} running, ${c.queued} queued` : c.running === c.total ? `${c.running} running` : `${c.running} of ${c.total} running`;
  if (c.queued) return `${c.queued} queued`;
  const parts: string[] = [];
  if (c.done) parts.push(`${c.done} done`);
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.stopped) parts.push(`${c.stopped} stopped`);
  return parts.join(', ');
}

const STATUS_WORD: Record<SubagentInfo['status'], string> = {
  queued: 'queued',
  running: 'running',
  'needs-permission': 'needs permission',
  done: 'done',
  error: 'failed',
  stopped: 'stopped',
};

/** Lower-case first letter: "Run npm install" → "run npm install". */
function lc(s: string): string {
  return s ? s[0]!.toLowerCase() + s.slice(1) : s;
}

/**
 * Chip tooltip / accessible text, as on the canvas:
 * "Haiku, low effort · routed as simple · done · 2m",
 * "Sonnet, medium effort · routed as standard · needs permission · asking to run npm install".
 */
export function subagentDetail(s: SubagentInfo, pending: PermissionRequest | undefined, now: number): string {
  const parts: string[] = [`${modelFamily(s.model)}${s.effort ? `, ${s.effort} effort` : ''}`];
  if (s.tier && s.tier !== 'custom') parts.push(`routed as ${s.tier}`);
  parts.push(STATUS_WORD[s.status]);
  if (s.status === 'needs-permission' && pending && pending.subagentId === s.id) parts.push(`asking to ${lc(pending.summary)}`);
  else if (s.report) parts.push(s.report);
  else if (s.startedAt && s.status !== 'queued') parts.push(formatDuration((s.endedAt ?? now) - s.startedAt));
  return parts.join(' · ');
}

// ---------- activity lines ----------

export type ActivityLine =
  | { kind: 'step'; text: string; active: boolean; additions?: number; deletions?: number }
  | { kind: 'result'; text: string }
  | { kind: 'sub'; subagent: string; text: string; active: boolean };

const DIFF_TAIL = /\s\+(\d+)\s[−-](\d+)$/;

/**
 * Activity strings from the reducer ("Edit src/x.ts +38 −12", "⎿ 0 errors", "Writing x…",
 * "↳ Grid tests · Write x") → how the tile draws them (● done, ◐ in progress, ⎿ result, ↳ subagent).
 */
export function parseActivity(lines: string[], subagents: SubagentInfo[], live: boolean): ActivityLine[] {
  return lines.map((raw, i) => {
    const line = raw.trim();
    const last = i === lines.length - 1;
    if (line.startsWith('⎿')) return { kind: 'result', text: line.replace(/^⎿\s*/, '') };
    if (line.startsWith('↳')) {
      const body = line.replace(/^↳\s*/, '');
      const sep = body.indexOf(' · ');
      const name = sep >= 0 ? body.slice(0, sep) : body;
      const text = sep >= 0 ? body.slice(sep + 3) : '';
      const sub = subagents.find((s) => s.name === name);
      const active = text.endsWith('…') || sub?.status === 'running' || (!sub && live && last);
      return { kind: 'sub', subagent: name, text, active };
    }
    const m = DIFF_TAIL.exec(line);
    const active = line.endsWith('…') || line === 'Thinking' || (live && last && /^(Thinking|Writing)\b/.test(line));
    if (m) return { kind: 'step', text: line.slice(0, m.index), active, additions: Number(m[1]), deletions: Number(m[2]) };
    return { kind: 'step', text: line, active };
  });
}

// ---------- permission prompt ----------

export interface PermissionView {
  /** Subagent name when the prompt came from one. */
  subagent?: string;
  /** "wants to run:", "wants to edit:", … */
  verb: string;
  /** The command, path or URL (mono, amber). */
  target: string;
  /** Why, when the tool input carries a description. */
  note?: string;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/**
 * oIDE's own prompt before an agent starts another one (ADR 0027), and a plan to approve
 * (ExitPlanMode). A tile has no room for the whole goal or plan, so they are allowed only where it is
 * shown in full (Focus, the artifact's Agent panel); the tile can still deny (keep planning).
 * An AskUserQuestion is answered in its question form there too: Allow alone would send no answers.
 */
export const START_AGENT_TOOL = 'mcp__oide__agents_start';
export const allowedFromTile = (req: Pick<PermissionRequest, 'toolName'>): boolean =>
  req.toolName !== START_AGENT_TOOL && req.toolName !== EXIT_PLAN_TOOL && req.toolName !== ASK_USER_QUESTION_TOOL;

/** The open request is a question (AskUserQuestion): the agent waits for an answer, not for a permission. */
export const asksQuestion = (a: Pick<AgentSummary, 'status' | 'pendingPermission'>): boolean => a.status === 'needs-permission' && a.pendingPermission?.toolName === ASK_USER_QUESTION_TOOL;

export function permissionView(req: PermissionRequest, subagents: SubagentInfo[]): PermissionView {
  const input = (req.input && typeof req.input === 'object' ? req.input : {}) as Record<string, unknown>;
  const sub = req.subagentId ? subagents.find((s) => s.id === req.subagentId) : undefined;
  const note = str(input.description);
  const tool = req.toolName.replace(/^mcp__([^_]+)__/, '$1: ');
  let verb = `wants to use ${tool}:`;
  let target = req.summary;
  const onServer = serverCommand(req.toolName, input);
  if (onServer !== undefined) return { subagent: sub?.name, verb: 'wants to run on a server:', target: onServer, note: str(input.reason) };
  if ((req.toolName === 'Bash' || req.toolName === 'PowerShell') && str(input.command)) {
    verb = 'wants to run:';
    target = str(input.command)!;
  } else if (req.toolName === 'run_command' && str(input.CommandLine)) {
    // Antigravity's shell tool (agy 1.5.20).
    verb = 'wants to run:';
    target = str(input.CommandLine)!;
  } else if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(req.toolName) && (str(input.file_path) ?? str(input.notebook_path))) {
    verb = 'wants to edit:';
    target = (str(input.file_path) ?? str(input.notebook_path))!;
  } else if ((req.toolName === 'edit_file' || req.toolName === 'write_file') && str(input.Path)) {
    verb = 'wants to edit:';
    target = str(input.Path)!;
  } else if (req.toolName === 'WebFetch' && str(input.url)) {
    verb = 'wants to fetch:';
    target = str(input.url)!;
  } else if (req.toolName === START_AGENT_TOOL) {
    verb = 'wants to start a new agent:';
    target = req.summary;
    return { subagent: sub?.name, verb, target, note: 'Open the agent to read the whole goal, then allow or deny it there.' };
  } else if (req.toolName === EXIT_PLAN_TOOL) {
    const plan = str(input.plan);
    // The plan's first line (its title, usually a heading) without markdown marks.
    const first = plan
      ?.split(/\r?\n/)
      .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
      .find(Boolean);
    return { subagent: sub?.name, verb: 'has a plan ready:', target: first ?? req.summary, note: 'Open the agent to read the whole plan, then start implementing or keep planning.' };
  } else if (req.toolName === ASK_USER_QUESTION_TOOL) {
    const qs = askedQuestions(req);
    verb = qs && qs.length > 1 ? `has ${qs.length} questions:` : 'has a question:';
    target = qs?.[0]?.question ?? req.summary;
    return { subagent: sub?.name, verb, target, note: 'Open the agent to answer.' };
  }
  return { subagent: sub?.name, verb, target, note: note && note !== target ? note : undefined };
}

// ---------- mode badge ----------

/** Same words as Spawn and Settings (MODE_OPTIONS), so a badge names the mode the user picked. */
const MODE_BADGE: Record<PermissionMode, string> = {
  default: 'Manual',
  acceptEdits: 'Edit automatically',
  plan: 'Plan mode',
  auto: 'Auto',
  bypassPermissions: 'Bypass',
};

const MODE_TITLE: Record<PermissionMode, string> = {
  default: 'Permission mode: Manual (asks before every edit)',
  acceptEdits: 'Permission mode: Edit automatically (edits files without asking)',
  plan: 'Permission mode: Plan (explores, then presents a plan first)',
  auto: 'Permission mode: Auto (approves safe actions, pauses on risky ones)',
  bypassPermissions: 'Permission mode: Bypass permissions (never asks)',
};

export interface ModeBadge {
  label: string;
  /** Tooltip / accessible description. */
  title: string;
  warn: boolean;
}

/** Badge for a tile whose mode differs from Settings › default mode. Bypass always shows (warning). */
export function modeBadge(mode: PermissionMode, defaultMode: PermissionMode): ModeBadge | null {
  if (mode === 'bypassPermissions') return { label: MODE_BADGE[mode], title: MODE_TITLE[mode], warn: true };
  if (mode === defaultMode) return null;
  return { label: MODE_BADGE[mode], title: MODE_TITLE[mode], warn: false };
}

// ---------- tile body ----------

export type TileBodyKind = 'permission' | 'vault' | 'interrupted' | 'interrupted-run' | 'stopped-for-card' | 'over-budget' | 'question' | 'job' | 'review' | 'artifact-review' | 'video' | 'queued' | 'rate-limited' | 'error' | 'activity';

/** Statuses in which an agent waits for the user (nothing is running on its own). */
const IDLE_FOR_USER = new Set<AgentSummary['status']>(['has-question', 'turn-ended', 'waiting-on-job', 'stopped', 'paused', 'done']);

/** A video export session (ADR 0052, wiki video-export.md): a Wall session whose turns deliver numbered takes. */
export function isVideoExport(a: Pick<AgentSummary, 'purpose'>): boolean {
  return a.purpose === 'video-export';
}

/** The reply box of a video export session, on its tile and in Focus: a reply asks for the next take. */
export const VIDEO_REPLY_PLACEHOLDER = 'Ask for changes to the video…';

/** A turn that ended without a submit: it asked something, or asked nothing. */
const TURN_OVER = new Set<AgentSummary['status']>(['has-question', 'turn-ended']);

/** A video session between turns: its turn ended (an artifact agent's report reads as ready for review). */
const VIDEO_IDLE = new Set<AgentSummary['status']>(['has-question', 'turn-ended', 'waiting-on-job', 'ready-for-review', 'stopped', 'paused', 'done']);

export function tileBodyKind(a: AgentSummary): TileBodyKind {
  if (a.status === 'needs-permission' && a.pendingPermission) return 'permission';
  if (heldByVault(a)) return 'vault';
  // A prompt was still open when oIDE quit (it was denied then): say so until the user replies.
  if (a.interruptedPermission && IDLE_FOR_USER.has(a.status)) return 'interrupted';
  // It was working when oIDE quit or crashed: "Interrupted" with Resume (`--resume`).
  if (a.interrupted && a.status === 'stopped') return 'interrupted-run';
  // oIDE stopped it because the person closed or deleted its card.
  if (a.stoppedFor && a.status === 'stopped') return 'stopped-for-card';
  // Unattended work over its budget per card (ADR 0039): paused after its turn, Continue gives one more.
  if (isOverBudget(a)) return 'over-budget';
  // A video export session between turns: its takes (or why the last one failed) and the reply box.
  if (isVideoExport(a) && VIDEO_IDLE.has(a.status)) {
    const v = a.videoExport;
    if (v && (v.takes.length > 0 || v.lastFailure)) return 'video';
    // No take yet: the reply box, never review actions (there is nothing to commit, merge or open a PR for).
    if (a.status === 'ready-for-review') return 'question';
  }
  // Its turn ended with a command still running: its last message, the command, and the reply box.
  if (a.status === 'waiting-on-job') return 'job';
  // A turn that ended without a submit reads the same whether it asked or not: its last message and the reply box.
  if (TURN_OVER.has(a.status)) return 'question';
  // An artifact agent's finished turn: its changes are versions of the artifact (no branch, diff or PR).
  // A reviewer (ADR 0034) has nothing to review, merge or open a pull request for: it reports to its builder.
  if (a.status === 'ready-for-review') return a.artifactId ? 'artifact-review' : a.reviewOf ? 'activity' : 'review';
  if (a.status === 'queued') return 'queued';
  if (a.status === 'rate-limited') return 'rate-limited';
  if (a.status === 'error') return 'error';
  return 'activity';
}

/** Statuses an agent can be archived from (main refuses the others): not working on a turn. */
const ARCHIVABLE = new Set<AgentSummary['status']>(['has-question', 'turn-ended', 'waiting-on-job', 'ready-for-review', 'paused', 'stopped', 'rate-limited', 'error', 'done']);

export function canArchive(a: Pick<AgentSummary, 'status'>): boolean {
  return ARCHIVABLE.has(a.status);
}

/**
 * The agent works in the project folder itself (no worktree, no branch of its own): its changes are
 * already in the user's checkout, so there is no branch to merge or open a pull request for. Older
 * summaries lack `workIn`: a repo agent with a folder but no branch is one too.
 */
/**
 * The pull request an agent's work is on: its own branch's, else the PR opened before it that it pushed its work to
 * (AgentPushedTo, e.g. asked to fix that PR's conflicts). Tile, Focus and Review show View PR for either.
 */
export function shownPr(a: Pick<AgentSummary, 'pr' | 'pushedTo'>): AgentSummary['pr'] {
  return a.pr ?? a.pushedTo?.pr;
}

export function worksInProjectFolder(a: Pick<AgentSummary, 'workIn' | 'branch' | 'worktreePath' | 'artifactId'>): boolean {
  if (a.workIn) return a.workIn === 'project-folder';
  return !a.branch && !a.artifactId && Boolean(a.worktreePath);
}

/**
 * Tile status label: "Interrupted" for an agent oIDE's restart or crash stopped mid-work, "Verifying"
 * while the verification gate checks or reviews submitted work (ADR 0036), "Has a question" while its request is one.
 */
export function tileStatusLabel(a: AgentSummary, metaLabel: string): string {
  if (a.status === 'rate-limited') return 'Paused by plan limit';
  if (isVerifying(a)) return 'Verifying';
  if (heldByVault(a)) return 'Waits for the vault';
  if (asksQuestion(a)) return 'Has a question';
  if (a.status === 'stopped' && a.interrupted) return 'Interrupted';
  return metaLabel;
}

/** Why the agent stopped, for the "Interrupted" body. */
export function interruptionText(reason: NonNullable<AgentSummary['interrupted']>['reason']): string {
  switch (reason) {
    case 'crash':
      return 'Interrupted: oIDE stopped unexpectedly while this agent was working.';
    case 'mcp-down':
      return "Not resumed: oIDE's MCP server was not running when oIDE started, so agents could not ask for permission.";
    default:
      return 'Interrupted: oIDE quit while this agent was working.';
  }
}

/** Why oIDE stopped the agent, for the tile: "Card moved to Won't do" / "Card deleted". */
export function stoppedForText(s: NonNullable<AgentSummary['stoppedFor']>): string {
  return s.reason === 'card-deleted' ? 'Card deleted' : `Card moved to ${s.column ?? 'a done column'}`;
}

/** Text after the status label: "Running · 14m", since this run began; none when the summary does not say when. */
export function statusDetail(a: AgentSummary, now: number): string | undefined {
  if (heldByVault(a)) return formatDuration(now - a.vaultWait!.since);
  return a.status === 'running' && a.runningSince !== undefined ? formatDuration(now - a.runningSince) : undefined;
}

/** Status words for the per-tile aria-live region. */
export function statusAnnouncement(a: AgentSummary, label: string): string {
  return `${a.title}: ${label}`;
}
