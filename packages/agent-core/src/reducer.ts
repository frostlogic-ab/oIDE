import {
  AGENT_PROVIDER_LABELS,
  PermissionMode,
  TodoItem,
  providerOf,
  startsAfterUnlock,
  summarizeTool,
  type AgentProvider,
  type AgentPurpose,
  baseModelId,
  contextWindowFor,
  type AgentEvent,
  type AgentStatus,
  type AgentSummary,
  type AutopilotMark,
  type AutoBlocked,
  type Effort,
  type SubagentInfo,
  type TokenUsage,
  type WorkIn,
  type VaultWait,
} from '@oide/protocol';
import { z } from 'zod';
import type { TierInfo } from './args.js';
import { ContextWindowBook } from './context-window.js';
import { BackgroundCommandTracker } from './background.js';
import { SubagentTracker } from './subagents.js';

/**
 * Events → AgentSummary (the Wall tile). Status table from the build brief:
 * Queued (supervisor), Running (a message was sent, no result yet), Needs permission (pending MCP prompt),
 * Has a question (result without submit_for_review whose last message asks the user something), Turn ended
 * (such a result that asks nothing, or a turn that failed; ADR 0064), Waiting on a job (such a turn end while a
 * command the agent started still runs in the background; ADR 0064), Ready for review (submit_for_review called),
 * Error (non-zero exit, auth error), Paused by plan limit (rate-limit event; no auto retry).
 * One refinement (ADR 0016): a follow-up turn on an agent that already submitted for review goes back
 * to Ready for review when its last message asks the user nothing (a status report, "CI is green").
 * Artifact agents never call submit_for_review (their contract ends a turn with a short report of
 * what changed): a turn of theirs that asks the user nothing is Ready for review too (ADR 0026).
 */

export interface ReducerOptions {
  tiers?: Record<string, TierInfo>;
  activityLimit?: number;
  /** Context windows learned from the CLI, shared across agents by the supervisor. */
  windows?: ContextWindowBook;
}

const EPHEMERAL = new Set(['Thinking…', 'Writing…']);
/** Idle statuses a turn the CLI starts on its own (no message from the user) turns back into running. */
const WOKEN: ReadonlySet<AgentStatus> = new Set(['has-question', 'turn-ended', 'waiting-on-job', 'ready-for-review']);
/** A turn ended and settled: the process exiting afterwards is not a crash of that work. */
const SETTLED: ReadonlySet<AgentStatus> = new Set(['has-question', 'turn-ended', 'waiting-on-job', 'ready-for-review', 'done']);
const MAX_LINE = 90;
/** The window assumed when a request outgrows the table's guess (the largest window the CLI reports today). */
const LARGE_WINDOW = 1_000_000;

function clip(s: string, n = MAX_LINE): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** A `vault_ask` call of the agent is under way: its turn stands still until the call returns. */
const vaultCallWaits = (s: Pick<AgentSummary, 'vaultWait'>): boolean => s.vaultWait !== undefined && !s.vaultWait.noAnswer && !startsAfterUnlock(s.vaultWait);

const QUESTION_MARK = /\?(?=$|[\s"')\]*_.,:;!])/m;
const ASKS_USER =
  /\b(?:let me know|please (?:confirm|choose|decide|advise|tell me|reply|answer)|tell me (?:which|whether|if|what|how)|(?:waiting|wait) for your|your call|up to you|i need (?:you|your)|need your (?:input|answer|decision|go-ahead|approval))\b/i;

/**
 * Whether an agent's final message asks the user something: a question mark outside code and links,
 * or a plain request for an answer ("Let me know which you prefer."). Errs towards yes, since a missed
 * question leaves the user unaware the agent is waiting on them.
 */
export function asksUser(text: string | undefined): boolean {
  if (!text?.trim()) return false;
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/\bhttps?:\/\/\S+/gi, ' ')
    .replace(/\]\([^)\s]*\)/g, '] ');
  return QUESTION_MARK.test(prose) || ASKS_USER.test(prose);
}

