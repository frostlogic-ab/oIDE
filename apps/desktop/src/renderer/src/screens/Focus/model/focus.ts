/**
 * Pure helpers for the Focus screen: agent list order, mode cycling, composer messages, permission
 * copy, subagent timing, token share and timeline geometry. Tested in focus.test.ts.
 */
import { ASK_USER_QUESTION_TOOL, EXIT_PLAN_TOOL, KEEP_PLANNING_MESSAGE } from '@oide/protocol';
import type { AgentSummary, MessageAttachment, PermissionAnswer, PermissionMode, PermissionRequest, SubagentInfo, TokenUsage, UserMessage } from '@oide/protocol';
import { modelFamily } from '@oide/ui';
import { attachmentOnlyText } from '../../../lib/attachments';
import { commandLabel, splitCommands } from '../../../lib/background';
import { clockText, formatDuration } from '../../../lib/format';
import { clip, toolPath } from './transcript';
import { SKIPPED_QUESTIONS } from './questions';

// ---------- agent list ----------

/** Needs permission first, then the other needs-you states, finished turns (review, turn ended), running (or waiting on its own job), the rest. */
export function agentRank(a: AgentSummary): number {
  switch (a.status) {
    case 'needs-permission':
      return 0;
    case 'has-question':
    case 'error':
    case 'rate-limited':
      return 1;
    case 'ready-for-review':
    case 'turn-ended':
      return 2;
    case 'running':
    case 'starting':
    case 'waiting-on-job':
      return 3;
    default:
      return 4;
  }
}

/** Order of the "Agents" list; J / K walk it. Stable within a rank (creation order). */
export function sortAgentList(agents: readonly AgentSummary[]): AgentSummary[] {
  return agents
    .map((a, i) => ({ a, i }))
    .sort((x, y) => agentRank(x.a) - agentRank(y.a) || x.i - y.i)
    .map((x) => x.a);
}

const activeSub = (s: SubagentInfo) => s.status === 'running' || s.status === 'needs-permission' || s.status === 'queued';

/** Second line of an agent card in the list. `now`: for the time waited on a job oIDE cannot name. */
export function agentListLine(a: AgentSummary, now = Date.now()): { text: string; tone: 'warn' | 'dim'; mono: boolean } {
  switch (a.status) {
    case 'needs-permission':
      return { text: 'Needs permission', tone: 'warn', mono: false };
    case 'has-question':
      return { text: 'Has a question', tone: 'warn', mono: false };
    case 'turn-ended':
      return { text: 'Turn ended', tone: 'dim', mono: false };
    case 'waiting-on-job': {
      const job = splitCommands(a.backgroundCommands).running[0];
      const waited = a.jobWaitSince === undefined ? '' : ` · ${clockText(now - a.jobWaitSince)}`;
      return { text: job ? `Waiting on ${commandLabel(job)}` : `Waiting on a background job${waited}`, tone: 'dim', mono: false };
    }
    case 'rate-limited':
      return { text: 'Paused by plan limit', tone: 'warn', mono: false };
    case 'error':
      return { text: a.error ? clip(`Error · ${a.error}`, 40) : 'Error', tone: 'warn', mono: false };
    case 'ready-for-review': {
      const done = a.subagents.filter((s) => s.status === 'done').length;
      return { text: `Ready for review${done ? ` · ${done} ${done === 1 ? 'subagent' : 'subagents'} done` : ''}`, tone: 'dim', mono: false };
    }
    case 'queued':
      return { text: 'Queued', tone: 'dim', mono: false };
    case 'paused':
      return { text: 'Paused', tone: 'dim', mono: false };
    case 'stopped':
      return { text: 'Stopped', tone: 'dim', mono: false };
    default: {
      const last = [...a.activity].reverse().find((l) => !l.startsWith('⎿') && !l.startsWith('↳')) ?? 'Working…';
      const subs = a.subagents.filter(activeSub).length;
      return { text: `${clip(last.replace(/…$/, ''), 30)}${subs ? ` · ${subs} sub` : ''}`, tone: 'dim', mono: true };
    }
  }
}

// ---------- mode (header menu, Shift+Tab) ----------

export const MODE_CYCLE: readonly PermissionMode[] = ['auto', 'default', 'acceptEdits', 'plan'];

