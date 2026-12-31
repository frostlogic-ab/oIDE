import { randomUUID } from 'node:crypto';
import {
  AgentEvent,
  AgentSpec,
  cleanAgentTitle,
  AGY_DEFAULT_MODEL,
  ASK_USER_QUESTION_TOOL,
  AGENT_PROVIDER_LABELS,
  CODEX_DEFAULT_MODEL,
  DEFAULT_ACCOUNT,
  isRpcProvider,
  mayUseVault,
  mayUseVaultSsh,
  providerOf,
  RUNNING_SLOT_STATUSES,
  startsAfterUnlock,
  takesRunningSlot,
  EXIT_PLAN_TOOL,
  type AgentProvider,
  type AgentEventDraft,
  type AgentSpecInput,
  type AgentInterruption,
  type AgentStatus,
  type AgentSummary,
  type ArchiveReason,
  type BackgroundCommandInfo,
  type BackgroundStopOutcome,
  type Effort,
  type MessageAttachment,
  type ModelSlot,
  type PermissionAnswer,
  type PermissionMode,
  type PermissionRequest,
  type PermissionResolvedReason,
  type PlanImplementMode,
  type UserMessage,
  type VideoExportState,
} from '@oide/protocol';
import { askRuleCovers, buildLaunch, cliPermissionMode, editStaysInside, requestTargetsProtectedPath, REVIEWER_CODEX_READ, subagentTiers, LaunchError, type GateCheck } from './args.js';
import { ClaudeCliDriver, rawJsonOf, type AgentDriver, type AgentHandle } from './driver.js';
import { AcpDriver } from './acp/driver.js';
import { agyAskRuleCovers, agyRuleMatches } from './acp/rules.js';
import { agyContract, agyOideTool, buildAntigravityLaunch } from './acp/launch.js';
import { CodexDriver } from './codex/driver.js';
import { buildCodexLaunch, codexOideTool } from './codex/launch.js';
import { codexRuleMatches } from './codex/rules.js';
import { ContextWindowBook } from './context-window.js';
import { AgentReducer, asksUser, createSummary } from './reducer.js';
import { checkFailureText, ciFailureText, claudeOideTool, isOideMessage, mergeConflictsText, messageText, oideNoticeSummary, oideNoticeText, planFeedbackText } from './messages.js';
import type { AttachmentProvider, EventSink, PermissionBroker, SecretProvider, SettingsProvider, TitleResult, WorktreeProvider, WorktreeResult } from './ports.js';

/**
 * The Supervisor turns Spawn requests into long-lived agent CLI processes (the user's `claude`, or`n * `agy acp` for Antigravity agents: ADR 0030), queues them under
 * Settings › Agents › Max running, reduces their events into summaries and maps tile controls to the CLI.
 */

export interface SupervisorDeps {
  worktrees: WorktreeProvider;
  sink: EventSink;
  settings: SettingsProvider;
  secrets?: SecretProvider;
  broker: PermissionBroker;
  /** Copies file attachments into the agent's folder (main). */
  attachments?: AttachmentProvider;
  /** The Claude Code driver (default: the user's `claude` in stream-json mode). */
  driver?: AgentDriver;
  /** Drivers of the other agent CLIs (ADR 0030). Default: `AcpDriver` for Antigravity. */
  drivers?: Partial<Record<Exclude<AgentProvider, 'claude'>, AgentDriver>>;
  log?: (message: string, detail?: unknown) => void;
  /** Override for tests. */
  newId?: () => string;
  baseEnv?: Record<string, string | undefined>;
}

export interface SupervisorEvents {
  event: (e: AgentEvent) => void;
  summary: (s: AgentSummary) => void;
  removed: (agentId: string) => void;
  /** The agent left the supervisor for the Archived view; `s.archived` is set. */
  archived: (s: AgentSummary) => void;
}

export interface ArchiveOptions {
  reason: ArchiveReason;
  mergeCommit?: string;
  /** Delete the worktree too (Settings › Agents › Clean up, or Remove worktree). */
  deleteWorktree?: boolean;
}

/** Shown on a tile instead of Resume when the worktree the session ran in is gone. */
export const WORKTREE_GONE = 'Its worktree was deleted, so this session cannot be resumed. Open it to read the transcript.';

/** On a turn: these hold a running slot. */
const ACTIVE = RUNNING_SLOT_STATUSES;
/** How long a Stop on a background command waits for the CLI to report it ended (ADR 0054). */
const BACKGROUND_STOP_WAIT_MS = 5000;

/** What `stopBackgroundCommand` came to: see `BackgroundStopResult` in @oide/protocol. */
export interface BackgroundStopReport {
  outcome: BackgroundStopOutcome;
  provider: AgentProvider;
  ranForMs: number;
  message?: string;
}

/** Why `renewSession` did not start a new session. All but `start-failed` left the agent as it was: try again later. */
export type RenewRefusal =
  | 'not-orchestrator'
  | 'permission'
  | 'background'
  | 'running'
  | 'launching'
  | 'stopped'
  | 'paused'
  /** In error, paused by a plan limit, or it has no session yet. */
  | 'not-idle'
  /** The new session could not start: the old one was resumed. */
  | 'start-failed'
  /** Stopped, archived, removed or quit while it was renewed: the old session is kept. */
  | 'ended';

export type RenewResult = { renewed: true; sessionId: string } | { renewed: false; reason: RenewRefusal; message: string };

/** The idle statuses a session may be renewed in (`waiting-on-job` has a live command). */
const RENEWABLE: ReadonlySet<AgentStatus> = new Set(['has-question', 'turn-ended', 'ready-for-review', 'done']);

/** What an agent starts with and the locked Vault has: its model's key, a token or a variable of its MCP servers, or both. */
type LockedAway = Pick<NonNullable<AgentSummary['vaultWait']>, 'modelKey' | 'mcpTokens'>;

/** The agents that get extension and custom MCP servers: a reviewer, a board's planning and triage agents and the orchestrator get none. */
export const getsServers = (spec: Pick<AgentSpec, 'kind' | 'reviewOf' | 'boardPlan' | 'boardTriage'>): boolean =>
  spec.kind !== 'orchestrator' && spec.reviewOf === undefined && !spec.boardPlan && !spec.boardTriage;

/** A renewal under way (`renewSession`). */
interface Renewal {
  /** Claude Code: the id its new session is started with. Codex and Antigravity name theirs themselves (init). */
  sessionId: string;
  /** The new session's process, once started. */
  handle?: AgentHandle;
  /** Why it could not start: from the launch, or from its CLI. */
  error?: string;
  /** Resolves `up`: its CLI reported the session (init), or its process ended. */
  settle: (up: boolean) => void;
  up: Promise<boolean>;
}

/** Peer notes held for one idle agent (sendOrHold); the oldest goes first when more arrive. */
const RIDERS_MAX = 10;
/** The status an agent goes back to when it resumes with nothing to send. */
const idleStatusOf = (rec: AgentRecord): AgentStatus => rec.idleStatus ?? rec.reducer.settledStatus;
/**
 * The status of a summary whose process is gone. `waiting-on-job`: its command ended with the process. A `has-question`
 * from before `turn-ended` existed (ADR 0064): only a last message that asks something is one.
 */
function settleSaved(s: AgentSummary): void {
  delete s.jobWaitSince;
  delete s.runningSince;
  if (s.status === 'waiting-on-job' || (s.status === 'has-question' && !asksUser(s.lastMessage))) s.status = 'turn-ended';
}
/**
 * Remove / Archive: how long they wait for a launch in progress to unwind (its setup ended, a process that was
 * starting disposed) before they delete the worktree anyway (it then goes to the background cleanup queue).
 */
const LAUNCH_UNWIND_MS = 15_000;
/** The note that the project's checks list changed (`ChecksNoticeMessage`). */
const isChecksNotice = (m: UserMessage): boolean => m.kind === 'oide-notice' && m.notice === 'checks';

/**
 * The CLI account an agent runs on (runningCount(account) counts one). Max running is one limit for the whole
 * computer, not per account: two Claude Code accounts with Max running 3 run at most 3 agents together.
 * Antigravity has one sign-in (agy keeps it in the OS keyring, ADR 0030): its agents share `antigravity`. Codex has
 * one sign-in too (in its own home, ADR 0040): its agents share `codex`.
 */
function accountOf(rec: { spec: Pick<AgentSpec, 'accountId' | 'provider'> }): string {
  const provider = providerOf(rec.spec);
  return provider === 'claude' ? (rec.spec.accountId ?? DEFAULT_ACCOUNT) : provider;
}

/** Settings › <CLI> › Allow Bypass permissions, for the CLI this agent runs on. */
function bypassSetting(settings: { claude: { allowBypass: boolean }; antigravity: { allowBypass: boolean }; codex: { allowBypass: boolean } }, spec: Pick<AgentSpec, 'provider'>): boolean {
  return settings[providerOf(spec)].allowBypass;
}

/** The model that leaves the choice to the CLI (`default`): never sent, so a running session cannot go back to it. */
function cliDefaultModel(provider: AgentProvider): string | undefined {
  return provider === 'antigravity' ? AGY_DEFAULT_MODEL : provider === 'codex' ? CODEX_DEFAULT_MODEL : undefined;
}

/** The CLI binary as the user knows it, for messages: "The Codex CLI (codex)". */
const CLI_NAMES: Record<Exclude<AgentProvider, 'claude'>, string> = { antigravity: 'The Antigravity CLI (agy)', codex: 'The Codex CLI (codex)' };

interface QueueEntry {
  id: string;
  resume: boolean;
}

interface AgentRecord {
  id: string;
  spec: AgentSpec;
  reducer: AgentReducer;
  seq: number;
  handle?: AgentHandle;
  launching: boolean;
  /** Bumped by every launch and every Stop: a launch whose token changed was cancelled. */
  launchToken: number;
  /** Its new worktree's `.oide/setup` has not succeeded yet (it failed or was cancelled): the next launch runs it. */
  setupPending?: boolean;
  /** The launch in progress: Remove / Archive abort its setup and wait until it has settled. */
  launchRun?: { abort: AbortController; settled: Promise<void> };
  /** Being removed or archived: no launch may start or go on (it would work in a folder about to be deleted). */
  leaving?: boolean;
  /** True once a CLI session exists for this agent (later launches use --resume). */
  started: boolean;
  sessionId: string;
  worktree?: WorktreeResult;
  mcpConfigPath?: string;
  /** Messages held while queued, paused or while the process is (re)starting. Saved on every change: `hold`, `takeHeld`. */
  held: UserMessage[];
  /**
   * Peer notes (`message_agent`) for an idle agent: they never wake it or take a Max running slot, and go
   * out right after its next delivered message. In memory only (lost on quit).
   */
  riders: UserMessage[];
  pendingPermissions: Map<string, PermissionRequest>;
  /** Rules this agent's launch marked "always ask" (never answered by an "Always"). */
  askRules: string[];
  /**
   * This process run showed the goal already (an ACP relaunch before agy reported a session sends it again
   * without showing it twice). In memory only: a restored agent that never launched still shows its goal.
   */
  goalShown?: boolean;
  /** ACP agents: the project's (trusted only) and Settings' allow and deny rules, applied by oIDE. */
  ruleAllow?: Set<string>;
  ruleDeny?: Set<string>;
  /**
   * Status to show after a resume spawn that has nothing to send; undefined: what its last turn left, worked out
   * when it is needed (`AgentReducer.settledStatus`, a cut-short turn may still write).
   */
  idleStatus: AgentStatus | undefined;
  /**
   * Spawn's attachments for the first message, dropped once sent (`dropFirstAttachments`). Never in the stored spec:
   * saved on their own (`EventSink.saveFirstAttachments`), also over Stop and Archive, since Resume then sends the goal.
   */
  firstAttachments?: MessageAttachment[];
  /** Mode changes run one at a time, so a slow fallback cannot overtake a later pick. */
  modeChain?: Promise<void>;
  /**
   * A plan the user approved (ExitPlanMode allowed) and the mode to implement it in. Applied when that
   * tool call's result arrives: by then the CLI has left plan mode on its own, so the pick is not undone.
   */
  planApproval?: { toolUseId?: string; mode: PlanImplementMode };
  /** A model or effort was picked while the process ran: restart it with `--resume` once it is idle. */
  relaunch?: boolean;
  /** The mode that restart runs in (`restartWhenIdle`): it is started again at once, not with its next message. */
  restartMode?: PermissionMode;
  /** Its process is being ended to start it again on its session (`restartProcess`): messages wait for the new one. */
  restarting?: boolean;
  /** Its CLI session is being replaced by a new one (`renewSession`); `launching` and `restarting` hold as well. */
  renewal?: Renewal;
  /** The loop reading the live process's events: ends once its exit was taken in. */
  consuming?: Promise<void>;
  /** An idle live process got a message and is checking for a free running slot (see wake()). */
  waking?: boolean;
  /** Background commands a Stop waits on (ADR 0054): resolved once the command is no longer running. */
  commandWaits?: Map<string, Array<(c: BackgroundCommandInfo) => void>>;
  /** What its `vault_ask` calls wait for, as main said it (`setVaultWait`). */
  askWait?: AgentSummary['vaultWait'];
  /** Since when it waits in the queue for the locked Vault, and what in it. The summary's `vaultWait` is made of both. */
  keyWait?: { since: number } & LockedAway;
  /** It waited for its model's key, so its next launch does not start without one. */
  needsKey?: boolean;
  /**
   * Codex / agy: lines for the agent's next text message saying the person stopped a background command (ADR
   * 0054); those CLIs do not tell the agent themselves. In memory only.
   */
  stopNotes?: string[];
}

export interface RestoreEntry {
  spec: AgentSpec;
  summary: AgentSummary;
  /** Highest stored seq, so new events continue the sequence. */
  lastSeq?: number;
  /** Set when the agent was working at quit or crash: why its process is gone (default `restart` for a live status). */
  interruption?: AgentInterruption['reason'];
  /** Messages that still waited for it (`EventSink.saveHeld`): they go out once it starts, after its goal. */
  held?: UserMessage[];
  /** What was attached to its goal, not sent yet (`EventSink.saveFirstAttachments`): its first launch sends them with the goal. */
  firstAttachments?: MessageAttachment[];
}

/**
 * Whether the CLI has run with a saved agent's session. A Claude Code agent has its `sessionId` from the spawn, so only
 * the mark says so; a row from before the mark counts as started unless it was queued.
 */
function hasStarted(s: AgentSummary): boolean {
  return Boolean(s.sessionId) && (s.started ?? s.status !== 'queued');
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'agent'
  );
}

/**
 * The spec to relaunch a saved agent with. The summary is the truth for what changed while it ran:
 * its mode (the CLI changes it on its own) and its title (the agent named itself: set_title).
 */
function specFromSaved(spec: AgentSpec, s: AgentSummary): AgentSpec {
  const parsed = AgentSpec.parse({ ...spec, mode: s.mode });
  if (s.title && s.title !== parsed.title && AgentSpec.shape.title.safeParse(s.title).success) {
    const { autoTitle: _, ...rest } = parsed;
    return { ...rest, title: s.title };
  }
  return parsed;
}

/** Why a reviewer's tool call was refused (it never reaches a person), as a Claude Code reviewer reads it. */
export const REVIEWER_DENY = 'You are a read-only reviewer: oIDE refuses this tool without asking anyone. Review with Read, Grep, Glob and mcp__oide__review_diff, then call mcp__oide__submit_verdict.';

/** REVIEWER_DENY with the read tools and oIDE's tools as the reviewer's CLI names them (as `forReviewerCli` does for its goal). */
export function reviewerDenyMessage(provider: AgentProvider): string {
  if (provider === 'antigravity') return agyContract(REVIEWER_DENY).replace('with Read, Grep, Glob and', 'with your own read-only file tools and');
  if (provider === 'codex') return REVIEWER_DENY.replace('with Read, Grep, Glob and', `with ${REVIEWER_CODEX_READ} and`);
  return REVIEWER_DENY;
}