/** Show a path relative to the worktree, with forward slashes. */
export function relPath(p: string, cwd?: string): string {
  let out = p.replace(/\\/g, '/');
  if (cwd) {
    const base = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
    if (out.toLowerCase().startsWith(`${base.toLowerCase()}/`)) out = out.slice(base.length + 1);
  }
  return out;
}

/** "Read src/x.ts", "Edit …", "Run npm test" from a tool_use. */
export function describeToolUse(name: string, input: unknown, cwd?: string): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : undefined);
  const path = s('file_path') ?? s('notebook_path') ?? s('path') ?? s('Path');
  switch (name) {
    // Antigravity (agy) tools, recorded on agy 1.5.20 (ADR 0030).
    case 'read_file':
      return clip(`Read ${path ? relPath(path, cwd) : 'file'}`);
    case 'edit_file':
      return clip(`Edit ${path ? relPath(path, cwd) : 'file'}`);
    case 'write_file':
      return clip(`Write ${path ? relPath(path, cwd) : 'file'}`);
    case 'run_command':
      return clip(`Run ${s('CommandLine') ?? s('toolSummary') ?? 'command'}`);
    case 'update_steps':
      return 'Update plan';
    case 'invoke_subagent':
      return clip(`Delegate: ${s('Role') ?? s('TypeName') ?? 'subagent'}`);
    case 'mcp_oide_set_title':
      return 'Name the task';
    case 'mcp_oide_submit_for_review':
      return 'Submit for review';
    case 'Read':
      return clip(`Read ${path ? relPath(path, cwd) : 'file'}`);
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return clip(`Edit ${path ? relPath(path, cwd) : 'file'}`);
    case 'Write':
      return clip(`Write ${path ? relPath(path, cwd) : 'file'}`);
    case 'Bash':
    case 'PowerShell':
      return clip(`Run ${s('command') ?? s('description') ?? 'command'}`);
    case 'Grep':
      return clip(`Search ${s('pattern') ?? ''}`);
    case 'Glob':
      return clip(`Find ${s('pattern') ?? ''}`);
    case 'WebFetch':
      return clip(`Fetch ${s('url') ?? ''}`);
    case 'WebSearch':
      return clip(`Search the web for ${s('query') ?? ''}`);
    case 'TodoWrite':
      return 'Update plan';
    case 'ExitPlanMode':
      return 'Plan ready';
    case 'ToolSearch':
      return 'Load tools';
    case 'Agent':
    case 'Task':
      return clip(`Delegate: ${s('description') ?? s('subagent_type') ?? 'subagent'}`);
    case 'mcp__oide__set_title':
      return 'Name the task';
    case 'mcp__oide__submit_for_review':
      return 'Submit for review';
    case 'mcp__oide__permission_prompt':
      return 'Ask permission';
    default: {
      const m = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name);
      if (m) return clip(`${m[1]}: ${m[2]}`);
      // agy names MCP tools `mcp_<server>_<tool>`; its own tools often carry a `toolSummary`.
      if (name.startsWith('mcp_')) return clip(`MCP: ${name.slice(4)}`);
      const summary = s('toolSummary');
      return clip(summary ?? name);
    }
  }
}

/** CLI mode strings → oIDE PermissionMode (`manual` is the CLI's new name for `default`). */
export function toPermissionMode(mode: string | undefined): PermissionMode | undefined {
  if (!mode) return undefined;
  if (mode === 'manual') return 'default';
  const r = PermissionMode.safeParse(mode);
  return r.success ? r.data : undefined;
}

export interface NewSummaryInput {
  id: string;
  projectId: string;
  title: string;
  mode: PermissionMode;
  model: string;
  /** The agent CLI it runs on; unset = Claude Code. */
  provider?: AgentProvider;
  status?: AgentStatus;
  attemptGroup?: string;
  sessionId?: string;
  workIn?: WorkIn;
  artifactId?: string;
  /** What it is for (`AgentSpec.purpose`), e.g. a video export session (ADR 0052). */
  purpose?: AgentPurpose;
  /** A board's planning agent (kanban-boards.md › Plan with an agent). */
  boardPlan?: true;
  /** A board's triage agent (ADR 0057). */
  boardTriage?: true;
  startedBy?: string;
  /** Started by Autopilot for a board card (ADR 0039). */
  autopilot?: AutopilotMark;
  /** Started by a schedule (ADR 0039, Schedules): its id. */
  schedule?: string;
  /** A reviewer: the builder agent it reviews (ADR 0034). */
  reviewOf?: string;
  /** What kind of agent oIDE runs for itself (ADR 0059): `orchestrator`. */
  kind?: AgentSummary['kind'];
  effort?: Effort;
  /** `false` for a new agent: its CLI has not run yet (`AgentSummary.started`). */
  started?: boolean;
  now?: number;
}