export interface ModeOptions {
  allowBypass?: boolean;
  hasAuto?: boolean;
  /** The agent CLI's Settings section that holds Allow Bypass (`Claude Code` or `Antigravity`). */
  cliLabel?: string;
}

export interface ModeChoice {
  mode: PermissionMode;
  /** Set when the mode cannot be picked for this agent; the short form shows in the menu. */
  disabled?: { hint: string; reason: string };
}

/**
 * Every mode an agent can switch to while it runs, in Shift+Tab order. Bypass is listed but
 * disabled (with the reason) unless Settings allow it (in a worktree or the project folder, ADR 0043).
 */
export function modeChoices(opts: ModeOptions = {}): ModeChoice[] {
  const out: ModeChoice[] = MODE_CYCLE.filter((m) => m !== 'auto' || opts.hasAuto !== false).map((mode) => ({ mode }));
  if (!opts.allowBypass) out.push({ mode: 'bypassPermissions', disabled: { hint: 'Off in Settings', reason: `Turn on Settings › ${opts.cliLabel ?? 'Claude Code'} › Allow Bypass permissions to use Bypass mode.` } });
  else out.push({ mode: 'bypassPermissions' });
  return out;
}

/** Next mode for Shift+Tab. Bypass joins the cycle only when Settings allow it. */
export function nextMode(current: PermissionMode, opts: ModeOptions = {}): PermissionMode {
  const cycle = modeChoices(opts)
    .filter((c) => !c.disabled)
    .map((c) => c.mode);
  const i = cycle.indexOf(current);
  return cycle[(i + 1) % cycle.length]!;
}

export const MODE_LABEL: Record<PermissionMode, string> = {
  auto: 'Auto mode',
  default: 'Manual mode',
  acceptEdits: 'Edit automatically',
  plan: 'Plan mode',
  bypassPermissions: 'Bypass mode',
};

// ---------- composer ----------

/** Verified on CLI 2.1.325 (`slash_commands` in init); used until the agent's own init reports its list. */
export const DEFAULT_SLASH_COMMANDS = ['compact', 'context', 'init'] as const;

// The `/` menu's grouping, labels, descriptions and filter: lib/slash.ts (shared SlashMenu).

export type ComposerIntent = { kind: 'send'; message: UserMessage } | { kind: 'compact' } | { kind: 'none' };

/**
 * What the composer sends. `/compact` opens the confirm dialog (never sent directly); other `/x`
 * become command messages; attached artifacts (in the order picked) become one artifact message with the text as note.
 * Pasted, dropped or picked attachments ride on the text (or artifact) message; a message with
 * attachments is never a command. Messages typed while viewing a subagent go to the lead, prefixed
 * with which subagent they concern.
 */
export function composeMessage(input: { text: string; artifactIds?: readonly string[]; subagentName?: string; commands?: readonly string[]; attachments?: readonly MessageAttachment[] }): ComposerIntent {
  const text = input.text.trim();
  const about = (t: string) => (input.subagentName ? `About the subagent "${input.subagentName}": ${t}` : t);
  const atts = input.attachments?.length ? { attachments: [...input.attachments] } : {};
  if (input.artifactIds?.length) return { kind: 'send', message: { kind: 'artifact', artifactIds: [...input.artifactIds], ...(text ? { note: about(text) } : {}), ...atts } };
  if (input.attachments?.length) return { kind: 'send', message: { kind: 'text', text: about(text || attachmentOnlyText(input.attachments)), ...atts } };
  if (!text) return { kind: 'none' };
  const m = /^\/([a-z][\w:-]*)(\s|$)/i.exec(text);
  // Only the CLI's known commands are commands; "/usr/bin is missing" stays a message.
  if (m && (input.commands ?? DEFAULT_SLASH_COMMANDS).some((c) => c.toLowerCase() === m[1]!.toLowerCase())) {
    if (m[1]!.toLowerCase() === 'compact') return { kind: 'compact' };
    return { kind: 'send', message: { kind: 'command', command: text } };
  }
  return { kind: 'send', message: { kind: 'text', text: about(text) } };
}

// ---------- permission prompt ----------

/** One labelled line of a structured permission prompt. */
export interface PromptField {
  label: string;
  value: string;
}