/** Writes that only touch an artifact agent's own artifact, from the artifact tools (and the board tool, ADR 0022). */
const ARTIFACT_WRITE_TOOLS: ReadonlySet<string> = new Set(['mcp__oide__artifacts_write', 'mcp__oide__board_update', 'mcp_oide_artifacts_write', 'mcp_oide_board_update']);
/** Modes in which an artifact agent's writes to its own artifact go without a prompt (they are its edits). */
const ARTIFACT_EDIT_MODES: ReadonlySet<PermissionMode> = new Set(['acceptEdits', 'auto', 'bypassPermissions']);

/**
 * True for an artifact agent writing its own artifact in a mode that edits without asking (Edit
 * automatically, Auto, Bypass). Manual and Plan still ask. Other artifacts are refused by main anyway.
 */
export function ownArtifactWrite(rec: { spec: Pick<AgentSpec, 'artifactId' | 'purpose'>; reducer: { summary: Pick<AgentSummary, 'mode'> } }, req: Pick<PermissionRequest, 'toolName' | 'input' | 'subagentId'>): boolean {
  const id = rec.spec.artifactId;
  // A video export agent (ADR 0052) only reads its design: oIDE refuses its writes, so none goes without asking.
  if (!id || rec.spec.purpose === 'video-export' || !ARTIFACT_WRITE_TOOLS.has(req.toolName) || !ARTIFACT_EDIT_MODES.has(rec.reducer.summary.mode)) return false;
  const input = req.input && typeof req.input === 'object' ? (req.input as Record<string, unknown>) : {};
  return input.id === id;
}

/**
 * The web read tools a research agent uses (ADR 0056), oIDE's research browser (`web_capture`, ADR 0062: a public
 * https page rendered in oIDE's research window) and its reader (`web_read`, ADR 0072), as each CLI names them.
 */
const RESEARCH_WEB_TOOLS: ReadonlySet<string> = new Set(['WebSearch', 'WebFetch', 'mcp__oide__web_capture', 'mcp_oide_web_capture', 'mcp__oide__web_read', 'mcp_oide_web_read']);
/** Modes in which a research agent's web reads go without a prompt. Never Bypass: it never runs in it. */
const RESEARCH_WEB_MODES: ReadonlySet<PermissionMode> = new Set(['acceptEdits', 'auto']);

/**
 * True for a research agent's WebSearch, WebFetch, web_capture or web_read ask (its own or a subagent's) while its mode is Edit
 * automatically or Auto (research.md › Launch): reading the web is its job. Manual and Plan still ask.
 * Nothing goes into --allowedTools, so a switch to Manual asks again from the next call.
 */
export function researchWebRead(rec: { spec: Pick<AgentSpec, 'artifactId' | 'purpose'>; reducer: { summary: Pick<AgentSummary, 'mode'> } }, req: Pick<PermissionRequest, 'toolName'>): boolean {
  return rec.spec.purpose === 'research' && !!rec.spec.artifactId && RESEARCH_WEB_TOOLS.has(req.toolName) && RESEARCH_WEB_MODES.has(rec.reducer.summary.mode);
}

export class Supervisor {
  private readonly agents = new Map<string, AgentRecord>();
  private readonly queue: QueueEntry[] = [];
  private readonly listeners: { [K in keyof SupervisorEvents]: Set<SupervisorEvents[K]> } = { event: new Set(), summary: new Set(), removed: new Set(), archived: new Set() };
  private readonly driver: AgentDriver;
  private readonly drivers: Partial<Record<AgentProvider, AgentDriver>>;
  /** Context windows the CLI reported, shared so one agent's result fixes the next agent's first turn. */
  private readonly contextWindows = new ContextWindowBook();
  /**
   * Rules the user approved with "Always in <project>", per project. The CLI reads `--allowedTools`
   * only at launch, so a rule saved to .oide/permissions.json reaches running agents through this:
   * their next matching request is allowed without a prompt.
   */
  private readonly alwaysAllowed = new Map<string, Set<string>>();
  private pumping = false;
  private pumpAgain = false;
  private closed = false;

  constructor(private readonly deps: SupervisorDeps) {
    this.driver = deps.driver ?? new ClaudeCliDriver(deps.log ? { log: deps.log } : {});
    const log = deps.log ? { log: deps.log } : {};
    this.drivers = { claude: this.driver, antigravity: deps.drivers?.antigravity ?? new AcpDriver(log), codex: deps.drivers?.codex ?? new CodexDriver(log) };
  }

  private driverFor(spec: Pick<AgentSpec, 'provider'>): AgentDriver {
    return this.drivers[providerOf(spec)] ?? this.driver;
  }

  /** The CLI an agent runs on (ADR 0030, ADR 0040). Antigravity's and Codex's must have been found, or the launch fails. */
  private async cliFor(spec: Pick<AgentSpec, 'provider'>) {
    const provider = providerOf(spec);
    if (provider === 'claude') return this.deps.settings.cli();
    const cli = await this.deps.settings.providerCli?.(provider);
    if (!cli?.found) throw new LaunchError(`${CLI_NAMES[provider]} was not found. Install it, or set its path in Settings › ${AGENT_PROVIDER_LABELS[provider]}.`);
    return cli;
  }

  // ------------------------------------------------------------------ emitter

  on<K extends keyof SupervisorEvents>(name: K, fn: SupervisorEvents[K]): () => void {
    this.listeners[name].add(fn);
    return () => this.off(name, fn);
  }
  off<K extends keyof SupervisorEvents>(name: K, fn: SupervisorEvents[K]): void {
    this.listeners[name].delete(fn);
  }
  private fire<K extends keyof SupervisorEvents>(name: K, ...args: Parameters<SupervisorEvents[K]>): void {
    for (const fn of this.listeners[name]) {
      try {
        (fn as (...a: unknown[]) => void)(...args);
      } catch (err) {
        this.deps.log?.(`supervisor ${name} listener threw`, err);
      }
    }
  }

  // ------------------------------------------------------------------ queries

  list(): AgentSummary[] {
    return [...this.agents.values()].map((r) => r.reducer.summary);
  }
  get(agentId: string): AgentSummary | undefined {
    return this.agents.get(agentId)?.reducer.summary;
  }
  /** The process of the agent's CLI while it runs. */
  pid(agentId: string): number | undefined {
    const handle = this.agents.get(agentId)?.handle;
    return handle?.alive ? handle.pid : undefined;
  }

  spec(agentId: string): AgentSpec | undefined {
    return this.agents.get(agentId)?.spec;
  }
  subagentTranscript(agentId: string, subagentId: string): AgentEvent[] {
    return this.agents.get(agentId)?.reducer.tracker.transcript(subagentId) ?? [];
  }
  /** Fraction of this agent's tokens used by its subagents. */
  subagentTokenShare(agentId: string): number {
    const r = this.agents.get(agentId);
    return r ? r.reducer.tracker.tokenShare(r.reducer.leadTokens) : 0;
  }
  pendingPermissions(agentId: string): PermissionRequest[] {
    return [...(this.agents.get(agentId)?.pendingPermissions.values() ?? [])];
  }
  /**
   * Agents holding a running slot: on one CLI account when `account` is given (see accountOf), else on all of them.
   * Artifact agents never count (takesRunningSlot, ADR 0017 §1).
   */
  runningCount(account?: string): number {
    let n = 0;
    for (const r of this.agents.values()) {
      if (!takesRunningSlot(r.spec)) continue;
      if (account !== undefined && accountOf(r) !== account) continue;
      if (r.launching || (r.handle?.alive && ACTIVE.has(r.reducer.summary.status))) n++;
    }
    return n;
  }

  // ------------------------------------------------------------------ spawn and queue

  /** Spawn N attempts (spec.attempts) sharing one attemptGroup. Each starts queued; an artifact agent starts at once. */
  async spawn(input: AgentSpecInput): Promise<AgentSummary[]> {
    const { attachments: firstAttachments, ...spec } = AgentSpec.parse(input);
    const n = spec.attempts;
    const attemptGroup = spec.attemptGroup ?? (n > 1 ? this.newId() : undefined);
    const out: AgentSummary[] = [];
    const settings = await this.deps.settings.get();
    const provider = providerOf(spec);
    if (isRpcProvider(provider)) {
      const name = AGENT_PROVIDER_LABELS[provider];
      if (spec.customModel) throw new LaunchError(`${name} agents cannot use a custom model.`);
      if (spec.accountId) throw new LaunchError(`${name} agents run on the ${name} sign-in, not on a Claude Code account.`);
      if (spec.strategy.kind !== 'single') throw new LaunchError(`${name} agents use one model (no subagent or routed strategies).`);
      if (spec.workIn === 'project-folder') throw new LaunchError(`${name} agents work in a worktree, never in the project folder.`);
      // Its read-only tool set (--tools) and project folder (--add-dir) are Claude Code flags.
      if (spec.boardPlan) throw new LaunchError(`${name} agents cannot plan a board yet. Plan with Claude Code.`);
      if (spec.boardTriage) throw new LaunchError(`${name} agents cannot triage a board. Triage runs on Claude Code.`);
    }
    if (spec.boardPlan && (!spec.artifactId || spec.workIn !== 'artifact-folder')) throw new LaunchError("A planning agent is a board's artifact agent.");
    // A board's triage agent (ADR 0057): the board's artifact agent, never Bypass, never also a planner.
    if (spec.boardTriage && (!spec.artifactId || spec.workIn !== 'artifact-folder' || spec.boardPlan)) throw new LaunchError("A triage agent is a board's artifact agent.");
    if (spec.boardTriage && spec.mode === 'bypassPermissions') throw new LaunchError('A triage agent never runs in Bypass.');
    // A video export session (ADR 0052) works in a scratch folder on one design, as one Claude Code agent.
    if (spec.purpose === 'video-export' && (!spec.artifactId || spec.workIn !== 'artifact-folder' || spec.boardPlan || spec.reviewOf !== undefined || n > 1 || provider !== 'claude')) {
      throw new LaunchError("A video export agent is one Claude Code agent in its design's scratch folder.");
    }
    // A research agent (ADR 0056) is the artifact agent of one research record: one Claude Code agent, never Bypass.
    if (spec.purpose === 'research') {
      if (!spec.artifactId || spec.workIn !== 'artifact-folder' || spec.boardPlan || spec.boardTriage || spec.reviewOf !== undefined || n > 1 || provider !== 'claude') {
        throw new LaunchError("A research agent is one Claude Code agent in its research record's scratch folder.");
      }
      if (spec.mode === 'bypassPermissions') throw new LaunchError('A research agent never runs in Bypass.');
    }
    // The orchestrator (ADR 0059): one agent in its own scratch folder, on no artifact, never in Bypass.
    if (spec.kind === 'orchestrator' && (spec.workIn !== 'artifact-folder' || spec.artifactId !== undefined || spec.purpose !== undefined || spec.boardPlan || spec.boardTriage || spec.reviewOf !== undefined || spec.startedBy !== undefined || n > 1 || spec.mode === 'bypassPermissions')) {
      throw new LaunchError('The orchestrator is one agent in its own scratch folder, never in Bypass.');
    }
    if (spec.mode === 'bypassPermissions') {
      if (!bypassSetting(settings, spec)) throw new LaunchError('Bypass mode is off in Settings');
    }
    // Refuse up front (no worktree or setup run) when the chosen custom model is gone.
    if (spec.customModel && this.deps.settings.customModel && !(await this.deps.settings.customModel(spec.customModel.id))) {
      throw new LaunchError('That custom model was removed in Settings > Models. Pick another model.');
    }
    if (spec.accountId && !(await this.deps.settings.accountConfigDir?.(spec.accountId))) {
      throw new LaunchError('That Claude Code account was removed in Settings > Claude Code. Pick another account.');
    }
    for (let i = 0; i < n; i++) {
      const id = this.newId();
      const s: AgentSpec = { ...spec, ...(attemptGroup ? { attemptGroup } : {}), attempts: 1, title: n > 1 ? `${spec.title} #${i + 1}` : spec.title };
      const model = spec.customModel ? ((await this.deps.settings.customModel?.(spec.customModel.id))?.model ?? spec.strategy.lead.model) : spec.strategy.lead.model;
      const summary = createSummary({
        id,
        projectId: s.projectId,
        title: s.title,
        mode: s.mode,
        model,
        ...(s.provider ? { provider: s.provider } : {}),
        // An artifact agent takes no running slot: it never waits in the queue for one (ADR 0017 §1).
        status: takesRunningSlot(s) || this.lockedAway(s) ? 'queued' : 'starting',
        // An ACP agent's session id is agy's own, known only once its session started (init). Until then the
        // summary has none, so a restart before that starts it afresh, with its goal, instead of resuming.
        ...(providerOf(s) === 'claude' ? { sessionId: randomUUID() } : {}),
        started: false,
        workIn: s.workIn,
        ...(attemptGroup ? { attemptGroup } : {}),
        ...(s.artifactId ? { artifactId: s.artifactId } : {}),
        ...(s.purpose ? { purpose: s.purpose } : {}),
        ...(s.boardPlan ? { boardPlan: true as const } : {}),
        ...(s.boardTriage ? { boardTriage: true as const } : {}),
        ...(s.startedBy ? { startedBy: s.startedBy } : {}),
        ...(s.autopilot ? { autopilot: s.autopilot } : {}),
        ...(s.schedule ? { schedule: s.schedule } : {}),
        ...(s.reviewOf ? { reviewOf: s.reviewOf } : {}),
        ...(s.kind ? { kind: s.kind } : {}),
        ...(s.strategy.lead.effort ? { effort: s.strategy.lead.effort } : {}),
      });
      const rec = this.newRecord(s, summary, 0, false);
      if (firstAttachments?.length) rec.firstAttachments = firstAttachments;
      this.agents.set(id, rec);
      this.emitDraft(rec, { type: 'status', status: rec.reducer.summary.status });
      // The summary is born with that status, so the status event above changes nothing and would not publish:
      // publish it here so every spawn (IPC, extensions) shows up on the Wall while it waits.
      this.publishSummary(rec);
      if (rec.firstAttachments) this.saveFirstAttachments(rec);
      if (!this.startUnqueued(rec, false)) this.queue.push({ id, resume: false });
      out.push(rec.reducer.summary);
    }
    void this.pump();
    return out;
  }

  /** From now on it is resumed, also when it waits in the queue over a restart. */
  private markStarted(rec: AgentRecord): void {
    rec.started = true;
    rec.reducer.summary.started = true;
  }

  private newId(): string {
    return this.deps.newId ? this.deps.newId() : `agt-${randomUUID()}`;
  }

  private newRecord(spec: AgentSpec, summary: AgentSummary, seq: number, started: boolean): AgentRecord {
    if (started) summary.started = true;
    return {
      id: summary.id,
      spec,
      reducer: new AgentReducer(summary, { tiers: subagentTiers(spec.strategy), windows: this.contextWindows }),
      seq,
      launching: false,
      launchToken: 0,
      started,
      sessionId: summary.sessionId ?? randomUUID(),
      ...(summary.worktreePath ? { worktree: { path: summary.worktreePath, ...(summary.branch ? { branch: summary.branch } : {}), ...(summary.baseRef ? { baseRef: summary.baseRef } : {}) } } : {}),
      // Unarchive made its worktree again (unarchive, or restored after a restart before it ran): setup comes first.
      // One that never started may have failed or been stopped in its setup: its first launch runs it (again).
      ...((summary.worktreeRecreated || summary.started === false) && summary.worktreePath ? { setupPending: true } : {}),
      held: [],
      riders: [],
      pendingPermissions: new Map(),
      askRules: [],
      idleStatus: undefined,
    };
  }