export function createSummary(input: NewSummaryInput): AgentSummary {
  const now = input.now ?? Date.now();
  return {
    id: input.id,
    projectId: input.projectId,
    title: input.title,
    status: input.status ?? 'queued',
    mode: input.mode,
    model: input.model,
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.started !== undefined ? { started: input.started } : {}),
    ...(input.attemptGroup ? { attemptGroup: input.attemptGroup } : {}),
    ...(input.workIn ? { workIn: input.workIn } : {}),
    ...(input.artifactId ? { artifactId: input.artifactId } : {}),
    ...(input.purpose ? { purpose: input.purpose } : {}),
    ...(input.boardPlan ? { boardPlan: true as const } : {}),
    ...(input.boardTriage ? { boardTriage: true as const } : {}),
    ...(input.startedBy ? { startedBy: input.startedBy } : {}),
    ...(input.autopilot ? { autopilot: input.autopilot } : {}),
    ...(input.schedule ? { schedule: input.schedule } : {}),
    ...(input.reviewOf ? { reviewOf: input.reviewOf } : {}),
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    activity: [],
    contextUsed: 0,
    contextWindow: contextWindowFor(input.model),
    usage: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    subagents: [],
    todos: [],
    backgroundTasks: 0,
    backgroundCommands: [],
    createdAt: now,
    updatedAt: now,
  };
}

const TodoInput = z.looseObject({ todos: z.array(TodoItem) });

function add(a: TokenUsage, b: TokenUsage): TokenUsage {
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheCreation: a.cacheCreation + b.cacheCreation };
}

export interface ApplyResult {
  summary: AgentSummary;
  /** False when the event did not change the summary (e.g. a repeated partial). */
  changed: boolean;
  /** Subagents whose info changed; the supervisor turns these into `subagent` events. */
  subagents: SubagentInfo[];
}

export class AgentReducer {
  summary: AgentSummary;
  readonly tracker: SubagentTracker;
  /** The agent's background commands (ADR 0054). */
  readonly background: BackgroundCommandTracker;
  private readonly activityLimit: number;
  private readonly seenUsage = new Set<string>();
  private reviewSinceSend = false;
  /** An artifact agent's last turn ended with a report, not a question (it never submits for review). */
  private artifactTurnDone = false;
  private readonly windows: ContextWindowBook;
  private lastStderr = '';
  private leadUsage: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  /** The CLI's `total_cost_usd` is cumulative per process; this is the last value of the current one. */
  private processCost = 0;
  /**
   * Auto-mode blocks of the current turn the agent has not since done after all, by call (tool + summary). A later
   * call of the same tool and summary that runs takes its block off; what is left when the turn ends is `autoBlocked`.
   * Claude Code only: only its parser emits `auto-denied`.
   */
  private readonly turnBlocks = new Map<string, AutoBlocked['last']>();
  /** Calls made since a block that repeat a blocked call (tool_use id → its block's key), until their result. */
  private readonly retries = new Map<string, string>();

  constructor(initial: AgentSummary, opts: ReducerOptions = {}) {
    this.summary = { ...initial };
    this.windows = opts.windows ?? new ContextWindowBook();
    // A restored summary keeps the window the CLI reported last time; the table never reports more
    // than the CLI, so a larger stored value was learned (a smaller one may be a stale table value).
    if (initial.model && !this.windows.has(initial.model) && initial.contextWindow > contextWindowFor(initial.model)) {
      this.windows.learn(initial.model, initial.contextWindow);
    }
    this.tracker = new SubagentTracker(initial.id, { ...(opts.tiers ? { tiers: opts.tiers } : {}), windowFor: (m) => this.windows.get(m) });
    // A new reducer has no process behind it yet: commands the summary lists as running ended with the old one.
    this.background = new BackgroundCommandTracker(initial.id, {
      ...(initial.provider ? { provider: initial.provider } : {}),
      initial: initial.backgroundCommands ?? [],
      now: initial.updatedAt,
    });
    this.summary.backgroundCommands = this.background.list();
    this.activityLimit = opts.activityLimit ?? 6;
    if (initial.review) this.reviewSinceSend = initial.status === 'ready-for-review';
    this.artifactTurnDone = Boolean(initial.artifactId) && initial.status === 'ready-for-review';
  }