/** A title from an agent, shown as one plain line: no control, bidi or line-break characters. */
function oneLine(v: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control and bidi characters is the point
  return v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * What an `agents_start` prompt shows (ADR 0027): labelled fields (title, mode, where it starts,
 * model, card), each in its own row so a crafted title cannot pose as another field, and the whole
 * goal, which the prompt shows in a scrollable box. Undefined when the input is not a start request.
 */
export function startAgentPrompt(input: unknown): { fields: PromptField[]; body: string } | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const i = input as Record<string, unknown>;
  const s = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : undefined);
  const goal = s('goal');
  if (!goal) return undefined;
  const mode = s('mode');
  const model = s('model');
  const title = s('title');
  const fields: PromptField[] = [
    ...(title ? [{ label: 'Title', value: oneLine(title) }] : []),
    ...(mode ? [{ label: 'Mode', value: MODE_LABEL[mode as PermissionMode] ?? oneLine(mode) }] : []),
    { label: 'Starts from', value: s('base') === 'mine' ? "this agent's branch" : 'the default branch' },
    ...(model ? [{ label: 'Model', value: oneLine(model) }] : []),
    ...(i.card ? [{ label: 'Board card', value: 'linked to the card' }] : []),
  ];
  return { fields, body: goal };
}

/**
 * How the user answers a prompt. For a plan (ExitPlanMode) Allow means "approve the plan and start
 * implementing": `implement-auto` edits without asking, `implement-manual` asks before each edit,
 * and Deny means "keep planning".
 */
export type PermissionChoice = 'allow' | 'always' | 'deny' | 'implement-auto' | 'implement-manual';

/** True for the prompt that presents a plan: allowing it approves the plan and starts the work. */
export const isPlanApproval = (req: Pick<PermissionRequest, 'toolName'>): boolean => req.toolName === EXIT_PLAN_TOOL;

/** The plan text an ExitPlanMode prompt presents, if any. */
export function planOf(req: Pick<PermissionRequest, 'toolName' | 'input'>): string | undefined {
  if (!isPlanApproval(req) || !req.input || typeof req.input !== 'object') return undefined;
  const plan = (req.input as Record<string, unknown>).plan;
  return typeof plan === 'string' && plan.trim() ? plan : undefined;
}

/** The answer sent for a choice. Every answer quotes the exact pending request id (main refuses others). */
export function permissionAnswer(req: Pick<PermissionRequest, 'requestId' | 'toolName'>, choice: PermissionChoice): PermissionAnswer {
  const { requestId } = req;
  const plan = isPlanApproval(req);
  switch (choice) {
    case 'deny':
      // Skipping an AskUserQuestion is not refusing a tool: tell the agent to carry on.
      return { requestId, behavior: 'deny', message: plan ? KEEP_PLANNING_MESSAGE : req.toolName === ASK_USER_QUESTION_TOOL ? SKIPPED_QUESTIONS : 'Denied by user' };
    case 'always':
      // A plan is approved one at a time, a question answered each time: never saved as a rule.
      return { requestId, behavior: 'allow', always: !plan && req.toolName !== ASK_USER_QUESTION_TOOL };
    case 'implement-auto':
    case 'implement-manual':
      return plan
        ? { requestId, behavior: 'allow', always: false, implementIn: choice === 'implement-auto' ? 'acceptEdits' : 'default' }
        : { requestId, behavior: 'allow', always: false };
    default:
      return { requestId, behavior: 'allow', always: false };
  }
}