  /**
   * Start queued agents, first come first served, while this computer has a free slot. Max running is one limit
   * for the whole computer, counted across every account and CLI (Claude Code accounts, Codex, Antigravity).
   * An artifact agent (restored queued, or resumed while its cancelled launch unwound) needs no slot.
   */
  private async pump(): Promise<void> {
    if (this.closed) return;
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.pumpAgain = false;
        const max = (await this.deps.settings.get()).agents.maxRunning;
        for (let i = 0; i < this.queue.length; ) {
          const entry = this.queue[i]!;
          const rec = this.agents.get(entry.id);
          if (!rec) {
            this.queue.splice(i, 1);
            continue;
          }
          // Resumed while its cancelled launch is still unwinding (Stop, then Resume during setup): it
          // stays queued until that launch ends (whose `finally` pumps again), never two launches at
          // once. Checked before the status, so whatever the unwinding launch did, the entry is kept.
          if (rec.launching) {
            i++;
            continue;
          }
          if (rec.reducer.summary.status !== 'queued') {
            this.queue.splice(i, 1);
            continue;
          }
          // Without the key or token it cannot start: it holds no slot, and those behind it go first. One whose process is alive has it.
          const locked = rec.handle?.alive ? undefined : this.lockedAway(rec.spec);
          this.setKeyWait(rec, locked);
          if (locked) {
            i++;
            continue;
          }
          if (takesRunningSlot(rec.spec) && this.runningCount() >= max) {
            i++;
            continue;
          }
          this.queue.splice(i, 1);
          if (rec.handle?.alive) {
            // An idle process that waited for a slot (wake()): hand it its messages, no relaunch.
            if (rec.held.length || rec.handle.hasHeld?.()) this.flushHeld(rec);
            else this.emitDraft(rec, { type: 'status', status: idleStatusOf(rec), detail: 'resume' });
            continue;
          }
          rec.launching = true;
          void this.launch(rec, entry.resume);
        }
      } while (this.pumpAgain);
    } catch (err) {
      // Every caller fires and forgets: log instead of an unhandled rejection. The next event pumps again.
      this.deps.log?.('agent queue pump failed', err);
    } finally {
      this.pumping = false;
    }
  }

  /**
   * A launch is abandoned when, during one of its awaits, the agent was stopped, archived or removed
   * (a new record or none under its id) or the app quit. It must not go on to spawn a process.
   */
  private launchAbandoned(rec: AgentRecord, token: number): boolean {
    return this.closed || rec.leaving === true || this.agents.get(rec.id) !== rec || rec.launchToken !== token || rec.reducer.summary.status === 'stopped';
  }

  /** An abandoned launch re-registered an agent that archive / remove already unregistered: undo that. */
  private async dropAbandonedRegistration(rec: AgentRecord): Promise<void> {
    if (this.agents.get(rec.id) === rec) return;
    await this.deps.broker.unregisterAgent(rec.id).catch((err) => this.deps.log?.('unregister failed', err));
  }

  /**
   * The agent's worktree is made: its summary says where it works. False when the agent was archived or removed
   * meanwhile (or the app quit): the worktree is deleted again, since nobody will ever remove it otherwise.
   */
  private async moveInto(rec: AgentRecord, wt: WorktreeResult): Promise<boolean> {
    if (this.agents.get(rec.id) !== rec || this.closed) {
      await this.deps.worktrees
        .remove?.({ agentId: rec.id, path: wt.path, projectId: rec.spec.projectId, ...(wt.branch ? { branch: wt.branch } : {}) })
        .catch((err) => this.deps.log?.('removing the worktree of an abandoned launch failed', err));
      return false;
    }
    const s = rec.reducer.summary;
    s.worktreePath = wt.path;
    if (wt.branch) s.branch = wt.branch;
    if (wt.baseRef) s.baseRef = wt.baseRef;
    this.publishSummary(rec);
    return true;
  }

  private async launch(rec: AgentRecord, resume: boolean): Promise<void> {
    rec.launching = true;
    const token = ++rec.launchToken;
    const abort = new AbortController();
    let settle!: () => void;
    const run = { abort, settled: new Promise<void>((r) => (settle = r)) };
    rec.launchRun = run;
    try {
      // Removed or archived while it waited for this turn: nothing starts.
      if (rec.leaving) return;
      if (!rec.renewal && this.queueForKey(rec, resume)) return;
      // A restart that waited (`restartWhenIdle`) is this launch: it reads Settings now.
      if (rec.restartMode !== undefined) {
        this.takeMode(rec, rec.restartMode);
        rec.restartMode = undefined;
      }
      // Its model and effort are read below: one picked before now needs no other launch.
      rec.relaunch = false;
      // A process that is no longer alive but still exiting (an ACP session that could not start): let its
      // exit land first, so it cannot overwrite this launch's status or deny this launch's prompts.
      const old = rec.handle;
      if (old && !old.alive) {
        await Promise.race([old.exited, new Promise((r) => setTimeout(r, 5000).unref())]);
        // Stopped, archived or removed while it waited: leave the status to that.
        if (this.launchAbandoned(rec, token)) return;
      }
      // A renewal shows nothing: the agent stays as idle as it was.
      if (!rec.renewal) this.emitDraft(rec, { type: 'status', status: 'starting', ...(resume ? { detail: 'resume' } : {}) });
      const settings = await this.deps.settings.get();
      const cli = await this.cliFor(rec.spec);
      if (!rec.worktree) {
        const slug = slugify(rec.spec.title);
        rec.worktree = await this.deps.worktrees.create({ agentId: rec.id, slug, spec: rec.spec });
        if (!(await this.moveInto(rec, rec.worktree))) return;
        rec.setupPending = true;
      }
      if (rec.setupPending) {
        if (this.deps.worktrees.runSetup) {
          // The provider calls onStart only when there is a setup command to run (and the project is trusted):
          // `.oide/setup`, or the lockfile install when none is declared.
          const runSetup = (path: string) => this.deps.worktrees.runSetup!({
            agentId: rec.id,
            path,
            spec: rec.spec,
            // A cancelled launch (Stop, then maybe Resume) no longer speaks for the agent's status.
            onStart: (label) => {
              if (rec.launchToken === token) this.emitDraft(rec, { type: 'status', status: 'starting', detail: `Setup: ${label ?? 'running .oide/setup'}` });
            },
            onOutput: (line) => this.emitDraft(rec, { type: 'stderr', text: `[setup] ${line}` }),
            signal: abort.signal,
          });
          let setup = await runSetup(rec.worktree.path);
          // It failed on what an earlier agent left in a reused worktree, perhaps: once more in a fresh one.
          if (!setup.ok && setup.retryIn) {
            rec.worktree = setup.retryIn;
            if (!(await this.moveInto(rec, rec.worktree))) return;
            // Stopped meanwhile: the next launch runs the setup there (`setupPending` stays).
            if (this.launchAbandoned(rec, token)) return;
            setup = await runSetup(rec.worktree.path);
          }
          if (!setup.ok) {
            const message = `Setup failed${setup.output ? `: ${setup.output.slice(-500)}` : ''}`;
            if (this.launchAbandoned(rec, token)) {
              // Cancelled meanwhile: recorded in the transcript without touching the status (a `spawn`
              // error would mark a resumed agent errored). The next launch runs setup again.
              this.emitDraft(rec, { type: 'stderr', text: `[oide] ${abort.signal.aborted ? 'Setup stopped: the agent was removed or archived.' : message}` });
              return;
            }
            this.emitDraft(rec, { type: 'error', message, code: 'spawn' });
            this.emitDraft(rec, { type: 'status', status: 'error' });
            return;
          }
        }
        // Done once it succeeded, even if this launch was cancelled meanwhile.
        rec.setupPending = false;
        // A worktree Unarchive made again from its branch is ready now: the note on it goes.
        if (rec.reducer.summary.worktreeRecreated) {
          delete rec.reducer.summary.worktreeRecreated;
          this.publishSummary(rec);
        }
      }
      if (this.launchAbandoned(rec, token)) return;
      // The Vault was locked while the setup ran: its servers cannot be set up now.
      if (!rec.renewal && this.queueForKey(rec, resume)) return;
      // Every launch: the broker writes fresh one-time launch nonces and returns the env the
      // agent needs for its mcp.json placeholders (no secret is written to the file).
      // A reviewer (ADR 0034) gets oIDE's MCP server only: no extension or custom server, no extension tools.
      const reviewer = rec.spec.reviewOf !== undefined;
      // A board's planning or triage agent works on the board only: no extension or custom server either.
      const planner = rec.spec.boardPlan === true || rec.spec.boardTriage === true;
      // The orchestrator (ADR 0059) belongs to no project: oIDE's MCP server only, no project rules or trust, no gate.
      const orchestrator = rec.spec.kind === 'orchestrator';
      const extra = reviewer || planner || orchestrator ? {} : ((await this.deps.settings.extraMcpServers?.(rec.spec, rec.id)) ?? {});
      const secretEnv = reviewer || planner || orchestrator ? {} : ((await this.deps.settings.extraEnv?.(rec.spec, rec.id)) ?? {});
      const reg = await this.deps.broker.registerAgent(
        rec.id,
        {
          onPermissionRequest: (req) => this.onPermissionRequest(rec, req),
          onPermissionResolved: (requestId, behavior, reason) => this.onPermissionResolved(rec, requestId, behavior, reason),
          onReview: (review) => this.emitDraft(rec, { type: 'review-submitted', review: { agentId: rec.id, summary: review.summary, checks: review.checks, ...(review.pr ? { pr: review.pr } : {}), ...(review.evidence?.length ? { evidence: review.evidence } : {}), submittedAt: Date.now() } }),
          onTitle: (title) => this.setOwnTitle(rec, title),
        },
        extra,
        { projectId: rec.spec.projectId, secretEnv },
      );
      rec.mcpConfigPath = reg.mcpConfigPath;
      const agentEnv = reg.env ?? secretEnv;
      const project = orchestrator ? undefined : await this.deps.settings.project?.(rec.spec.projectId);
      const customModel = rec.spec.customModel ? await this.deps.settings.customModel?.(rec.spec.customModel.id) : undefined;
      // A removed custom model must not fall through to the user's Claude plan with its model name.
      if (rec.spec.customModel && this.deps.settings.customModel && !customModel) {
        throw new LaunchError('Its custom model was removed in Settings > Models. Spawn a new agent with another model.');
      }
      const claudeConfigDir = rec.spec.accountId ? await this.deps.settings.accountConfigDir?.(rec.spec.accountId) : undefined;
      // A removed account must not fall through to the default sign-in (another plan, other sessions).
      if (rec.spec.accountId && !claudeConfigDir) {
        throw new LaunchError('Its Claude Code account was removed in Settings > Claude Code. Spawn a new agent on another account.');
      }
      // An agent starts without it rather than not at all: `vault_ask` then says that git and ssh cannot use the Vault.
      const sshAgent = mayUseVaultSsh(rec.spec)
        ? await this.deps.settings.sshAgent?.(rec.spec, rec.id, rec.worktree.path).catch((e: unknown) => void this.deps.log?.('no SSH agent for this agent', (e as { code?: unknown }).code))
        : undefined;
      // The Vault was locked since.
      if (this.lockedAway(rec.spec)) {
        if (rec.renewal) throw new LaunchError('It needs a key or a token from the Vault, which is locked.');
        if (this.launchAbandoned(rec, token)) await this.dropAbandonedRegistration(rec);
        else this.queueForKey(rec, resume);
        return;
      }
      const customModelSecret = customModel?.hasKey ? await this.deps.secrets?.customModelKey(customModel.id, { id: rec.id, name: rec.reducer.summary.title }) : undefined;
      // Deleted while it waited, or gone with the whole Vault. Without this its requests would go out with no key, or another sign-in.
      if (rec.needsKey && !customModelSecret) {
        rec.needsKey = false;
        throw new LaunchError('Its model has no key any more. Enter the key in Settings > Models, then resume this agent.');
      }
      rec.needsKey = false;
      // Asked at every launch (a resume too): the contract says what the gate runs now. A failure says nothing.
      const agentCwd = rec.worktree.path;
      // The prompt says the list as it is now: a note about an earlier change is not needed any more.
      rec.riders = rec.riders.filter((m) => !isChecksNotice(m));
      const gateChecks = reviewer || planner || orchestrator || rec.spec.artifactId ? [] : await (async () => (await this.deps.settings.gateChecks?.(rec.spec, rec.id, agentCwd)) ?? [])().catch((): readonly GateCheck[] => []);
      // A pull request draft only where oIDE may open one (How work lands is not Merge into main); a failure keeps it.
      const prDraft = reviewer || planner || orchestrator || rec.spec.artifactId ? true : await (async () => (await this.deps.settings.prDraft?.(rec.spec, rec.id)) !== false)().catch(() => true);
      // The project's commit rule, whatever way its work lands; a failure says nothing.
      const conventionalCommits = reviewer || planner || orchestrator || rec.spec.artifactId ? false : await (async () => (await this.deps.settings.conventionalCommits?.(rec.spec, rec.id, agentCwd)) === true)().catch(() => false);
      let firstAttachments: MessageAttachment[] | undefined;
      // ACP agents resend their goal (with its files) until agy reported a session, whatever the queue said.
      // Never in a new session of an agent that worked before (`renewSession`), nor when such a session, still without
      // a message, is started once more: the next message opens it.
      const renewed = rec.renewal !== undefined || rec.reducer.summary.freshSession === true;
      const sendsGoal = !renewed && (isRpcProvider(providerOf(rec.spec)) ? !rec.started : !(resume || rec.started));
      if (sendsGoal && rec.firstAttachments?.length) {
        const cwd = rec.worktree.path;
        firstAttachments = this.deps.attachments ? await this.deps.attachments.materialize({ agentId: rec.id, projectId: rec.spec.projectId, cwd, attachments: rec.firstAttachments }) : rec.firstAttachments;
      }
      const launchedMode = rec.spec.mode;
      // A design's rules (artifacts.md › Design rules), asked at every launch so a change applies on the next one.
      // Designs linked on the card this agent builds (ADR 0041 amendment): asked at every launch, a failure says nothing.
      const capturePages = !reviewer && !planner && !orchestrator && this.deps.settings.capturePages?.() === true;
      const linkedDesigns = capturePages && !rec.spec.artifactId ? await Promise.resolve(this.deps.settings.linkedDesigns?.(rec.spec, rec.id)).catch(() => undefined) : undefined;
      const designRules = !reviewer && !planner && rec.spec.artifactId ? await Promise.resolve(this.deps.settings.designRules?.(rec.spec.artifactId)).catch(() => undefined) : undefined;
      const provider = providerOf(rec.spec);
      // Antigravity and Codex agents (`rpc`): their CLI names the session, and oIDE applies the permission rules.
      const rpc = isRpcProvider(provider);
      // Such an agent resumes only a session its CLI reported (init): a launch that failed before that, or was
      // restarted for a mode change while booting, starts again with its goal.
      // The Claude Code CLI knows no session that took no message: `--resume` would fail (checked on 2.1.354).
      const resuming = !renewed && (rpc ? rec.started : resume || rec.started);
      const sessionId = rec.renewal?.sessionId ?? rec.sessionId;
      const launchCtx: Parameters<typeof buildLaunch>[1] = {
        agentId: rec.id,
        sessionId,
        resume: resuming,
        ...(renewed ? { renewed: true } : {}),
        cwd: rec.worktree.path,
        ...(rec.worktree.branch ? { branch: rec.worktree.branch } : {}),
        ...(rec.worktree.baseRef ? { baseRef: rec.worktree.baseRef } : {}),
        cli,
        settings,
        techniques: (await this.deps.settings.techniques?.(rec.spec.projectId)) ?? settings.techniques,
        ...(project?.rules ? { projectRules: project.rules } : {}),
        trusted: project?.trusted ?? false,
        extensionTools: reviewer || planner || orchestrator ? [] : ((await this.deps.settings.extensionTools?.(rec.spec, rec.id)) ?? []),
        extensionInstructions: reviewer || planner || orchestrator ? [] : ((await this.deps.settings.extensionInstructions?.(rec.spec, rec.id)) ?? []),
        extraEnv: agentEnv,
        ...(sshAgent ? { sshAgent } : {}),
        mcpConfigPath: rec.mcpConfigPath,
        ...(customModel ? { customModel } : {}),
        ...(customModelSecret ? { customModelSecret } : {}),
        ...(claudeConfigDir ? { claudeConfigDir } : {}),
        ...(this.deps.baseEnv ? { baseEnv: this.deps.baseEnv } : {}),
        ...(this.deps.settings.resolveArtifact ? { resolveArtifact: this.deps.settings.resolveArtifact } : {}),
        ...(reviewer || planner || orchestrator ? { startAgents: false } : this.deps.settings.startAgents ? { startAgents: this.deps.settings.startAgents(rec.spec, rec.id) } : {}),
        ...(firstAttachments ? { firstAttachments } : {}),
        ...(capturePages ? { capturePages: true } : {}),
        ...(rec.spec.purpose === 'research' && this.deps.settings.webCapture?.() === true ? { webCapture: true } : {}),
        ...(mayUseVault(rec.spec) && this.deps.settings.vault?.() === true ? { vault: true } : {}),
        ...(rec.spec.purpose === 'research' && this.deps.settings.researchHandoff?.() === true ? { researchHandoff: true } : {}),
        ...(linkedDesigns?.length ? { linkedDesigns: linkedDesigns.slice(0, 10) } : {}),
        // A planning agent and an artifact agent read the project folder (artifacts.md › Artifact agents).
        ...((planner || rec.spec.artifactId) && project?.path ? { projectPath: project.path, ...(project.name ? { projectName: project.name } : {}) } : {}),
        ...(gateChecks.length ? { gateChecks } : {}),
        ...(prDraft ? {} : { prDraft: false }),
        ...(conventionalCommits ? { conventionalCommits: true } : {}),
        ...(designRules ? { designRules } : {}),
      };
      const plan =
        provider === 'antigravity'
          ? buildAntigravityLaunch(rec.spec, { ...launchCtx, acpServers: reg.acpServers ?? [] })
          : provider === 'codex'
            ? buildCodexLaunch(rec.spec, { ...launchCtx, acpServers: reg.acpServers ?? [] })
            : buildLaunch(rec.spec, launchCtx);
      rec.askRules = plan.askRules;
      // Antigravity and Codex agents ask oIDE before tool calls, so the project's and Settings' rules are applied
      // here (the Claude Code CLI applies them itself from --allowedTools / --disallowedTools).
      if (rpc) {
        rec.ruleAllow = new Set([...(project?.trusted && project.rules ? project.rules.allow : []), ...settings.permissions.alwaysAllowed]);
        rec.ruleDeny = new Set([...(project?.rules?.deny ?? []), ...settings.permissions.alwaysDenied]);
      }
      for (const w of plan.warnings) this.emitDraft(rec, { type: 'stderr', text: `[oide] ${w}` });
      if (this.launchAbandoned(rec, token)) {
        await this.dropAbandonedRegistration(rec);
        return;
      }
      const broker = this.deps.broker;
      const handle = await this.driverFor(rec.spec).start(rec.spec, {
        agentId: rec.id,
        sessionId,
        cwd: rec.worktree.path,
        launch: plan,
        nextSeq: () => rec.seq++,
        ...(this.deps.settings.resolveArtifact ? { resolveArtifact: this.deps.settings.resolveArtifact } : {}),
        ...(this.deps.sink.appendRaw ? { onRawLine: (line: string) => void this.deps.sink.appendRaw!(rec.id, line) } : {}),
        ...(this.deps.log ? { log: this.deps.log } : {}),
        ...(broker.requestPermission ? { requestPermission: (toolName: string, input: unknown, toolUseId: string | undefined, signal: AbortSignal) => broker.requestPermission!(rec.id, toolName, input, toolUseId, signal) } : {}),
      });
      if (this.launchAbandoned(rec, token)) {
        // Stopped, archived, removed or quit while the process started: end it before it does any work.
        await handle.dispose();
        await this.dropAbandonedRegistration(rec);
        return;
      }
      rec.handle = handle;
      if (rec.renewal) rec.renewal.handle = handle;
      // A mode picked while the process was starting: apply it now, or the new process's init would undo it.
      if (rec.spec.mode !== launchedMode) {
        const picked = rec.spec.mode;
        this.setMode(rec.id, picked).catch((err) => this.deps.log?.('mode change after launch failed', (err as Error).message));
      }
      // Running again: no longer "Interrupted" (the next status event publishes this).
      delete rec.reducer.summary.interrupted;
      const wasStarted = rec.started;
      // Antigravity and Codex agents count as started once their CLI reported the session (init, in ingest).
      if (!rpc) this.markStarted(rec);
      rec.consuming = this.consume(rec, handle);
      if (rec.renewal) {
        // `renewSession` waits until the session is up, then hands over what is held.
      } else if (plan.firstMessage) {
        // Such an agent keeps them until its CLI reports the session (init), for a relaunch that sends the goal again.
        if (!rpc) this.dropFirstAttachments(rec);
        if (!rec.goalShown) this.emitDraft(rec, { type: 'user-text', text: messageText(plan.firstMessage), ...(firstAttachments?.length ? { attachments: firstAttachments } : {}) });
        rec.goalShown = true;
        this.emitDraft(rec, { type: 'status', status: 'running' });
        if (rec.held.length) this.flushHeld(rec);
      }
      else if (rec.held.length) this.flushHeld(rec);
      else this.emitDraft(rec, { type: 'status', status: wasStarted || resume ? idleStatusOf(rec) : 'running', detail: 'resume' });
    } catch (err) {
      this.deps.log?.('agent launch failed', err);
      // A cancelled launch's failure must not mark the agent errored (it was stopped, or resumed since).
      if (rec.renewal) rec.renewal.error = (err as Error).message;
      // The Vault was locked just before its key or a token was read: it waits like any other.
      else if (!this.launchAbandoned(rec, token) && !((err as { code?: unknown }).code === 'locked' && this.queueForKey(rec, resume))) {
        this.emitDraft(rec, { type: 'error', message: (err as Error).message, code: 'spawn' });
        this.emitDraft(rec, { type: 'status', status: 'error' });
      }
    } finally {
      if (rec.launchRun === run) delete rec.launchRun;
      settle();
      // A renewal goes on (`launching` holds): it settles the agent itself.
      if (!rec.renewal) this.launchOver(rec);
    }
  }

  /** A launch (or a renewal) ended: whatever came meanwhile goes on now. */
  private launchOver(rec: AgentRecord): void {
    rec.launching = false;
    // Stopped while it launched, then written to: Stop empties `held`, so this came after it and starts the agent
    // again. Before a waiting restart, which needs a live process; the new launch takes its mode too.
    if (!this.closed && !rec.leaving && this.agents.get(rec.id) === rec && rec.reducer.summary.status === 'stopped' && rec.held.length) this.enqueueResume(rec);
    // A waiting restart goes first: its launch delivers what is held.
    else if (this.restartWaits(rec)) void this.relaunchIfIdle(rec);
    // Sent by a summary listener on the launch's last status, while `launching` still held it.
    else if (rec.handle?.alive && rec.held.length) void this.wake(rec);
    void this.pump();
  }

  /**
   * Remove / Archive: the launch in progress stops (its `.oide/setup` process tree is ended, a CLI that was
   * starting is disposed). With `beforeDelete` they wait for it to unwind, bounded, before deleting the worktree:
   * on Windows a process working in the folder keeps it from being deleted, and it stayed behind.
   */
  private async endLaunch(rec: AgentRecord, beforeDelete: boolean): Promise<void> {
    rec.leaving = true;
    rec.launchToken++;
    const run = rec.launchRun;
    if (!run) return;
    run.abort.abort();
    if (!beforeDelete) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([run.settled.then(() => false), new Promise<boolean>((r) => (timer = setTimeout(() => r(true), LAUNCH_UNWIND_MS)))]);
    clearTimeout(timer);
    if (timedOut) this.deps.log?.('a launch in progress did not unwind in time; its worktree is deleted anyway');
  }

  private async consume(rec: AgentRecord, handle: AgentHandle): Promise<void> {
    try {
      for await (const e of handle.events) this.ingest(rec, rec.renewal?.handle === handle ? this.renewalEvent(rec.renewal, e) : e, rawJsonOf(e));
    } catch (err) {
      this.deps.log?.('agent event stream failed', err);
    }
    if (rec.handle === handle) delete rec.handle;
    if (rec.renewal?.handle === handle) rec.renewal.settle(false);
    // A newer process of this agent owns any prompts now pending: leave them alone.
    if (!rec.handle) {
      for (const [id] of rec.pendingPermissions) this.deps.broker.answer(id, { requestId: id, behavior: 'deny', message: 'The agent process exited' });
      rec.pendingPermissions.clear();
    }
    void this.pump();
  }

  // ------------------------------------------------------------------ event plumbing

  private ingest(rec: AgentRecord, e: AgentEvent, raw?: string): void {
    // A record replaced by unarchive (same id) must not publish from its stale reducer.
    if (this.agents.get(rec.id) !== rec) return;
    const prevStatus = rec.reducer.summary.status;
    try {
      const p = this.deps.sink.append(e, raw);
      if (p && typeof (p as Promise<void>).catch === 'function') (p as Promise<void>).catch((err) => this.deps.log?.('event sink failed', err));
    } catch (err) {
      this.deps.log?.('event sink failed', err);
    }
    const res = rec.reducer.apply(e);
    if (e.type === 'init' && e.sessionId) {
      rec.sessionId = e.sessionId;
      this.markStarted(rec);
      this.dropFirstAttachments(rec);
      rec.renewal?.settle(true);
    }
    // The CLI changes mode on its own (plan → manual after the plan is approved). Keep the spec in
    // step so a resume relaunches in the mode the agent is really in, not the one it was spawned with.
    if ((e.type === 'init' || e.type === 'mode-changed') && rec.reducer.summary.mode !== rec.spec.mode) {
      rec.spec = { ...rec.spec, mode: rec.reducer.summary.mode };
    }
    const approval = rec.planApproval;
    if (e.type === 'tool-result' && approval && (!approval.toolUseId || approval.toolUseId === e.toolUseId)) {
      rec.planApproval = undefined;
      if (!e.isError) this.implementPlanIn(rec, approval.mode);
    }
    this.fire('event', e);
    for (const sub of res.subagents) this.emitDraft(rec, { type: 'subagent', subagent: sub });
    if (res.changed) this.publishSummary(rec);
    if (rec.commandWaits?.size) this.settleCommandWaits(rec);
    this.afterStatus(rec, prevStatus);
  }

  /** What a change of status sets off: held notes go out, a slot that came free is given on. */
  private afterStatus(rec: AgentRecord, prevStatus: AgentStatus): void {
    const status = rec.reducer.summary.status;
    // A prompt was answered and the turn runs on: peer notes held meanwhile go out now (sendOrHold).
    if (prevStatus === 'needs-permission' && status === 'running' && rec.riders.length && !rec.pendingPermissions.size) this.deliverRiders(rec);
    if (status !== prevStatus && ACTIVE.has(prevStatus) && !ACTIVE.has(status)) {
      if (rec.relaunch) void this.relaunchIfIdle(rec);
      void this.pump();
    }
  }

  private emitDraft(rec: AgentRecord, draft: AgentEventDraft): void {
    const parsed = AgentEvent.safeParse({ ...draft, agentId: rec.id, seq: rec.seq++, ts: Date.now() });
    if (!parsed.success) {
      this.deps.log?.('invalid supervisor event', parsed.error.message);
      return;
    }
    this.ingest(rec, parsed.data);
  }

  /**
   * `set_title` from the agent: replace the stand-in title Spawn made from the goal. Only while the
   * spec still says so (a title the user or oIDE gave is kept); once named, later calls are refused.
   * Parallel attempts keep their " #n" suffix. The worktree branch keeps its first name.
   */
  private setOwnTitle(rec: AgentRecord, raw: string): TitleResult {
    if (this.agents.get(rec.id) !== rec) return { ok: false, message: 'This agent is no longer active.' };
    if (!rec.spec.autoTitle) return { ok: false, message: 'This agent already has its title; keep it.' };
    const clean = cleanAgentTitle(raw);
    if (!clean) return { ok: false, message: 'The title was empty.' };
    const suffix = rec.spec.attemptGroup ? (/ #\d+$/.exec(rec.spec.title)?.[0] ?? '') : '';
    const title = `${clean}${suffix}`;
    const { autoTitle: _, ...spec } = rec.spec;
    rec.spec = { ...spec, title };
    this.emitDraft(rec, { type: 'title-changed', title });
    return { ok: true, title };
  }

  /**
   * The user renamed the agent (Focus header, command bar). Always wins: the title is used as typed
   * (cleaned, no " #n" suffix added) and `autoTitle` is dropped, so a later `set_title` is refused.
   * Returns the new title, or undefined for an agent that is not on the Wall.
   */
  rename(agentId: string, raw: string): { title: string; wasAutoTitle: boolean } | undefined {
    const rec = this.agents.get(agentId);
    if (!rec) return undefined;
    const title = cleanAgentTitle(raw)?.slice(0, 200);
    if (!title) throw new Error('The title was empty.');
    const { autoTitle, ...spec } = rec.spec;
    rec.spec = { ...spec, title };
    if (rec.reducer.summary.title !== title) this.emitDraft(rec, { type: 'title-changed', title, by: 'user' });
    return { title, wasAutoTitle: autoTitle === true };
  }

  /**
   * The user edited the goal of an agent still waiting in the queue (Focus). Only before it ever
   * launched: queued (or paused while queued), no launch under way, no worktree, no process, never started or shown its goal.
   * A stand-in title (`autoTitle`) is remade from the new goal by `standInTitle` (parallel attempts
   * keep their " #n" suffix) and stays a stand-in, so the agent still names the task once it starts.
   * Synchronous, so the queue cannot launch it between the check and the edit. Throws LaunchError when
   * it may not be edited, RangeError for an empty or too long goal.
   */
  setGoal(agentId: string, goal: string, standInTitle?: (goal: string) => string): { titleChanged: boolean } {
    const rec = this.require(agentId);
    const s = rec.reducer.summary;
    // Paused while it waited (Pause on a queued agent): still never launched, so still editable.
    if ((s.status !== 'queued' && s.status !== 'paused') || rec.launching || rec.started || rec.goalShown || rec.worktree || rec.handle || s.worktreePath) {
      throw new LaunchError('This agent has already started; its goal can no longer be edited. Send it a message instead.');
    }
    if (rec.spec.reviewOf !== undefined) throw new LaunchError('A reviewer’s goal is set by oIDE and cannot be edited.');
    const next = AgentSpec.shape.goal.safeParse(goal.trim());
    if (!next.success) throw new RangeError('The goal was empty or too long.');
    rec.spec = { ...rec.spec, goal: next.data };
    let titleChanged = false;
    if (rec.spec.autoTitle && standInTitle) {
      const suffix = rec.spec.attemptGroup ? (/ #\d+$/.exec(rec.spec.title)?.[0] ?? '') : '';
      const title = `${(standInTitle(next.data).trim() || 'Untitled agent').slice(0, 200 - suffix.length)}${suffix}`;
      if (title !== rec.spec.title) {
        // Still a stand-in, not a rename: no `title-changed` event (the transcript would say "Renamed to …").
        rec.spec = { ...rec.spec, title };
        s.title = title;
        s.updatedAt = Date.now();
        this.publishSummary(rec);
        titleChanged = true;
      }
    }
    return { titleChanged };
  }

  private publishSummary(rec: AgentRecord): void {
    const s = rec.reducer.summary;
    this.fire('summary', s);
    try {
      const p = this.deps.sink.saveSummary?.(s, rec.spec);
      if (p && typeof (p as Promise<void>).catch === 'function') (p as Promise<void>).catch((err) => this.deps.log?.('saveSummary failed', err));
    } catch (err) {
      this.deps.log?.('saveSummary failed', err);
    }
  }

  // ------------------------------------------------------------------ permissions and review

  private onPermissionRequest(rec: AgentRecord, req: PermissionRequest): void {
    const subagentId = req.subagentId ?? rec.reducer.tracker.ownerOfToolUse(req.toolUseId);
    const request: PermissionRequest = { ...req, agentId: rec.id, ...(subagentId ? { subagentId } : {}) };
    // No rule to offer when "Always" could not cover this request: the tile then offers no "Always".
    if (request.suggestedRule && !this.canAlwaysAllow(rec, request)) delete request.suggestedRule;
    // A reviewer (ADR 0034) is read-only and never waits for a person: whatever reaches a prompt is
    // refused at once (its launch pre-allows only the read tools and its two oIDE tools).
    if (rec.spec.reviewOf !== undefined) {
      this.deps.broker.answer(req.requestId, { requestId: req.requestId, behavior: 'deny', message: reviewerDenyMessage(providerOf(rec.spec)) });
      this.emitDraft(rec, { type: 'stderr', text: `[oide] Refused ${request.toolName}: a reviewer is read-only.` });
      return;
    }
    if (subagentId && rec.reducer.tracker.isStopRequested(subagentId)) {
      this.deps.broker.answer(req.requestId, { requestId: req.requestId, behavior: 'deny', message: 'Stopped by the user. Do not continue; report back to the lead agent now.' });
      return;
    }
    // ACP agents: a deny rule of the project or Settings names the tool, or the exact rule it would suggest.
    const denies = providerOf(rec.spec) === 'codex' ? codexRuleMatches : agyRuleMatches;
    if (rec.ruleDeny && denies([...rec.ruleDeny], request.toolName, request.input)) {
      this.deps.broker.answer(req.requestId, { requestId: req.requestId, behavior: 'deny', message: 'A deny rule of this project or of Settings › Permissions blocks this tool call.' });
      return;
    }
    if (this.alwaysAllows(rec, request) || ownArtifactWrite(rec, request) || researchWebRead(rec, request) || this.orchestratorBypasses(rec, request)) {
      this.deps.broker.answer(req.requestId, { requestId: req.requestId, behavior: 'allow', always: false });
      return;
    }
    // The orchestrator belongs to no project (ADR 0059): "Always" would write to its home project's rules, which its
    // launch never reads. Dropped only here, after `alwaysAllows` applied the person's own rules in Settings.
    if (rec.spec.kind === 'orchestrator') delete request.suggestedRule;
    const first = rec.pendingPermissions.size === 0;
    rec.pendingPermissions.set(request.requestId, request);
    if (first) this.emitDraft(rec, { type: 'permission-request', request });
  }

  private onPermissionResolved(rec: AgentRecord, requestId: string, behavior: 'allow' | 'deny', brokerReason?: PermissionResolvedReason): void {
    const subagentId = rec.pendingPermissions.get(requestId)?.subagentId;
    if (!rec.pendingPermissions.delete(requestId)) return;
    const reason = brokerReason === 'expired' ? this.droppedReason(rec, subagentId) : brokerReason;
    this.emitDraft(rec, { type: 'permission-resolved', requestId, behavior, ...(reason ? { reason } : {}) });
    const next = rec.pendingPermissions.values().next();
    if (!next.done) this.emitDraft(rec, { type: 'permission-request', request: next.value });
  }

  /**
   * The CLI dropped a prompt's call. It gave up waiting (`expired`), unless oIDE made it drop the call: quitting,
   * or the person paused, stopped, archived or removed the agent, or stopped the subagent that asked.
   */
  private droppedReason(rec: AgentRecord, subagentId?: string): PermissionResolvedReason | undefined {
    if (this.closed) return 'quit';
    const { status } = rec.reducer.summary;
    if (status === 'paused' || status === 'stopped' || rec.leaving || (subagentId && rec.reducer.tracker.isStopRequested(subagentId))) return undefined;
    return 'expired';
  }

  /** Answer a pending prompt. Only the exact pending request id of this agent is accepted. */
  async answerPermission(agentId: string, answer: PermissionAnswer): Promise<boolean> {
    const rec = this.require(agentId);
    const pending = rec.pendingPermissions.get(answer.requestId);
    if (!pending) return false;
    const ok = this.deps.broker.answer(answer.requestId, answer);
    if (ok && answer.behavior === 'allow' && answer.implementIn && pending.toolName === EXIT_PLAN_TOOL && !pending.subagentId) {
      rec.planApproval = { ...(pending.toolUseId ? { toolUseId: pending.toolUseId } : {}), mode: answer.implementIn };
    }
    const rule = pending.suggestedRule;
    if (ok && answer.behavior === 'allow' && answer.always && rule && this.canAlwaysAllow(rec, pending)) {
      const projectId = rec.spec.projectId;
      let rules = this.alwaysAllowed.get(projectId);
      if (!rules) this.alwaysAllowed.set(projectId, (rules = new Set()));
      rules.add(rule);
      this.allowWaiting(projectId);
      try {
        await this.deps.settings.addAllowRule?.(projectId, rule);
      } catch (err) {
        this.deps.log?.('saving always-allow rule failed', err);
      }
    }
    return ok;
  }

  /** A request "Always" may cover: not an always-ask tool or rule, not an edit of .oide/, .claude/ or .mcp.json. */
  private canAlwaysAllow(rec: AgentRecord, req: PermissionRequest): boolean {
    if (!req.suggestedRule || requestTargetsProtectedPath(req.toolName, req.input)) return false;
    // Antigravity agents: ask rules in agy's syntax or Claude Code's (`Bash(git push:*)` covers run_command's `git push`).
    const covers = providerOf(rec.spec) === 'antigravity' ? agyAskRuleCovers : askRuleCovers;
    for (const r of rec.askRules) if (covers(r, req.toolName, req.input)) return false;
    return true;
  }

  /** Answered without a prompt: an "Always" rule covers it, and an edit stays inside the agent's worktree. */
  private alwaysAllows(rec: AgentRecord, req: PermissionRequest): boolean {
    const rules = this.alwaysAllowed.get(rec.spec.projectId);
    const rule = req.suggestedRule;
    if (!rule || !(rules?.has(rule) || rec.ruleAllow?.has(rule)) || !this.canAlwaysAllow(rec, req)) return false;
    return editStaysInside(req.toolName, req.input, rec.worktree?.path);
  }

  /**
   * The orchestrator's own prompt while Bypass all permissions is on (ADR 0059, decision 8 as amended): oIDE allows it.
   * Its questions and edits of protected paths still reach the person; deny rules were applied before this.
   */
  private orchestratorBypasses(rec: AgentRecord, req: PermissionRequest): boolean {
    if (rec.spec.kind !== 'orchestrator' || this.deps.settings.orchestratorBypass?.() !== true) return false;
    return req.toolName !== ASK_USER_QUESTION_TOOL && !requestTargetsProtectedPath(req.toolName, req.input);
  }

  /** Bypass all permissions was turned on: allow the orchestrator's prompts that already wait, as new ones are. */
  allowOrchestratorWaiting(): void {
    for (const rec of this.agents.values()) {
      for (const req of [...rec.pendingPermissions.values()]) {
        if (this.orchestratorBypasses(rec, req)) this.deps.broker.answer(req.requestId, { requestId: req.requestId, behavior: 'allow', always: false });
      }
    }
  }

  /** After a new "Always" rule: allow every waiting prompt in the project it covers. */
  private allowWaiting(projectId: string): void {
    for (const rec of this.agents.values()) {
      if (rec.spec.projectId !== projectId) continue;
      for (const req of [...rec.pendingPermissions.values()]) {
        if (this.alwaysAllows(rec, req)) this.deps.broker.answer(req.requestId, { requestId: req.requestId, behavior: 'allow', always: false });
      }
    }
  }

  // ------------------------------------------------------------------ tile controls

  private require(agentId: string): AgentRecord {
    const rec = this.agents.get(agentId);
    if (!rec) throw new Error(`Unknown agent ${agentId}`);
    return rec;
  }

  /** Reply, review feedback, artifact, or a slash command. Held while paused; restarts a dead process. */
  send(agentId: string, msg: UserMessage): void {
    const rec = this.require(agentId);
    if (msg.kind === 'plan-feedback' && this.answerPlanApproval(rec, msg)) return;
    const status = rec.reducer.summary.status;
    if (rec.reducer.summary.resumeBlocked && !rec.handle?.alive) throw new LaunchError(rec.reducer.summary.resumeBlocked);
    if (status === 'paused' || status === 'queued' || rec.launching || rec.waking || rec.restarting) {
      this.hold(rec, msg);
      return;
    }
    if (rec.handle?.alive && rec.relaunch && !ACTIVE.has(status)) {
      // A model or effort change is waiting for this idle process: restart it, then deliver.
      this.hold(rec, msg);
      rec.relaunch = false;
      void this.restartProcess(rec);
      return;
    }
    if (rec.handle?.alive && ACTIVE.has(status)) {
      this.deliver(rec, msg);
      return;
    }
    this.hold(rec, msg);
    // An idle process (has a question, turn ended, waiting on a job, ready for review) starts working again: that takes a slot.
    if (rec.handle?.alive) void this.wake(rec);
    else this.enqueueResume(rec);
  }

  /**
   * A note that must never wake the agent (a peer's `message_agent`): delivered at once, mid-turn, to an agent
   * that is running now with no permission prompt open; otherwise held, without waking it, a launch or a Max
   * running slot, and delivered right after its next message, or as soon as an answered prompt lets its turn
   * run on. Never while a prompt is open: delivering marks the agent running, which would hide the prompt.
   * `now` or `held` says which.
   */
  sendOrHold(agentId: string, msg: UserMessage): 'now' | 'held' {
    const rec = this.require(agentId);
    const status = rec.reducer.summary.status;
    if (rec.handle?.alive && status === 'running' && !rec.pendingPermissions.size && !rec.launching && !rec.waking) {
      this.deliver(rec, msg);
      return 'now';
    }
    // Only the newest checks list holds.
    if (isChecksNotice(msg)) rec.riders = rec.riders.filter((m) => !isChecksNotice(m));
    if (rec.riders.length >= RIDERS_MAX) rec.riders.shift();
    rec.riders.push(msg);
    return 'held';
  }

  /**
   * Drop the held notes (`sendOrHold`) that `match` picks, before they are delivered: one that no longer applies (the
   * orchestrator's `waiting` nudge once nothing waits). Returns how many were dropped.
   */
  dropHeld(agentId: string, match: (msg: UserMessage) => boolean): number {
    const rec = this.agents.get(agentId);
    if (!rec) return 0;
    const before = rec.riders.length;
    rec.riders = rec.riders.filter((m) => !match(m));
    return before - rec.riders.length;
  }

  /**
   * One small oIDE line in the agent's transcript (Focus shows `notice`, `text` behind a disclosure) that
   * reaches no CLI: e.g. the note this agent sent a peer with `message_agent`.
   */
  recordNotice(agentId: string, notice: string, text: string): void {
    const rec = this.require(agentId);
    this.emitDraft(rec, { type: 'user-text', text, origin: 'oide', notice: notice.slice(0, 400) });
  }

  /**
   * Held messages for an idle, live process: deliver them now if this computer has a free running slot
   * and no one is waiting ahead, else queue the agent (its process stays up) until pump() frees a slot. Without this,
   * replying to idle agents would run more of them than Settings › Agents › Max running allows.
   */
  private async wake(rec: AgentRecord): Promise<void> {
    if (rec.waking) return;
    rec.waking = true;
    let max: number;
    try {
      max = (await this.deps.settings.get()).agents.maxRunning;
    } catch (err) {
      this.deps.log?.('settings read failed; queueing the message', (err as Error).message);
      max = 0;
    } finally {
      rec.waking = false;
    }
    if (this.closed || this.agents.get(rec.id) !== rec || (!rec.held.length && !rec.handle?.hasHeld?.())) return;
    const status = rec.reducer.summary.status;
    // Paused or queued meanwhile: the held messages go out on resume or when the queue starts it.
    if (status === 'paused' || status === 'queued') return;
    if (!rec.handle?.alive) return this.enqueueResume(rec);
    const waiting = this.queue.some((q) => {
      const r = this.agents.get(q.id);
      return r?.reducer.summary.status === 'queued' && takesRunningSlot(r.spec);
    });
    // An artifact agent takes no slot (ADR 0017 §1): its messages go out at once, whoever waits.
    if (ACTIVE.has(status) || !takesRunningSlot(rec.spec) || (!waiting && this.runningCount() < max)) {
      this.flushHeld(rec);
      return;
    }
    rec.idleStatus = status;
    this.enqueueResume(rec);
  }

  /**
   * Plan comments while the lead waits for plan approval (ExitPlanMode): deny the approval with the
   * comments as the reason, as the CLI's own "keep planning" with feedback does. False when no lead
   * ExitPlanMode is pending (the comments then go as an ordinary message).
   */
  private answerPlanApproval(rec: AgentRecord, msg: Extract<UserMessage, { kind: 'plan-feedback' }>): boolean {
    if (!rec.handle?.alive) return false;
    const pending = [...rec.pendingPermissions.values()].find((p) => p.toolName === 'ExitPlanMode' && !p.subagentId);
    if (!pending) return false;
    const text = planFeedbackText(msg);
    if (!this.deps.broker.answer(pending.requestId, { requestId: pending.requestId, behavior: 'deny', message: text })) return false;
    this.emitDraft(rec, { type: 'user-text', text });
    return true;
  }

  /** `ride`: the agent's held peer notes go out right after this message (flushHeld sends them after the last one). */
  private deliver(rec: AgentRecord, msg: UserMessage, ride = true): void {
    // Codex / agy are not told a background command was stopped: oIDE's line rides on the next text message (ADR 0054).
    if (msg.kind === 'text' && rec.stopNotes?.length) msg = { ...msg, text: `${msg.text}\n\n${rec.stopNotes.splice(0).join('\n')}` };
    const isCompact = msg.kind === 'command' && msg.command.trim() === '/compact';
    rec.handle!.send(msg);
    // The transcript shows oIDE's tool names as this agent's CLI got them (agy: `mcp_oide_submit_for_review`).
    const p = providerOf(rec.spec);
    const tool = p === 'antigravity' ? agyOideTool : p === 'codex' ? codexOideTool : claudeOideTool;
    const text =
      msg.kind === 'text'
        ? msg.text
        : msg.kind === 'command'
          ? msg.command
          : msg.kind === 'review-feedback'
            ? `Review feedback (${msg.criteria?.length ? `${msg.criteria.length} unmet ${msg.criteria.length === 1 ? 'criterion' : 'criteria'}, ` : ''}${msg.design?.findings.length ? `${msg.design.findings.length} design ${msg.design.findings.length === 1 ? 'difference' : 'differences'}, ` : ''}${msg.comments.length} comments)`
            : msg.kind === 'plan-feedback'
              ? planFeedbackText(msg)
              : msg.kind === 'merge-conflicts'
              ? mergeConflictsText(msg, tool)
              : msg.kind === 'ci-failure'
                ? ciFailureText(msg, tool)
                : msg.kind === 'check-failure'
                  ? checkFailureText(msg, tool)
                  : msg.kind === 'oide-notice'
                    ? oideNoticeText(msg, tool)
                    : `${msg.artifactIds.length === 1 ? 'Artifact' : 'Artifacts'} ${msg.artifactIds.join(', ')}`;
    const attachments = msg.kind === 'text' || msg.kind === 'artifact' ? msg.attachments : undefined;
    // Merge conflicts, CI and check failures are written by oIDE: the transcript shows the whole message, marked "Sent by oIDE".
    // An oide-notice is one small oIDE line in Focus (`notice`), its text behind a disclosure.
    this.emitDraft(rec, {
      type: 'user-text',
      text,
      ...(attachments?.length ? { attachments } : {}),
      ...(isOideMessage(msg) ? { origin: 'oide' as const } : {}),
      ...(msg.kind === 'oide-notice' ? { notice: oideNoticeSummary(msg) } : {}),
    });
    this.emitDraft(rec, { type: 'status', status: 'running', ...(isCompact ? { detail: 'compact' } : {}) });
    if (ride) this.deliverRiders(rec);
  }

  /** The peer notes held for this agent, now that it got a message (sendOrHold). */
  private deliverRiders(rec: AgentRecord): void {
    if (!rec.riders.length || !rec.handle?.alive) return;
    for (const m of rec.riders.splice(0)) this.deliver(rec, m, false);
  }

  /**
   * An artifact agent takes no running slot (ADR 0017 §1): start it (or hand its idle process its messages) now,
   * without the queue. False for any other agent, for one whose cancelled launch is still unwinding (that one waits
   * in the queue until the launch ends, as pump() does, never two launches at once), and for one that needs
   * something from the locked Vault.
   */
  private startUnqueued(rec: AgentRecord, resume: boolean): boolean {
    if (takesRunningSlot(rec.spec) || rec.launching || this.closed) return false;
    // Paused while it waited in the queue: once started, it settles like any resumed agent.
    if (rec.idleStatus === 'queued') rec.idleStatus = undefined;
    if (rec.handle?.alive) {
      if (rec.held.length || rec.handle.hasHeld?.()) this.flushHeld(rec);
      else this.emitDraft(rec, { type: 'status', status: idleStatusOf(rec), detail: 'resume' });
      return true;
    }
    if (this.lockedAway(rec.spec)) return false;
    rec.launching = true;
    void this.launch(rec, resume);
    return true;
  }

  /** What it cannot start without and the locked Vault has; undefined: nothing. */
  private lockedAway(spec: AgentSpec): LockedAway | undefined {
    const { secrets } = this.deps;
    const modelKey = spec.customModel !== undefined && secrets?.keyIsLocked?.(spec.customModel.id) === true;
    const mcpTokens = getsServers(spec) && secrets?.serverSecretIsLocked?.(spec) === true;
    return modelKey || mcpTokens ? { ...(modelKey ? { modelKey } : {}), ...(mcpTokens ? { mcpTokens } : {}) } : undefined;
  }

  /** A launch that cannot have its key or a token yet goes (back) to the queue. False: there is nothing to wait for. */
  private queueForKey(rec: AgentRecord, resume: boolean): boolean {
    const locked = this.lockedAway(rec.spec);
    if (!locked) return false;
    this.emitDraft(rec, { type: 'status', status: 'queued', ...(resume ? { detail: 'resume' } : {}) });
    if (!this.queue.some((q) => q.id === rec.id)) this.queue.push({ id: rec.id, resume });
    this.setKeyWait(rec, locked);
    return true;
  }

  private setKeyWait(rec: AgentRecord, locked: LockedAway | undefined): void {
    if (locked?.modelKey) rec.needsKey = true;
    const { keyWait: was } = rec;
    if (was?.modelKey === locked?.modelKey && was?.mcpTokens === locked?.mcpTokens) return;
    rec.keyWait = locked && { since: was?.since ?? Date.now(), ...locked };
    this.showVaultWait(rec);
  }

  /** The Vault was unlocked or locked, or a model's key, an MCP server or one of its tokens changed: queued agents may start now. */
  keysChanged(): void {
    void this.pump();
  }

  private hold(rec: AgentRecord, msg: UserMessage): void {
    rec.held.push(msg);
    this.saveHeld(rec);
  }

  /** Empty `held`. The saved ones go first, before any is delivered: a restart never sends one again. */
  private takeHeld(rec: AgentRecord): UserMessage[] {
    const msgs = rec.held.splice(0);
    if (msgs.length) this.saveHeld(rec);
    return msgs;
  }

  private saveHeld(rec: AgentRecord): void {
    try {
      const p = this.deps.sink.saveHeld?.(rec.id, rec.held);
      if (p && typeof (p as Promise<void>).catch === 'function') (p as Promise<void>).catch((err) => this.deps.log?.('saveHeld failed', err));
    } catch (err) {
      this.deps.log?.('saveHeld failed', err);
    }
  }

  /** The goal was sent: a restart must not send its attachments again. */
  private dropFirstAttachments(rec: AgentRecord): void {
    if (!rec.firstAttachments) return;
    delete rec.firstAttachments;
    this.saveFirstAttachments(rec);
  }

  private saveFirstAttachments(rec: AgentRecord): void {
    try {
      const p = this.deps.sink.saveFirstAttachments?.(rec.id, rec.firstAttachments ?? []);
      if (p && typeof (p as Promise<void>).catch === 'function') (p as Promise<void>).catch((err) => this.deps.log?.('saveFirstAttachments failed', err));
    } catch (err) {
      this.deps.log?.('saveFirstAttachments failed', err);
    }
  }

  private flushHeld(rec: AgentRecord): void {
    const msgs = this.takeHeld(rec);
    for (const m of msgs) this.deliver(rec, m, false);
    if (!msgs.length && rec.handle?.hasHeld?.()) {
      rec.handle.releaseHeld?.();
      this.emitDraft(rec, { type: 'status', status: 'running' });
    }
    this.deliverRiders(rec);
  }

  private enqueueResume(rec: AgentRecord): void {
    if (this.queue.some((q) => q.id === rec.id)) return;
    if (this.startUnqueued(rec, rec.started)) return;
    this.emitDraft(rec, { type: 'status', status: 'queued', detail: 'resume' });
    this.queue.push({ id: rec.id, resume: rec.started });
    void this.pump();
  }

  /** `/compact`, sent after the UI's confirm dialog. Verified to work over stream-json input. */
  compact(agentId: string): void {
    this.send(agentId, { kind: 'command', command: '/compact' });
  }

  /**
   * Focus mode menu / Shift+Tab: control request; falls back to interrupt + `--resume` with the new
   * mode. Calls for one agent run in order, so the last pick wins even when an earlier one falls back.
   */
  async setMode(agentId: string, mode: PermissionMode): Promise<void> {
    const rec = this.require(agentId);
    const run = (rec.modeChain ?? Promise.resolve()).then(() => this.applyMode(rec, mode));
    rec.modeChain = run.catch(() => {});
    await run;
  }

  /**
   * After an approved plan: switch the running CLI to the mode the user picked to implement it in.
   * Control request only; never the interrupt + resume fallback, which would cut the implementing turn.
   */
  private implementPlanIn(rec: AgentRecord, mode: PlanImplementMode): void {
    const run = (rec.modeChain ?? Promise.resolve()).then(async () => {
      if (!rec.handle?.alive || rec.reducer.summary.mode === mode) return;
      await rec.handle.setMode(mode);
    });
    rec.modeChain = run.catch((err) => this.deps.log?.('mode change after plan approval failed', (err as Error).message));
  }

  private async applyMode(rec: AgentRecord, mode: PermissionMode): Promise<void> {
    const settings = await this.deps.settings.get();
    if (rec.spec.reviewOf !== undefined && mode !== 'default') throw new LaunchError('A reviewer agent runs in the manual permission mode only.');
    // An Antigravity or Codex reviewer runs in Plan (agy refuses edits itself; Codex gets its read-only sandbox and oIDE
    // declines its file changes): Manual would let it write.
    if (rec.spec.reviewOf !== undefined && providerOf(rec.spec) !== 'claude') throw new LaunchError(`This ${AGENT_PROVIDER_LABELS[providerOf(rec.spec)]} reviewer stays in Plan mode.`);
    if (rec.spec.kind === 'orchestrator' && mode === 'bypassPermissions') throw new LaunchError('The orchestrator never runs in Bypass.');
    if (rec.spec.boardPlan && mode === 'bypassPermissions') throw new LaunchError('A planning agent never runs in Bypass.');
    if (rec.spec.boardTriage && mode === 'bypassPermissions') throw new LaunchError('A triage agent never runs in Bypass.');
    if (rec.spec.purpose === 'research' && mode === 'bypassPermissions') throw new LaunchError('A research agent never runs in Bypass.');
    if (mode === 'bypassPermissions' && !bypassSetting(settings, rec.spec)) {
      throw new LaunchError('Bypass mode is not allowed for this agent');
    }
    rec.spec = { ...rec.spec, mode };
    if (!rec.handle?.alive) {
      this.emitDraft(rec, { type: 'mode-changed', mode });
      return;
    }
    try {
      const cliMode = providerOf(rec.spec) === 'claude' ? (cliPermissionMode(mode, await this.deps.settings.cli(), []) as PermissionMode) : mode;
      await rec.handle.setMode(cliMode);
    } catch (err) {
      this.deps.log?.('set_permission_mode failed; restarting with --resume', (err as Error).message);
      const idle = rec.reducer.summary.status;
      await this.killProcess(rec);
      rec.idleStatus = ACTIVE.has(idle) ? undefined : idle;
      this.emitDraft(rec, { type: 'mode-changed', mode });
      if (this.startUnqueued(rec, true)) return;
      this.emitDraft(rec, { type: 'status', status: 'queued', detail: 'resume' });
      this.queue.unshift({ id: rec.id, resume: true });
      void this.pump();
    }
  }

  /**
   * Another model or effort for the lead (Focus, the artifact agent panel). The CLI reads both only at
   * launch, so a live process ends once it is idle (now, or when its turn ends: a working turn is
   * never cut short) and the next message resumes the session with the new flags. The orchestrator is always up: it
   * is started again at once, so that exit is no crash (`isRestarting`).
   */
  async setModel(agentId: string, model: string, effort?: Effort): Promise<void> {
    const rec = this.require(agentId);
    if (rec.spec.customModel) throw new LaunchError('This agent runs on a custom model. Spawn a new agent to use another model.');
    // "Antigravity's default" is not a model agy can switch to: a session agy started keeps its model (resumed
    // ones too), so the agent would show "default" while it runs the old model. It applies only to a new session.
    // Codex alike: a thread keeps the model it was last given.
    const cliDefault = cliDefaultModel(providerOf(rec.spec));
    if (cliDefault !== undefined && model === cliDefault && rec.started && rec.spec.strategy.lead.model !== cliDefault) {
      throw new LaunchError(
        providerOf(rec.spec) === 'codex'
          ? 'A Codex session cannot go back to Codex’s default model. Pick one of Codex’s models.'
          : 'An Antigravity session cannot go back to agy’s default model. Pick one of agy’s models.',
      );
    }
    const lead: ModelSlot = { model, ...(effort ? { effort } : {}) };
    rec.spec = { ...rec.spec, strategy: { ...rec.spec.strategy, lead } };
    this.emitDraft(rec, { type: 'model-changed', model, ...(effort ? { effort } : {}) });
    if (!rec.handle?.alive && !rec.launching) return;
    // Not started yet (agy reported no session): a new session opens on agy's default; there is nothing to switch.
    if (cliDefault !== undefined && model === cliDefault) return;
    // ACP and Codex agents switch the model of the live session (`session/set_model`); the next turn uses it.
    if (rec.handle?.alive && !rec.launching && rec.handle.setModel) {
      try {
        await rec.handle.setModel(model);
        return;
      } catch (err) {
        this.deps.log?.('set_model failed; restarting the session', (err as Error).message);
      }
    }
    rec.relaunch = true;
    await this.relaunchIfIdle(rec);
  }

  /** A pending relaunch starts it again at once (`restartWhenIdle`, the orchestrator's new model), not with its next message. */
  private restartWaits(rec: AgentRecord): boolean {
    return rec.restartMode !== undefined || (rec.relaunch === true && rec.spec.kind === 'orchestrator');
  }

  private async relaunchIfIdle(rec: AgentRecord): Promise<void> {
    const { status } = rec.reducer.summary;
    if (!rec.relaunch || rec.launching || rec.restarting || !rec.handle?.alive || ACTIVE.has(status)) return;
    const restart = this.restartWaits(rec);
    // Paused by the person: its next message (or launch) restarts it, never a pause.
    if (restart && status === 'paused') return;
    rec.relaunch = false;
    if (restart) await this.restartProcess(rec, { errored: status === 'error' });
    else await this.killProcess(rec);
  }

  /**
   * Start an agent again on its session so that it reads Settings anew (its system prompt), in `mode`: at once when it
   * is idle, when its turn ends otherwise (a working turn is never cut short). With no process, its next launch does.
   */
  async restartWhenIdle(agentId: string, mode: PermissionMode): Promise<void> {
    const rec = this.require(agentId);
    if (!rec.handle?.alive && !rec.launching && !rec.restarting) {
      this.takeMode(rec, mode);
      return;
    }
    rec.restartMode = mode;
    rec.relaunch = true;
    await this.relaunchIfIdle(rec);
  }

  /**
   * Start an agent that is in `error` again, always in a new process: a CLI that is signed out reports that and stays up,
   * and `resume` leaves a live process as it is. Messages that are held (their launch failed) go out in the new one.
   */
  async restartErrored(agentId: string): Promise<void> {
    const rec = this.require(agentId);
    if (rec.reducer.summary.status !== 'error' || !rec.handle?.alive) return this.resume(agentId);
    if (rec.launching || rec.restarting) return;
    await this.restartProcess(rec, { errored: true });
  }

  /** True while its process is ended only to be started again (a restart, a new session): that exit is no crash. */
  isRestarting(agentId: string): boolean {
    return this.agents.get(agentId)?.restarting === true;
  }

  /**
   * Start a new CLI session behind the same agent (the orchestrator only): its context is empty, while its id, events,
   * totals, folder and panel stay. The new process reads Settings anew and waits: the next message is the first its
   * session gets, never the agent's goal. Only an idle agent; otherwise refused, and the caller tries again later. If
   * the new session cannot start, the old one is resumed and the answer says so.
   */
  async renewSession(agentId: string): Promise<RenewResult> {
    const rec = this.require(agentId);
    const refused = this.renewRefusal(rec);
    if (refused) return refused;
    // In line with mode changes: one under way ends first, one that comes meanwhile applies to the new process.
    const run = (rec.modeChain ?? Promise.resolve()).then(() => this.renewRefusal(rec) ?? this.renew(rec));
    rec.modeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private renewRefusal(rec: AgentRecord): Extract<RenewResult, { renewed: false }> | undefined {
    const no = (reason: RenewRefusal, message: string) => ({ renewed: false as const, reason, message });
    const s = rec.reducer.summary;
    if (rec.spec.kind !== 'orchestrator') return no('not-orchestrator', 'Only the orchestrator gets a new session.');
    if (this.closed || rec.leaving || this.agents.get(rec.id) !== rec) return no('ended', 'The agent is going away.');
    if (s.status === 'stopped' || s.resumeBlocked) return no('stopped', 'The agent is stopped.');
    if (s.status === 'paused') return no('paused', 'The agent is paused.');
    if (rec.launching || rec.restarting || s.status === 'starting' || s.status === 'queued') return no('launching', 'Its CLI is starting.');
    if (rec.pendingPermissions.size || s.status === 'needs-permission') return no('permission', 'A permission prompt is open.');
    // Ending the process would end them, and nobody would hear their report.
    // Claude Code lists its tasks itself; for Codex and Antigravity the tracker knows the subagents still out.
    const { running, needsYou } = rec.reducer.tracker.counts();
    const subagents = isRpcProvider(providerOf(rec.spec)) && !ACTIVE.has(s.status) ? running + needsYou : 0;
    if (rec.handle?.alive && ((s.backgroundTasks ?? 0) > 0 || rec.reducer.background.running() > 0 || subagents > 0)) return no('background', 'A background subagent or command is still running.');
    // A message on its way is a turn about to start.
    if (ACTIVE.has(s.status) || rec.waking || rec.held.length || rec.handle?.hasHeld?.()) return no('running', 'A turn is running.');
    if (!RENEWABLE.has(s.status) || !rec.started) return no('not-idle', `The agent is not idle (${s.status}).`);
    return undefined;
  }

  private async renew(rec: AgentRecord): Promise<RenewResult> {
    const previousSessionId = rec.sessionId;
    let settle!: (up: boolean) => void;
    const up = new Promise<boolean>((r) => (settle = r));
    const renewal: Renewal = { sessionId: randomUUID(), up, settle };
    // `launching` holds messages and any other launch until this is over; `restarting`: its exit is no crash.
    rec.launching = true;
    rec.restarting = true;
    rec.renewal = renewal;
    rec.idleStatus = rec.reducer.summary.status;
    // Stop, Remove and Archive bump the token: whatever happens next, the old session is kept.
    let token = rec.launchToken;
    let over = false;
    const ended = () => this.launchAbandoned(rec, token);
    const refuse = (reason: RenewRefusal, message: string): RenewResult => ({ renewed: false, reason, message });
    try {
      await this.endProcess(rec);
      if (ended()) return refuse('ended', 'The agent was stopped while its session was renewed.');
      if (rec.handle?.alive) return refuse('start-failed', 'Its CLI process did not end, so it keeps its session.');
      token++;
      await this.launch(rec, false);
      const handle = renewal.handle;
      // Codex and Antigravity: up once they report the session. Claude Code reports it with its first turn only.
      if (handle && !isRpcProvider(providerOf(rec.spec))) void (handle.cameUp?.() ?? Promise.resolve(handle.alive)).then(settle, () => settle(handle.alive));
      const started = handle !== undefined && (await up);
      if (started && this.agents.get(rec.id) === rec) {
        const sessionId = isRpcProvider(providerOf(rec.spec)) ? rec.sessionId : renewal.sessionId;
        rec.sessionId = sessionId;
        this.emitDraft(rec, { type: 'session-renewed', sessionId, previousSessionId });
        return { renewed: true, sessionId };
      }
      if (ended()) return refuse('ended', 'The agent was stopped while its session was renewed.');
      await this.endProcess(rec);
      const why = renewal.error ?? handle?.stderrTail().at(-1) ?? 'its CLI exited';
      this.deps.log?.('the new session could not start; resuming the old one', why);
      if (ended()) return refuse('ended', 'The agent was stopped while its session was renewed.');
      // From here on it is an ordinary launch of the old session: a crash of it is one, and a failure shows.
      rec.renewal = undefined;
      rec.restarting = false;
      // Paused meanwhile: Resume starts it.
      if (rec.reducer.summary.status !== 'paused') {
        over = true; // launch() ends it itself
        await this.launch(rec, true);
      }
      return refuse('start-failed', `The new session could not start: ${why}`);
    } finally {
      if (!over) {
        rec.renewal = undefined;
        rec.restarting = false;
        this.launchOver(rec);
        // The new process went away again at once: what was held starts it, as a message to any idle agent does.
        if (rec.held.length && !rec.launching && !rec.handle?.alive && !this.closed && !rec.leaving && this.agents.get(rec.id) === rec && RENEWABLE.has(rec.reducer.summary.status)) this.enqueueResume(rec);
      }
    }
  }

  /**
   * An event of a process that opens a new session: its errors are the renewal's answer to its caller, not the agent's
   * state (the old session goes on), so they are kept in the log only.
   */
  private renewalEvent(renewal: Renewal, e: AgentEvent): AgentEvent {
    if (e.type !== 'error' && e.type !== 'rate-limit') return e;
    renewal.error ??= e.message;
    return { agentId: e.agentId, seq: e.seq, ts: e.ts, type: 'stderr', text: `[oide] The new session could not start: ${e.message}` };
  }

  private takeMode(rec: AgentRecord, mode: PermissionMode): void {
    rec.spec = { ...rec.spec, mode };
    if (rec.reducer.summary.mode !== mode) this.emitDraft(rec, { type: 'mode-changed', mode });
  }

  /** End an idle process and resume its session in a new one; messages sent meanwhile go to the new one. */
  private async restartProcess(rec: AgentRecord, opts: { errored?: boolean } = {}): Promise<void> {
    // `errored`: it goes back to what its last turn left, not to `error`; that turn is over, so nothing is interrupted
    // (the CLI would write an interrupt of the user's into the session).
    rec.idleStatus = opts.errored ? undefined : rec.reducer.summary.status;
    rec.restarting = true;
    await this.endProcess(rec, !opts.errored);
    rec.restarting = false;
    // Stopped, archived, removed or quit meanwhile: it stays down.
    if (this.closed || rec.leaving || this.agents.get(rec.id) !== rec || rec.reducer.summary.status === 'stopped') return;
    this.enqueueResume(rec);
  }

  /** End an agent's process so that another can start. Never throws. */
  private async endProcess(rec: AgentRecord, interrupt = true): Promise<void> {
    if (!rec.handle) return;
    try {
      const drained = rec.consuming;
      await this.killProcess(rec, interrupt);
      // Its exit is taken in before the new process starts (bounded: a process that will not end must not hold it).
      await Promise.race([drained, new Promise((r) => setTimeout(r, 5000).unref())]);
    } catch (err) {
      this.deps.log?.('ending the process for a restart failed', (err as Error).message);
    }
  }

  private async killProcess(rec: AgentRecord, interrupt = true): Promise<void> {
    const h = rec.handle;
    if (!h?.alive) return;
    if (interrupt) await h.interrupt();
    await h.dispose();
  }

  /** Stop: interrupt the turn and end the process. The session stays resumable. */
  async stop(agentId: string): Promise<void> {
    const rec = this.require(agentId);
    this.dropFromQueue(agentId);
    rec.launchToken++; // a launch in progress stops at its next step
    this.takeHeld(rec);
    this.emitDraft(rec, { type: 'status', status: 'stopped' });
    for (const [id] of rec.pendingPermissions) this.deps.broker.answer(id, { requestId: id, behavior: 'deny', message: 'Stopped by user' });
    await this.killProcess(rec);
    void this.pump();
  }

  /** Pause: interrupt the current turn and hold new messages until resume(). */
  async pause(agentId: string): Promise<void> {
    const rec = this.require(agentId);
    const status = rec.reducer.summary.status;
    if (status === 'queued') {
      this.dropFromQueue(agentId);
      rec.idleStatus = 'queued';
      this.emitDraft(rec, { type: 'status', status: 'paused' });
      return;
    }
    const wasActive = ACTIVE.has(status);
    rec.idleStatus = wasActive ? undefined : status;
    this.emitDraft(rec, { type: 'status', status: 'paused' });
    // The interrupt drops the turn's tool calls; then their prompts must not stay answerable (a late
    // Allow of oIDE's own agents_start prompt would still start an agent, ADR 0027). Interrupt first,
    // so the CLI does not take the denial as a tool result and carry on.
    if (wasActive && rec.handle?.alive) await rec.handle.interrupt();
    if (wasActive) for (const [id] of rec.pendingPermissions) this.deps.broker.answer(id, { requestId: id, behavior: 'deny', message: 'Paused by the user' });
    void this.pump();
  }

  /**
   * Resume a paused agent, or respawn a stopped / crashed / restored one with `--resume <sessionId>`.
   * `byPerson`: the person clicked Resume. Only then does an agent its plan limit stopped go on: that takes a new turn,
   * so it gets a message, like any other under Max running. oIDE itself never does that (hard rule 6).
   */
  async resume(agentId: string, opts: { byPerson?: boolean } = {}): Promise<void> {
    const rec = this.require(agentId);
    const status = rec.reducer.summary.status;
    // A message that already waits for it (a second click, one the person wrote) starts the turn below.
    if (opts.byPerson && status === 'rate-limited' && !rec.held.length && !rec.waking && !rec.handle?.hasHeld?.()) return this.send(agentId, { kind: 'oide-notice', notice: 'resume' });
    if (status === 'paused' && rec.idleStatus === 'queued') {
      if (this.startUnqueued(rec, rec.started)) return;
      this.emitDraft(rec, { type: 'status', status: 'queued' });
      this.queue.push({ id: rec.id, resume: rec.started });
      void this.pump();
      return;
    }
    if (rec.handle?.alive) {
      // Messages sent while paused: back to idle first, then they go out once a running slot is free.
      if (status === 'paused') this.emitDraft(rec, { type: 'status', status: idleStatusOf(rec), detail: 'resume' });
      // An ACP agent paused while starting still holds its goal in the driver: it goes out the same way.
      if (rec.held.length || rec.handle.hasHeld?.()) void this.wake(rec);
      return;
    }
    if (ACTIVE.has(status) || status === 'queued') return;
    if (rec.reducer.summary.resumeBlocked) throw new LaunchError(rec.reducer.summary.resumeBlocked);
    // Nothing to send on resume: it goes back to what its last turn left, a submitted review, a question or neither.
    rec.idleStatus = status === 'paused' || status === 'stopped' || status === 'error' || status === 'done' ? undefined : status;
    this.enqueueResume(rec);
  }

  /** Diff counts from the worktree (`git diff --numstat`), refreshed by main after edits. */
  setDiff(agentId: string, diff: AgentSummary['diff']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.diff;
    if (cur && diff && cur.files === diff.files && cur.additions === diff.additions && cur.deletions === diff.deletions) return;
    if (diff) rec.reducer.summary.diff = diff;
    else delete rec.reducer.summary.diff;
    this.publishSummary(rec);
  }

  /** What the agent asked the Vault for and waits for (`AgentSummary.vaultWait`); undefined: nothing any more. */
  setVaultWait(agentId: string, wait: AgentSummary['vaultWait']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    rec.askWait = wait;
    this.showVaultWait(rec);
  }

  private showVaultWait(rec: AgentRecord): void {
    const { askWait, keyWait } = rec;
    const prevStatus = rec.reducer.summary.status;
    const wait = keyWait ? { ...keyWait, ...askWait, locked: true } : askWait;
    if (!rec.reducer.setVaultWait(wait, Date.now())) return;
    this.publishSummary(rec);
    this.afterStatus(rec, prevStatus);
  }

  /** The branch's pull request (main's gh lookups); publishes only on a change. */
  setPr(agentId: string, pr: AgentSummary['pr']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.pr;
    // "Opened by oIDE after verification" stays with the PR: later lookups (the watcher, gh) do not know it.
    if (pr && !pr.openedBy && cur?.openedBy && cur.number === pr.number && cur.url === pr.url) pr = { ...pr, openedBy: cur.openedBy };
    // So does "oIDE asked GitHub to merge this", while auto-merge stays on for the same PR.
    if (pr?.autoMerge?.on && !pr.autoMerge.byOide && cur?.autoMerge?.byOide && cur.autoMerge.on && cur.number === pr.number && cur.url === pr.url) pr = { ...pr, autoMerge: { ...pr.autoMerge, byOide: true } };
    const sameChecks =
      cur?.checks?.state === pr?.checks?.state &&
      cur?.checks?.total === pr?.checks?.total &&
      cur?.checks?.completed === pr?.checks?.completed &&
      cur?.checks?.failed === pr?.checks?.failed &&
      JSON.stringify(cur?.checks?.failing ?? []) === JSON.stringify(pr?.checks?.failing ?? []);
    const same = cur?.number === pr?.number && cur?.state === pr?.state && cur?.url === pr?.url && cur?.mergeCommit === pr?.mergeCommit && cur?.openedBy === pr?.openedBy;
    const sameMerge =
      cur?.mergeable === pr?.mergeable &&
      cur?.headSha === pr?.headSha &&
      cur?.baseBranch === pr?.baseBranch &&
      cur?.autoMerge?.on === pr?.autoMerge?.on &&
      cur?.autoMerge?.method === pr?.autoMerge?.method &&
      cur?.autoMerge?.byOide === pr?.autoMerge?.byOide;
    if (same && sameChecks && sameMerge) return;
    if (pr) rec.reducer.summary.pr = pr;
    else delete rec.reducer.summary.pr;
    this.publishSummary(rec);
  }

  /** It pushed its work to another branch's pull request (main's lookups, GitService.notePushedTo); publishes only on a change. */
  setPushedTo(agentId: string, info: AgentSummary['pushedTo']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.pushedTo;
    if (!info && !cur) return;
    if (info && cur && cur.remote === info.remote && cur.branch === info.branch && cur.pr?.number === info.pr?.number && cur.pr?.state === info.pr?.state && cur.pr?.url === info.pr?.url) return;
    if (info) rec.reducer.summary.pushedTo = info;
    else delete rec.reducer.summary.pushedTo;
    this.publishSummary(rec);
  }

  /** "Resolving merge conflicts" (main sets it after sending the conflicts; the reducer clears it on submit_for_review). */
  setMergeConflict(agentId: string, info: AgentSummary['mergeConflict']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    if (!info && !rec.reducer.summary.mergeConflict) return;
    if (info) rec.reducer.summary.mergeConflict = info;
    else delete rec.reducer.summary.mergeConflict;
    this.publishSummary(rec);
  }

  /** "Conflicts with main" (keep branches current, ADR 0038): main sets and clears it; the reducer clears it on submit_for_review. */
  setBaseConflict(agentId: string, info: AgentSummary['baseConflict']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.baseConflict;
    if (!info && !cur) return;
    if (info && cur && cur.targetSha === info.targetSha && cur.target === info.target && JSON.stringify(cur.files) === JSON.stringify(info.files)) return;
    if (info) rec.reducer.summary.baseConflict = info;
    else delete rec.reducer.summary.baseConflict;
    this.publishSummary(rec);
  }

  /** "Resolved by oIDE: kept both sides" (ADR 0038, add/add conflicts): main sets it after such a merge; the next one replaces it. */
  setKeptBoth(agentId: string, info: AgentSummary['keptBoth']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    if (!info && !rec.reducer.summary.keptBoth) return;
    if (info) rec.reducer.summary.keptBoth = info;
    else delete rec.reducer.summary.keptBoth;
    this.publishSummary(rec);
  }

  /** Paths that always need a person (ADR 0035): main sets it for each submit_for_review. */
  setNeedsPerson(agentId: string, info: AgentSummary['needsPerson']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.needsPerson;
    if (JSON.stringify(cur) === JSON.stringify(info)) return;
    if (info) rec.reducer.summary.needsPerson = info;
    else delete rec.reducer.summary.needsPerson;
    this.publishSummary(rec);
  }

  /** "Fixing CI" / "Fixing PR conflicts" (main sets and clears it: PR auto-fix in the git service). */
  setPrFix(agentId: string, fix: AgentSummary['prFix']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    if (!fix && !rec.reducer.summary.prFix) return;
    if (fix) rec.reducer.summary.prFix = fix;
    else delete rec.reducer.summary.prFix;
    this.publishSummary(rec);
  }

  /** Its PR conflicts but PR auto-fix could not send the conflicts (main sets and clears it). Publishes only on a change. */
  setPrFixHeld(agentId: string, held: AgentSummary['prFixHeld']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.prFixHeld;
    if (!held && !cur) return;
    if (held && cur && cur.pr === held.pr && cur.headSha === held.headSha && cur.reason === held.reason && cur.base === held.base) return;
    if (held) rec.reducer.summary.prFixHeld = held;
    else delete rec.reducer.summary.prFixHeld;
    this.publishSummary(rec);
  }

  /** Why oIDE stopped it: the person closed or deleted its card (main, `agents.stopForCard`). Cleared on resume or a message. */
  setStoppedFor(agentId: string, info: AgentSummary['stoppedFor']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    if (!info && !rec.reducer.summary.stoppedFor) return;
    if (info) rec.reducer.summary.stoppedFor = info;
    else delete rec.reducer.summary.stoppedFor;
    this.publishSummary(rec);
  }

  /** Its card changed since it last received it (main's CardChangeService). Publishes only on a change. */
  setCardChange(agentId: string, change: AgentSummary['cardChange']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.cardChange;
    if (!change && !cur) return;
    if (change && cur && JSON.stringify(change) === JSON.stringify(cur)) return;
    if (change) rec.reducer.summary.cardChange = change;
    else delete rec.reducer.summary.cardChange;
    this.publishSummary(rec);
  }

  /** Its budget per card (main's CardBudgetService, ADR 0039): spend, limits, over. Publishes only on a change. */
  setBudget(agentId: string, budget: AgentSummary['budget']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.budget;
    if (!budget && !cur) return;
    if (budget && cur && JSON.stringify(budget) === JSON.stringify(cur)) return;
    if (budget) rec.reducer.summary.budget = budget;
    else delete rec.reducer.summary.budget;
    this.publishSummary(rec);
  }

  /** "Checks oIDE ran" (main's ChecksService sets it while it runs the project's checks, ADR 0033). */
  setChecksRun(agentId: string, run: AgentSummary['checksRun']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    if (!run && !rec.reducer.summary.checksRun) return;
    if (run) rec.reducer.summary.checksRun = run;
    else delete rec.reducer.summary.checksRun;
    this.publishSummary(rec);
  }

  /**
   * A video export session's state (ADR 0052): the design, the options and the takes saved so far. Set by
   * main's video export service on a video-export agent only (ignored for any other). Publishes (and so
   * persists) only on a change; it then survives a restart and an archive/unarchive with the summary.
   */
  setVideoExport(agentId: string, state: VideoExportState): void {
    const rec = this.agents.get(agentId);
    if (!rec || rec.spec.purpose !== 'video-export') return;
    const cur = rec.reducer.summary.videoExport;
    if (cur && JSON.stringify(cur) === JSON.stringify(state)) return;
    rec.reducer.summary.videoExport = state;
    this.publishSummary(rec);
  }

  /**
   * The latest independent review of this agent's work (ADR 0034): set by main's reviewer service,
   * like setPrFix. Publishes only on a change.
   */
  setReviewVerdict(agentId: string, verdict: AgentSummary['reviewVerdict']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.reviewVerdict;
    if (!verdict && !cur) return;
    if (verdict && cur && JSON.stringify(verdict) === JSON.stringify(cur)) return;
    if (verdict) rec.reducer.summary.reviewVerdict = verdict;
    else delete rec.reducer.summary.reviewVerdict;
    this.publishSummary(rec);
  }

  /**
   * The verification gate on this agent (ADR 0036): set by main's VerificationService, like setPrFix.
   * Publishes only on a change.
   */
  setVerification(agentId: string, v: AgentSummary['verification']): void {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const cur = rec.reducer.summary.verification;
    if (!v && !cur) return;
    if (v && cur && JSON.stringify(v) === JSON.stringify(cur)) return;
    if (v) rec.reducer.summary.verification = v;
    else delete rec.reducer.summary.verification;
    this.publishSummary(rec);
  }

  /** Stop one subagent (open question 9): deny its next tool call with a stop message. */
  stopSubagent(agentId: string, subagentId: string): boolean {
    const rec = this.require(agentId);
    if (!rec.reducer.tracker.requestStop(subagentId)) return false;
    for (const [id, req] of rec.pendingPermissions) {
      if (req.subagentId === subagentId) this.deps.broker.answer(id, { requestId: id, behavior: 'deny', message: 'Stopped by the user. Do not continue; report back to the lead agent now.' });
    }
    return true;
  }

  /**
   * Stop one command the agent left running in the background, never the agent (ADR 0054): through its CLI
   * (Claude Code `stop_task`, Codex `thread/backgroundTerminals/terminate`) or, for agy, by ending that command's
   * process tree under the agent's own CLI process. Undefined (not found) for an unknown or finished command, or an
   * agent with no live process. The entry is marked `stopRequested` at once and becomes `stopped` when the CLI
   * reports the end; if it has not ended within `waitMs` (default 5 s) the outcome is `failed` and it stays running.
   */
  async stopBackgroundCommand(agentId: string, commandId: string, opts: { waitMs?: number } = {}): Promise<BackgroundStopReport | undefined> {
    const rec = this.require(agentId);
    const tracker = rec.reducer.background;
    const cmd = tracker.get(commandId);
    const handle = rec.handle;
    if (!cmd || cmd.status !== 'running' || !handle?.alive) return undefined;
    const provider = providerOf(rec.spec);
    const report = (outcome: BackgroundStopOutcome, c: BackgroundCommandInfo, message?: string): BackgroundStopReport => ({
      outcome,
      provider,
      ranForMs: Math.max(0, Math.round((c.endedAt ?? Date.now()) - c.startedAt)),
      ...(message ? { message } : {}),
    });
    if (!handle.stopBackgroundCommand) return report('failed', cmd, `${provider === 'claude' ? 'The Claude Code CLI' : CLI_NAMES[provider]} cannot stop one background command. Stop the agent instead.`);
    const fail = (message: string): BackgroundStopReport => {
      const c = tracker.clearStop(commandId) ?? cmd;
      this.syncCommands(rec);
      return report('failed', c, message);
    };
    tracker.requestStop(commandId);
    this.syncCommands(rec);
    this.recordNotice(agentId, `You stopped ${cmd.command.length > 120 ? `${cmd.command.slice(0, 119)}…` : cmd.command}`, `You stopped the background command: ${cmd.command}`);
    const ended = this.waitForCommandEnd(rec, commandId, opts.waitMs ?? BACKGROUND_STOP_WAIT_MS);
    let sent: 'sent' | 'ended';
    try {
      sent = await handle.stopBackgroundCommand(cmd);
    } catch (err) {
      ended.cancel();
      return fail((err as Error).message || 'The CLI did not stop the command.');
    }
    const after = await ended.promise;
    if (!after) {
      if (sent === 'ended') return report('already_ended', tracker.get(commandId) ?? cmd);
      return fail(`The command was still running ${Math.round((opts.waitMs ?? BACKGROUND_STOP_WAIT_MS) / 1000)} seconds after the stop.`);
    }
    if (after.status !== 'stopped' || sent === 'ended') return report('already_ended', after);
    // Claude Code tells the agent itself at its next turn ("stopped by the user or by the app connected to this session").
    if (provider !== 'claude') {
      rec.stopNotes ??= [];
      if (rec.stopNotes.length < RIDERS_MAX) rec.stopNotes.push(`[Sent by oIDE] The user stopped the background command ${cmd.command}. Do not start it again unless asked.`);
    }
    return report('stopped', after);
  }

  /** The summary's list of background commands, after the tracker changed outside an event. */
  private syncCommands(rec: AgentRecord): void {
    rec.reducer.summary.backgroundCommands = rec.reducer.background.list();
    rec.reducer.summary.updatedAt = Date.now();
    this.publishSummary(rec);
  }

  /** Resolves with the command once it is no longer running, or undefined after `ms`. */
  private waitForCommandEnd(rec: AgentRecord, id: string, ms: number): { promise: Promise<BackgroundCommandInfo | undefined>; cancel: () => void } {
    let done!: (c: BackgroundCommandInfo | undefined) => void;
    const promise = new Promise<BackgroundCommandInfo | undefined>((r) => (done = r));
    const waits = (rec.commandWaits ??= new Map());
    const list = waits.get(id) ?? [];
    waits.set(id, list);
    const settle = (c: BackgroundCommandInfo | undefined): void => {
      clearTimeout(timer);
      const i = list.indexOf(onEnd);
      if (i >= 0) list.splice(i, 1);
      if (!list.length && waits.get(id) === list) waits.delete(id);
      done(c);
    };
    const onEnd = (c: BackgroundCommandInfo): void => settle(c);
    list.push(onEnd);
    const timer = setTimeout(() => settle(undefined), ms);
    return { promise, cancel: () => settle(undefined) };
  }

  private settleCommandWaits(rec: AgentRecord): void {
    for (const [id, list] of [...rec.commandWaits!]) {
      const c = rec.reducer.background.get(id);
      if (!c || c.status === 'running') continue;
      for (const f of [...list]) f(c);
    }
  }

  async remove(agentId: string, opts: { deleteWorktree?: boolean } = {}): Promise<void> {
    const rec = this.require(agentId);
    this.dropFromQueue(agentId);
    // A launch in progress (worktree, .oide/setup, a CLI starting) ends first: no process may work in the
    // folder deleted below, which held it open on Windows and left it behind.
    await this.endLaunch(rec, opts.deleteWorktree === true);
    await this.killProcess(rec);
    await this.deps.broker.unregisterAgent(agentId).catch((err) => this.deps.log?.('unregister failed', err));
    if (opts.deleteWorktree && rec.worktree && this.deps.worktrees.remove) {
      try {
        await this.deps.worktrees.remove({ agentId, path: rec.worktree.path, projectId: rec.spec.projectId, ...(rec.worktree.branch ? { branch: rec.worktree.branch } : {}) });
      } catch (err) {
        // Not removed after all: it stays, and Resume may launch it again.
        rec.leaving = false;
        throw err;
      }
    }
    this.agents.delete(agentId);
    await this.deps.sink.removeAgent?.(agentId);
    this.fire('removed', agentId);
    void this.pump();
  }

  /**
   * Move an agent to the Archived view: end its process (pending prompts are denied), optionally
   * delete its worktree, stamp `summary.archived` and save it. The agent leaves the supervisor, so
   * it no longer counts toward Max running or any Wall counter; its row, summary and events stay.
   */
  async archive(agentId: string, opts: ArchiveOptions): Promise<AgentSummary> {
    const rec = this.require(agentId);
    this.dropFromQueue(agentId);
    this.takeHeld(rec);
    for (const [id] of rec.pendingPermissions) this.deps.broker.answer(id, { requestId: id, behavior: 'deny', message: 'The agent was archived' });
    const status = rec.reducer.summary.status;
    if (ACTIVE.has(status) || status === 'queued' || status === 'paused') this.emitDraft(rec, { type: 'status', status: 'stopped' });
    // As remove(): a launch in progress ends before the worktree is deleted.
    await this.endLaunch(rec, opts.deleteWorktree === true);
    await this.killProcess(rec);
    await this.deps.broker.unregisterAgent(agentId).catch((err) => this.deps.log?.('unregister failed', err));
    let worktreeRemoved = false;
    if (opts.deleteWorktree && rec.worktree && this.deps.worktrees.remove) {
      try {
        const r = await this.deps.worktrees.remove({ agentId, path: rec.worktree.path, projectId: rec.spec.projectId, ...(rec.worktree.branch ? { branch: rec.worktree.branch } : {}) });
        worktreeRemoved = r !== false;
        // The folder is the next agent's now: nothing may read or delete it through this one.
        if (r === 'recycled') delete rec.reducer.summary.worktreePath;
      } catch (err) {
        // Archive anyway, with `worktreeRemoved: false`: the folder stays (it is not an orphan). The app stamped the
        // delete before this started (its cleanup key), so its background sweep tries again.
        this.deps.log?.('worktree removal failed while archiving', err);
      }
    }
    const now = Date.now();
    const s = rec.reducer.summary;
    delete s.pendingPermission;
    delete s.vaultWait;
    delete s.interrupted;
    settleSaved(s);
    s.archived = { at: now, reason: opts.reason, ...(opts.mergeCommit ? { mergeCommit: opts.mergeCommit } : {}), worktreeRemoved };
    if (worktreeRemoved) s.resumeBlocked = WORKTREE_GONE;
    s.updatedAt = now;
    try {
      const p = this.deps.sink.saveSummary?.(s, rec.spec);
      if (p && typeof (p as Promise<void>).catch === 'function') await (p as Promise<void>);
    } catch (err) {
      this.deps.log?.('saveSummary failed while archiving', err);
    }
    this.agents.delete(agentId);
    this.fire('archived', { ...s });
    void this.pump();
    return { ...s };
  }

  /**
   * Bring an archived agent back to the Wall (stopped; Resume respawns with `--resume`, or starts one that never
   * started with its goal). Pass
   * `resumeBlocked` when its session cannot be resumed (the worktree is gone).
   */
  unarchive(entry: RestoreEntry & { resumeBlocked?: string }): AgentSummary {
    const existing = this.agents.get(entry.summary.id);
    if (existing) return existing.reducer.summary;
    const s: AgentSummary = { ...entry.summary };
    delete s.archived;
    delete s.pendingPermission;
    delete s.vaultWait;
    delete s.interrupted;
    if (ACTIVE.has(s.status) || s.status === 'queued' || s.status === 'paused') s.status = 'stopped';
    settleSaved(s);
    if (entry.resumeBlocked) s.resumeBlocked = entry.resumeBlocked;
    else delete s.resumeBlocked;
    s.updatedAt = Date.now();
    const parsed = specFromSaved(entry.spec, s);
    s.workIn = parsed.workIn;
    const rec = this.newRecord(parsed, s, (entry.lastSeq ?? -1) + 1, hasStarted(s));
    if (entry.firstAttachments?.length) rec.firstAttachments = [...entry.firstAttachments];
    this.agents.set(rec.id, rec);
    this.publishSummary(rec);
    return rec.reducer.summary;
  }

  /**
   * Settings › Agents › Max running changed: start queued agents up to the new limit at once instead
   * of waiting for a running one to finish. A lower limit stops nothing; it only holds back new starts.
   */
  limitsChanged(): void {
    void this.pump();
  }

  private dropFromQueue(agentId: string): void {
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i]!.id === agentId) this.queue.splice(i, 1);
    const rec = this.agents.get(agentId);
    if (rec) {
      this.setKeyWait(rec, undefined);
      rec.needsKey = false;
    }
  }

  // ------------------------------------------------------------------ restart

  /**
   * Register agents persisted before an app restart. Live statuses become `stopped` (their process is
   * gone; Resume respawns with `--resume <sessionId>`, or starts one that never started with its goal); queued agents go
   * back into the queue, and one that had worked before goes on with its session. Messages that were held go out at the
   * agent's next start.
   */
  restore(entries: RestoreEntry[]): AgentSummary[] {
    const now = Date.now();
    for (const { spec, summary, lastSeq, interruption, held, firstAttachments } of entries) {
      if (this.agents.has(summary.id) || summary.archived) continue;
      const wasQueued = summary.status === 'queued';
      const started = hasStarted(summary);
      const s: AgentSummary = { ...summary };
      delete s.pendingPermission;
      // Its call ended with the last run, and every start finds the Vault locked. Main says when it need not wait any more.
      const { vaultWait } = s;
      const askWait = vaultWait && !(startsAfterUnlock(vaultWait) && !vaultWait.noAnswer) ? { since: vaultWait.since, locked: true, ...(vaultWait.requestId ? { requestId: vaultWait.requestId } : {}), noAnswer: true as const } : undefined;
      // The queue looks again whether what it needs is there.
      const { since, modelKey, mcpTokens } = vaultWait ?? {};
      const keyWait = wasQueued && since !== undefined && startsAfterUnlock(vaultWait) ? { since, ...(modelKey ? { modelKey } : {}), ...(mcpTokens ? { mcpTokens } : {}) } : undefined;
      if (keyWait) s.vaultWait = { ...keyWait, ...askWait, locked: true };
      else if (askWait) s.vaultWait = askWait;
      else delete s.vaultWait;
      // It was working when oIDE went away (a live status, or the caller knows it was): "Interrupted"
      // on the Wall until it runs again. A clean quit already saved these as stopped.
      if (ACTIVE.has(s.status) || interruption) s.interrupted = { at: now, reason: interruption ?? 'restart' };
      if (ACTIVE.has(s.status) || s.status === 'paused') s.status = 'stopped';
      settleSaved(s);
      // Saved before the spec followed the CLI's own mode changes: the summary's mode is the real one.
      const parsed = specFromSaved(spec, s);
      s.workIn = parsed.workIn;
      const rec = this.newRecord(parsed, s, (lastSeq ?? -1) + 1, started);
      if (held) rec.held = [...held];
      if (firstAttachments?.length) rec.firstAttachments = [...firstAttachments];
      if (askWait) rec.askWait = askWait;
      if (keyWait) Object.assign(rec, { keyWait, needsKey: keyWait.modelKey === true });
      this.agents.set(rec.id, rec);
      if (wasQueued) this.queue.push({ id: rec.id, resume: started });
    }
    void this.pump();
    return this.list();
  }

  /** Stop every process (app quit). Pending prompts are denied by the broker's own shutdown. */
  async shutdown(): Promise<void> {
    this.closed = true;
    this.queue.length = 0;
    await Promise.all(
      [...this.agents.values()].map(async (rec) => {
        if (rec.handle?.alive) {
          if (ACTIVE.has(rec.reducer.summary.status)) this.emitDraft(rec, { type: 'status', status: 'stopped' });
          await rec.handle.dispose();
        }
      }),
    );
  }
}