  /**
   * The lead model's window from a result. `modelUsage` lists every model the turn used (a subagent
   * on another model, the CLI's own background calls), so the lead's entry is picked by id; the
   * largest one is only used when the result has no per-model map (events stored by older builds).
   */
  private resultWindow(model: string, perModel: Record<string, number> | undefined, largest: number | undefined): number | undefined {
    if (perModel) {
      for (const [m, w] of Object.entries(perModel)) this.windows.learn(m, w);
      const entries = Object.entries(perModel);
      const lead = baseModelId(model);
      const hit = entries.find(([m]) => baseModelId(m) === lead);
      if (hit) return hit[1];
      if (entries.length === 1) {
        this.windows.learn(model, entries[0]![1]);
        return entries[0]![1];
      }
      return this.windows.has(model) ? this.windows.get(model) : undefined;
    }
    if (largest) this.windows.learn(model, largest);
    return largest;
  }

  /**
   * It submitted for review and no message was sent since: the submitted work is what it last left.
   * An artifact agent whose last turn reported back (no question) stands the same way.
   */
  get reviewStands(): boolean {
    return (this.reviewSinceSend && Boolean(this.summary.review)) || this.artifactTurnDone;
  }

  /**
   * What the agent goes back to when it resumes with nothing to send: what its last turn left. A review that
   * stands, else a question when its last message asks one, else a turn that ended.
   */
  get settledStatus(): AgentStatus {
    if (this.reviewStands) return 'ready-for-review';
    return asksUser(this.summary.lastMessage) ? 'has-question' : 'turn-ended';
  }

  /** Tokens of the lead only (subagents excluded), for the token share. */
  get leadTokens(): TokenUsage {
    return { ...this.leadUsage };
  }