/** `fields` and `body` (the full text, scrollable): a structured prompt instead of the one-line `detail`. */
export function permissionCopy(req: PermissionRequest): { verb: string; detail: string; fields?: PromptField[]; body?: string } {
  const input = req.input;
  // agy's run_command names its command CommandLine (agy 1.5.20).
  const cmd = input && typeof input === 'object' ? ((input as Record<string, unknown>).command ?? (input as Record<string, unknown>).CommandLine) : undefined;
  const url = input && typeof input === 'object' ? (input as Record<string, unknown>).url : undefined;
  switch (req.toolName) {
    case 'Bash':
    case 'PowerShell':
    case 'run_command':
      return { verb: 'wants to run a command', detail: typeof cmd === 'string' ? cmd : req.summary };
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
    case 'edit_file':
      return { verb: 'wants to edit a file', detail: toolPath(input) ?? req.summary };
    case 'Write':
    case 'write_file':
      return { verb: 'wants to write a file', detail: toolPath(input) ?? req.summary };
    case 'Read':
    case 'read_file':
      return { verb: 'wants to read a file', detail: toolPath(input) ?? req.summary };
    case 'WebFetch':
      return { verb: 'wants to fetch a page', detail: typeof url === 'string' ? url : req.summary };
    // A research agent's web_capture (ADR 0062): oIDE opens the page in its research browser.
    case 'mcp__oide__web_capture':
      return { verb: 'wants to open a web page', detail: typeof url === 'string' ? url : req.summary };
    case EXIT_PLAN_TOOL:
      return { verb: 'has a plan ready: approve it to start implementing', detail: req.summary };
    case 'mcp__oide__agents_start': {
      const p = startAgentPrompt(input);
      return { verb: 'wants to start a new agent', detail: req.summary, ...(p ? { fields: p.fields, body: p.body } : {}) };
    }
    // A research agent hands its record over (ADR 0056): "Plan cards on Roadmap from this research".
    case 'mcp__oide__research_handoff':
      return { verb: 'wants to hand its research over', detail: req.summary };
    default: {
      const m = /^mcp__(.+?)__(.+)$/.exec(req.toolName);
      if (!m && req.toolName.startsWith('mcp_')) return { verb: `wants to use MCP: ${req.toolName.slice(4)}`, detail: req.summary };
      return { verb: m ? `wants to use ${m[1]}: ${m[2]}` : `wants to use ${req.toolName}`, detail: req.summary };
    }
  }
}

/**
 * What a transcript tool call ran or touched, for the tool line's right-click menu: the command of a
 * Bash / PowerShell / run_command call, or the file of a Read / Edit / Write call (and agy's
 * read_file / edit_file / write_file; Codex reaches us as Bash / Edit / Write). Read through
 * `permissionCopy`, so there is one parser for every CLI's tool names.
 */
export function toolCallTarget(toolName: string, input: unknown): { command?: string; path?: string } {
  const { verb, detail } = permissionCopy({ requestId: '', agentId: '', toolName, input, summary: '', createdAt: 0 });
  if (!detail) return {};
  if (verb === 'wants to run a command') return { command: detail };
  if (/^wants to (read|edit|write) a file$/.test(verb)) return { path: detail };
  return {};
}

/**
 * `path` as Files opens it: relative to the agent's worktree `root`, with `/` separators. A relative
 * path is taken as already under the root; an absolute one outside the root gives undefined.
 */