  apply(e: AgentEvent): ApplyResult {
    const before = this.summary;
    const s: AgentSummary = { ...this.summary, activity: [...this.summary.activity] };
    const subChanges = this.tracker.onEvent(e);
    const commandChanges = this.background.onEvent(e);
    const lead = !e.parentToolUseId;

    const pushActivity = (line: string, ephemeral = false) => {
      const last = s.activity[s.activity.length - 1];
      if (last !== undefined && EPHEMERAL.has(last)) s.activity.pop();
      if (ephemeral && s.activity[s.activity.length - 1] === line) return;
      s.activity.push(line);
      if (s.activity.length > this.activityLimit) s.activity.splice(0, s.activity.length - this.activityLimit);
    };
    const dropEphemeral = () => {
      const last = s.activity[s.activity.length - 1];
      if (last !== undefined && EPHEMERAL.has(last)) s.activity.pop();
    };
    // The CLI starts turns of its own: a background subagent's report wakes the lead after its turn
    // ended. The lead is working again, so it no longer has a question or waits for review. The next
    // result settles the status again (a submitted review still wins, see statusAfterResult).
    const leadWorking = () => {
      if (lead && WOKEN.has(s.status)) s.status = 'running';
    };

    switch (e.type) {
      case 'status':
        s.status = e.status;
        if (e.status === 'running' && e.detail !== 'compact' && e.detail !== 'resume') {
          this.reviewSinceSend = false;
          this.artifactTurnDone = false;
          delete s.error;
        }
        if (e.status === 'starting' && e.detail) pushActivity(clip(e.detail));
        break;
      case 'init':
        this.processCost = 0;
        if (e.sessionId) {
          s.sessionId = e.sessionId;
          delete s.freshSession;
        }
        if (e.model) {
          s.model = e.model;
          s.contextWindow = this.windows.get(e.model);
        }
        {
          const m = toPermissionMode(e.permissionMode);
          if (m) s.mode = m;
        }
        if (s.status === 'starting') s.status = 'running';
        break;
      case 'session-renewed':
        // Codex and Antigravity named the new session already (init); Claude Code's is known to the CLI from its first turn.
        if (s.sessionId !== e.sessionId) {
          s.sessionId = e.sessionId;
          s.freshSession = true;
        }
        // The new session's context is empty; what the agent used in tokens and cost keeps adding up.
        s.contextUsed = 0;
        delete s.contextBaseline;
        this.processCost = 0;
        break;
      case 'mode-changed': {
        const m = toPermissionMode(e.mode);
        if (m) s.mode = m;
        // A mode change (agents.setMode, or the CLI's own after a plan) is the person deciding what Auto may do.
        if (m) delete s.autoBlocked;
        break;
      }
      case 'model-changed':
        s.model = e.model;
        s.contextWindow = this.windows.get(e.model);
        if (e.effort) s.effort = e.effort;
        else delete s.effort;
        break;
      case 'partial':
        leadWorking();
        if (lead && e.kind === 'thinking') pushActivity('Thinking…', true);
        else if (lead && e.kind === 'text') pushActivity('Writing…', true);
        break;
      case 'thinking':
        leadWorking();
        if (lead) pushActivity('Thinking…', true);
        break;
      case 'assistant-text':
        leadWorking();
        if (lead) {
          dropEphemeral();
          if (e.text.trim()) s.lastMessage = e.text;
        }
        break;
      case 'tool-use':
        leadWorking();
        if (this.turnBlocks.size) {
          const key = blockKey(e.name, summarizeTool(e.name, e.input));
          if (this.turnBlocks.has(key)) this.retries.set(e.toolUseId, key);
        }
        if (lead) {
          pushActivity(describeToolUse(e.name, e.input, s.worktreePath));
          if (e.name === 'TodoWrite') {
            const r = TodoInput.safeParse(e.input);
            if (r.success) s.todos = r.data.todos;
          }
          if (e.name === 'ExitPlanMode') {
            const plan = (e.input as { plan?: unknown } | undefined)?.plan;
            if (typeof plan === 'string') s.planText = plan;
          }
        }
        break;
      case 'todos':
        s.todos = e.todos;
        break;
      case 'usage': {
        const key = e.messageId ? `${e.parentToolUseId ?? ''}:${e.messageId}` : `seq:${e.seq}`;
        if (!this.seenUsage.has(key)) {
          this.seenUsage.add(key);
          s.usage = add(s.usage, e.usage);
          if (lead) this.leadUsage = add(this.leadUsage, e.usage);
        }
        // Context = what the latest lead request sent: input + cache read + cache creation (output is
        // not in it yet). Matches the CLI's own /context total (fixtures real-context-*.jsonl).
        if (lead && !e.totalsOnly) {
          const used = e.usage.input + e.usage.cacheRead + e.usage.cacheCreation;
          if (used > 0) {
            s.contextUsed = used;
            s.contextBaseline ??= used;
            // A request larger than the window proves the window is wrong (an unverified model on the
            // 200k fallback before its first result). Assume the next size up until the CLI reports it.
            if (used > s.contextWindow && !this.windows.has(s.model)) s.contextWindow = LARGE_WINDOW;
          }
        }
        break;
      }
      case 'context-usage':
        if (lead) {
          s.contextUsed = e.used;
          // Codex and Antigravity report it here only; agy says 0 before the first request.
          if (e.used > 0) s.contextBaseline ??= e.used;
          s.contextWindow = e.window;
          this.windows.learn(e.model ?? s.model, e.window);
        }
        break;
      case 'result':
        {
          const w = this.resultWindow(s.model, e.contextWindows, e.contextWindow);
          if (w) s.contextWindow = w;
        }
        if (e.totalCostUsd !== undefined && e.totalCostUsd >= 0) {
          // A smaller total than before means a new process whose init we did not see.
          const delta = e.totalCostUsd >= this.processCost ? e.totalCostUsd - this.processCost : e.totalCostUsd;
          this.processCost = e.totalCostUsd;
          s.costUsd = Math.round(((s.costUsd ?? 0) + delta) * 1e6) / 1e6;
        }
        dropEphemeral();
        if (this.turnBlocks.size) {
          const blocks = [...this.turnBlocks.values()];
          s.autoBlocked = { count: (s.autoBlocked?.count ?? 0) + blocks.length, last: blocks.reduce((a, b) => (b.at >= a.at ? b : a)) };
          this.turnBlocks.clear();
          this.retries.clear();
        }
        s.status = this.statusAfterResult(s, e);
        this.artifactTurnDone = Boolean(s.artifactId) && s.status === 'ready-for-review';
        if (s.status === 'error' && e.isError && e.text) s.error = e.text;
        break;
      case 'background-tasks':
        s.backgroundTasks = e.count;
        // A shell command left running (a dev server, a watcher) is not the agent working: it is shown on its own
        // (backgroundCommands). Without the list (an entry did not parse) every task counts, as before.
        s.workingBackgroundTasks = e.tasks ? e.tasks.filter((t) => t.taskType !== 'local_bash').length : e.count;
        break;
      case 'permission-request':
        s.pendingPermission = e.request;
        if (s.status !== 'paused' && s.status !== 'stopped') s.status = 'needs-permission';
        if (e.request.subagentId) {
          const sub = this.tracker.setNeedsPermission(e.request.subagentId, true);
          if (sub) subChanges.push(sub);
        }
        break;
      case 'permission-resolved':
        if (s.pendingPermission?.requestId === e.requestId) {
          const subId = s.pendingPermission.subagentId;
          if (e.reason === 'quit') {
            const p = s.pendingPermission;
            s.interruptedPermission = { toolName: p.toolName, ...(p.summary ? { summary: p.summary } : {}), at: e.ts };
          }
          delete s.pendingPermission;
          if (s.status === 'needs-permission' && !vaultCallWaits(s)) s.status = this.reviewSinceSend ? 'ready-for-review' : 'running';
          if (subId) {
            const sub = this.tracker.setNeedsPermission(subId, false);
            if (sub) subChanges.push(sub);
          }
        }
        break;
      case 'title-changed':
        if (lead && s.title !== e.title) s.title = e.title;
        break;
      case 'review-submitted':
        s.review = e.review;
        this.reviewSinceSend = true;
        if (s.status !== 'needs-permission') s.status = 'ready-for-review';
        // Merge conflicts oIDE sent are resolved once the agent submits again (the user merges by hand).
        if (lead) delete s.mergeConflict;
        // So is "Conflicts with main": the next keep-current round looks again.
        if (lead) delete s.baseConflict;
        pushActivity('Submitted for review');
        break;
      case 'rate-limit':
        s.status = 'rate-limited';
        s.error = e.message;
        if (e.resetAt !== undefined) s.rateLimitResetAt = e.resetAt;
        else if (s.planUsage?.resetsAt && s.planUsage.resetsAt > e.ts) s.rateLimitResetAt = s.planUsage.resetsAt;
        break;
      case 'plan-usage':
        s.planUsage = {
          status: e.status,
          ...(e.window ? { window: e.window } : {}),
          ...(e.utilization !== undefined ? { utilization: e.utilization } : {}),
          ...(e.resetsAt !== undefined ? { resetsAt: e.resetsAt } : {}),
        };
        break;
      case 'compact':
        if (e.phase === 'started') pushActivity('Compacting context…');
        else if (e.phase === 'done') {
          pushActivity('Compacted context');
          if (e.postTokens !== undefined) s.contextUsed = e.postTokens;
        } else pushActivity('Compaction failed');
        break;
      case 'error':
        s.error = e.message;
        if (e.code === 'auth' || e.code === 'spawn' || e.code === 'model_not_found') s.status = 'error';
        break;
      case 'stderr':
        if (e.text.trim()) this.lastStderr = e.text.trim();
        break;
      case 'exit':
        s.exitCode = e.code;
        delete s.pendingPermission;
        // One whose call is over (`noAnswer`) waits on without a process: the answer starts it again.
        if (vaultCallWaits(s)) delete s.vaultWait;
        s.backgroundTasks = 0;
        if (s.workingBackgroundTasks !== undefined) s.workingBackgroundTasks = 0;
        if (s.status === 'stopped' || s.status === 'paused') {
          s.status = 'stopped';
        } else if (SETTLED.has(s.status)) {
          // Its turn had ended: a process that goes away between turns (oIDE or the OS ended it, a
          // Windows console close is 0xC000013A) leaves the work as it was. The next message resumes it.
          // Its background commands ended with it, so `waiting-on-job` becomes `turn-ended` below.
        } else if (e.code !== 0 && s.status !== 'rate-limited') {
          s.status = 'error';
          s.error ??= `${AGENT_PROVIDER_LABELS[providerOf(s)]} CLI exited with ${e.code === null ? `signal ${e.signal ?? 'unknown'}` : `code ${e.code}`}${this.lastStderr ? `: ${clip(this.lastStderr, 200)}` : ''}`;
        } else if (s.status === 'running' || s.status === 'starting' || s.status === 'needs-permission') {
          s.status = 'stopped';
        }
        break;
      case 'user-text':
        // The user answered the agent after a prompt was cut off by quitting: the note has done its job.
        // An oIDE heads-up (`notice`) is neither: the agent carries on with what it was doing.
        if (lead && !e.notice) delete s.interruptedPermission;
        // So is what Auto mode blocked: the person has answered it.
        if (lead && !e.notice) {
          delete s.autoBlocked;
          this.turnBlocks.clear();
          this.retries.clear();
        }
        if (lead && e.origin === 'oide' && !e.notice) pushActivity('Resolving merge conflicts');
        break;
      case 'auto-denied':
        // Subagents' blocks count too: the lead often ends its turn on a subagent's report of one.
        this.retries.delete(e.toolUseId);
        {
          const key = blockKey(e.tool, e.summary);
          this.turnBlocks.delete(key);
          this.turnBlocks.set(key, { toolUseId: e.toolUseId, tool: e.tool, summary: e.summary, at: e.ts });
        }
        break;
      case 'tool-result': {
        const key = this.retries.get(e.toolUseId);
        if (key !== undefined) {
          this.retries.delete(e.toolUseId);
          // The blocked call ran after all (a retry the classifier allowed, or the person allowed at the prompt).
          if (!e.isError) this.turnBlocks.delete(key);
        }
        break;
      }
      case 'subagent':
      case 'subagent-task':
      case 'unknown':
        break;
    }

    // A message to the agent or an answered prompt would show it as running while its `vault_ask` call still waits.
    if (vaultCallWaits(s) && s.status === 'running') s.status = 'needs-permission';

    // The reset time belongs to one wait, which ends when a turn runs again (not while it is queued, starting or paused): a
    // later limit without a time must not show it.
    if (s.status === 'running') delete s.rateLimitResetAt;

    // The last command it waited on ended (or its process did): the CLI wakes the agent next, or nothing does.
    if (s.status === 'waiting-on-job' && !this.jobLive(s)) s.status = 'turn-ended';
    if (s.status !== 'waiting-on-job') delete s.jobWaitSince;
    else if (before.status !== 'waiting-on-job') s.jobWaitSince = e.ts;
    // Every way back to running starts a new run, an answered permission prompt too: the agent stood still until then.
    if (s.status !== 'running') delete s.runningSince;
    else if (before.status !== 'running') s.runningSince = e.ts;

    if (subChanges.length) s.subagents = this.tracker.list();
    if (commandChanges.length) s.backgroundCommands = this.background.list();
    const changed = summaryChanged(before, s);
    if (changed) s.updatedAt = e.ts;
    this.summary = s;
    return { summary: s, changed, subagents: dedupeById(subChanges) };
  }

  /**
   * A `vault_ask` call waits for the person, or none does any more. Not an event: the transcript has the tool call
   * itself. The status follows as for a permission prompt, but not for a wait whose call is over (`noAnswer`): that
   * agent works on, or its turn ended. False when nothing changed.
   */
  setVaultWait(wait: VaultWait | undefined, at: number): boolean {
    const before = this.summary;
    const s: AgentSummary = { ...before };
    if (wait) s.vaultWait = wait;
    else delete s.vaultWait;
    if (vaultCallWaits(s)) {
      if (s.status === 'running' || s.status === 'starting' || WOKEN.has(s.status)) s.status = 'needs-permission';
    } else if (vaultCallWaits(before) && s.status === 'needs-permission' && !s.pendingPermission) {
      s.status = this.reviewSinceSend ? 'ready-for-review' : 'running';
    }
    if (s.status !== 'waiting-on-job') delete s.jobWaitSince;
    if (s.status !== 'running') delete s.runningSince;
    else if (before.status !== 'running') s.runningSince = at;
    if (!summaryChanged(before, s)) return false;
    s.updatedAt = at;
    this.summary = s;
    return true;
  }

  /**
   * Whether a command the agent started still runs in the background. The CLI's own list knows every command of
   * Claude Code's; Codex and Antigravity send none, so there the tracker counts the calls their turn left open.
   */
  private jobLive(s: AgentSummary): boolean {
    return (s.backgroundTasks ?? 0) > 0 || this.background.running() > 0;
  }