export function worktreeRelativePath(path: string, root: string): string | undefined {
  const p = path.replace(/\\/g, '/');
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const absolute = p.startsWith('/') || /^[A-Za-z]:\//.test(p);
  if (!absolute) {
    const rel = p.replace(/^\.\//, '');
    return rel && !rel.split('/').includes('..') ? rel : undefined;
  }
  // Windows paths compare without case (C:/Users vs c:/users); POSIX ones exactly.
  const win = /^[A-Za-z]:\//.test(r);
  const same = win ? p.toLowerCase().startsWith(`${r.toLowerCase()}/`) : p.startsWith(`${r}/`);
  return same ? p.slice(r.length + 1) || undefined : undefined;
}

// ---------- subagents ----------

export function tokenTotal(u: TokenUsage | undefined): number {
  return u ? u.input + u.output + u.cacheRead + u.cacheCreation : 0;
}

/** Display tokens (input + output, as the CLI's own counters do). */
export function tokenCount(u: TokenUsage | undefined): number {
  return u ? u.input + u.output : 0;
}

/** Share (0–1) of the agent's tokens used by its subagents. `agent.usage` includes subagent usage. */
export function subagentTokenShare(agent: Pick<AgentSummary, 'usage' | 'subagents'>): number {
  const total = tokenTotal(agent.usage);
  if (!total) return 0;
  const subs = agent.subagents.reduce((n, s) => n + tokenTotal(s.usage), 0);
  return Math.min(1, subs / total);
}

/** "Done in 2m", "Running 5m", "Needs permission · 8m", "Queued". */
export function subagentStatusText(s: SubagentInfo, now = Date.now()): string {
  const since = s.startedAt ? formatDuration((s.endedAt ?? now) - s.startedAt) : '';
  switch (s.status) {
    case 'done':
      return since ? `Done in ${since}` : 'Done';
    case 'running':
      return since ? `Running ${since}` : 'Running';
    case 'needs-permission':
      return since ? `Needs permission · ${since}` : 'Needs permission';
    case 'error':
      return since ? `Failed after ${since}` : 'Failed';
    case 'stopped':
      return 'Stopped';
    default:
      return 'Queued';
  }
}

export const isSubagentActive = activeSub;

const TIER_LABEL: Record<string, string> = { simple: 'simple', standard: 'standard', complex: 'complex', custom: 'custom' };
export const routeLabel = (s: SubagentInfo): string => (s.tier ? TIER_LABEL[s.tier]! : (s.subagentType ?? 'custom'));

/** "Sonnet · medium" chip and "Sonnet, medium effort" line. */
export function modelEffort(s: SubagentInfo, sep: ' · ' | ', ' = ' · '): string {
  const fam = modelFamily(s.model);
  if (!s.effort) return fam;
  return sep === ', ' ? `${fam}, ${s.effort} effort` : `${fam} · ${s.effort}`;
}

/** "3 subagents · 1 needs you · 1 running · 1 done" parts. */
export function subagentSummary(subs: readonly SubagentInfo[]): { total: string; parts: Array<{ text: string; warn?: boolean }> } {
  const count = (st: string) => subs.filter((s) => s.status === st).length;
  const parts: Array<{ text: string; warn?: boolean }> = [];
  const need = count('needs-permission');
  if (need) parts.push({ text: `${need} needs you`, warn: true });
  for (const [st, label] of [['running', 'running'], ['queued', 'queued'], ['done', 'done'], ['error', 'failed'], ['stopped', 'stopped']] as const) {
    const n = count(st);
    if (n) parts.push({ text: `${n} ${label}` });
  }
  return { total: `${subs.length} ${subs.length === 1 ? 'subagent' : 'subagents'}`, parts };
}

/** "Opus leads and routes each task. Simple goes to Haiku, standard to Sonnet." from the tiers seen. */
export function routingLine(leadModel: string, subs: readonly SubagentInfo[]): string {
  const tiers = new Map<string, string>();
  for (const s of subs) if (s.tier && s.tier !== 'custom' && !tiers.has(s.tier)) tiers.set(s.tier, modelFamily(s.model));
  const lead = modelFamily(leadModel);
  if (!tiers.size) return `${lead} leads. Subagents use the model their task asks for.`;
  const order = ['simple', 'standard', 'complex'].filter((t) => tiers.has(t));
  const parts = order.map((t, i) => (i === 0 ? `${t[0]!.toUpperCase()}${t.slice(1)} goes to ${tiers.get(t)}` : `${t} to ${tiers.get(t)}`));
  return `${lead} leads and routes each task. ${parts.join(', ')}.`;
}

export interface TimelineBar {
  id: string;
  left: number;
  width: number;
}

/** Bars (percent of the agent's run so far) for the Subagents tab timeline. */
export function timeline(agentStart: number, subs: readonly SubagentInfo[], now = Date.now()): { bars: TimelineBar[]; spanMs: number } {
  const span = Math.max(1, now - agentStart);
  const bars = subs.map((s) => {
    const start = s.startedAt ?? now;
    const end = s.endedAt ?? now;
    const left = Math.min(100, Math.max(0, ((start - agentStart) / span) * 100));
    const width = Math.max(1.5, Math.min(100 - left, ((end - start) / span) * 100));
    return { id: s.id, left: Math.round(left * 10) / 10, width: Math.round(width * 10) / 10 };
  });
  return { bars, spanMs: span };
}

/** Header meta "running 19m" / "needs permission · 19m" / "paused". */
export function runningText(a: AgentSummary, now = Date.now()): string {
  const d = formatDuration(now - a.createdAt);
  if (a.status === 'running' || a.status === 'starting' || a.status === 'needs-permission') return `running ${d}`;
  if (a.status === 'waiting-on-job') return `waiting on a job · ${d}`;
  return `${a.status.replace(/-/g, ' ')} · ${d}`;
}