  private statusAfterResult(s: AgentSummary, e: Extract<AgentEvent, { type: 'result' }>): AgentStatus {
    if (s.status === 'rate-limited' || s.status === 'paused' || s.status === 'stopped') return s.status;
    if (e.isError && e.apiErrorStatus === 429) return 'rate-limited';
    if (s.status === 'error' && s.error) return 'error';
    if (s.pendingPermission) return 'needs-permission';
    if (this.reviewSinceSend) return 'ready-for-review';
    if ((s.workingBackgroundTasks ?? s.backgroundTasks ?? 0) > 0) return 'running';
    if (e.isError && e.subtype !== 'error_during_execution' && e.apiErrorStatus) return 'error';
    // A follow-up turn after an earlier submit_for_review that only reports back (no question) leaves
    // the submitted work standing: it is ready for review again, not waiting on an answer.
    if (s.review && !e.isError && !asksUser(e.text ?? s.lastMessage)) return 'ready-for-review';
    // An artifact agent ends every turn with a short report instead of submit_for_review: its changes
    // are already versions of the artifact, so a turn that asks nothing leaves them ready for review.
    if (s.artifactId && !e.isError && !asksUser(e.text ?? s.lastMessage)) return 'ready-for-review';
    // Nothing submitted: it waits on the person only when it asked something (a turn cut short or failed did not).
    if (!e.isError && asksUser(e.text ?? s.lastMessage)) return 'has-question';
    return this.jobLive(s) ? 'waiting-on-job' : 'turn-ended';
  }
}

/**
 * Whether the reducer changed the summary. `apply` works on a shallow copy and only ever replaces
 * top-level values (or deletes keys), so a per-key check is enough; a value that is not the same
 * object is compared by content, so a fresh but equal object is not a change. This replaced a full
 * JSON.stringify of the summary (subagent prompts and reports, plan, todos) twice per event,
 * streamed token deltas included.
 */
function summaryChanged(before: AgentSummary, after: AgentSummary): boolean {
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  const keys = Object.keys(b);
  if (keys.length !== Object.keys(a).length) return true;
  for (const k of keys) {
    if (!(k in a)) return true;
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (k === 'activity' && Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length || x.some((v, i) => v !== y[i])) return true;
      continue;
    }
    if (typeof x !== 'object' || typeof y !== 'object' || x === null || y === null) return true;
    if (JSON.stringify(x) !== JSON.stringify(y)) return true;
  }
  return false;
}

/** One blocked call, for matching a later call that does the same thing. */
function blockKey(tool: string, summary: string): string {
  return `${tool}\u0000${summary}`;
}

function dedupeById(xs: SubagentInfo[]): SubagentInfo[] {
  const m = new Map<string, SubagentInfo>();
  for (const x of xs) m.set(x.id, x);
  return [...m.values()];
}

/** Convenience: reduce a list of events onto a summary. */
export function reduceEvents(initial: AgentSummary, events: AgentEvent[], opts?: ReducerOptions): AgentSummary {
  const r = new AgentReducer(initial, opts);
  for (const e of events) r.apply(e);
  return r.summary;
}
