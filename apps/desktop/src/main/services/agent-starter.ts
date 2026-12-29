import { AGENT_START_LIMITS, AGY_DEFAULT_MODEL, CODEX_DEFAULT_MODEL, cleanAgentTitle, NEEDS_YOU, type AgentProvider, type AgentSpec, type AgentSpecInput, type AgentStatus, type AgentSummary, type ArtifactKind, type ModelStrategy, type PermissionMode, type Settings, type TelemetryEventName, type TelemetryEventProps } from '@oide/protocol';
import type { AgentsBackend, AgentsListing, AgentsListRequest, ArtifactContext, StartAgentRequest, StartApproval, StartedAgentInfo } from '@oide/mcp-server';
import { runningCommands } from './orchestrator-agents.js';

/**
 * Agents starting agents (ADR 0027): main's side of `mcp__oide__agents_start` and `agents_list`.
 * A started agent is an ordinary oIDE agent (the user's own `claude` CLI, its own worktree, queued
 * behind Max running, asking the user for permissions). The MCP server asks the user before every
 * start (after `check`), whatever the caller's mode. The rules, all checked here:
 * - Settings › Agents › "Agents can start agents" is on (read on every call, so off is off at once).
 * - One level: an agent started by an agent cannot start agents (no chains, no fork bombs). Nor can
 *   a retrieval agent.
 * - The caller's own project only (its trust rules and settings apply to the new agent).
 * - At most AGENT_START_LIMITS.live of its agents on the Wall or starting at once.
 * - Never more permissive than the caller's current mode, and never Bypass.
 * - The caller's Claude Code account (the same plan and Max running pool, ADR 0024).
 * - A card link only on a board the caller may see (and, for an artifact agent, its own board).
 * The orchestrator (ADR 0059: parity with the person, no caller limits) is the exception: the setting and the live
 * limit do not apply, its mode cap is Auto whatever its own mode, and `agents_list` shows every live agent (those that need
 * the person first, then the working ones; idle ones are counted unless it asks for them). It belongs to no project, so
 * its agents start in the card's board's project, else the most recently opened one. What it
 * starts is still an ordinary agent: never Bypass, one level, queued behind Max running.
 */

/** Permission modes from least to most permissive (plan runs nothing until the user approves). */
const MODE_RANK: Record<PermissionMode, number> = { plan: 0, default: 1, acceptEdits: 2, auto: 3, bypassPermissions: 4 };

/** Why a start was refused, for telemetry (the message goes to the agent). */
export type StartRefusal = 'off' | 'nested' | 'limit' | 'refused';

/** What main resolved for a request: shown to the user in the prompt, then started. */
export interface StartPlan {
  title: string;
  autoTitle: boolean;
  mode: PermissionMode;
  baseRef?: string;
  projectId: string;
}

export class AgentStartError extends Error {
  constructor(
    message: string,
    readonly reason: StartRefusal,
  ) {
    super(message);
    this.name = 'AgentStartError';
  }
}

export interface AgentStarterDeps {
  settings(): Pick<Settings, 'agents'>;
  /** A live agent (the Wall). */
  agent(id: string): AgentSummary | undefined;
  /** A live agent's spec. */
  spec(id: string): AgentSpec | undefined;
  /** Live agents (the Wall). */
  agents(): AgentSummary[];
  spawn(spec: AgentSpecInput): Promise<AgentSummary[]>;
  hasProject(projectId: string): boolean;
  /** Where the orchestrator, which has no project, starts an agent: the board's open project, else the last opened one. */
  orchestratorProject(boardId?: string): string | undefined;
  /** What Spawn would use for this project and agent CLI: the default permission mode and model strategy. */
  defaults(projectId: string, provider?: AgentProvider): Promise<{ mode: PermissionMode; strategy: ModelStrategy }>;
  /** The models agy lists (`agy models`), to refuse a model an Antigravity agent names that agy does not offer. */
  agyModels?(): readonly string[] | undefined;
  /** The models Codex lists (`codex debug models`), to refuse a model a Codex agent names that Codex does not offer. */
  codexModels?(): readonly string[] | undefined;
  /** A bare model alias the agent named, pinned like Spawn does (Settings › Models › Model versions). */
  pinModel?(projectId: string, model: string): Promise<string>;
  /** The technique ids Spawn preselects for this project (`enabledByDefault`), in Settings order. */
  defaultTechniques?(projectId: string): Promise<string[]>;
  /** A retrieval agent (ADR 0014) does one job and never starts agents. */
  isRetrievalAgent?(agentId: string): boolean;
  /** The kind of an artifact (telemetry: which kind of artifact agent asked). */
  artifactKind?(id: string): ArtifactKind | undefined;
  cards?: {
    /** Throws (with a message for the agent) unless the caller may link agents to this card. */
    check(ctx: ArtifactContext, boardId: string, cardId: string): Promise<void>;
    link(ctx: ArtifactContext, boardId: string, cardId: string, agentId: string): Promise<void>;
  };
  /** The orchestrator started this agent: it hears every event of it (OrchestratorHandedOff). */
  handedOff?(agentId: string): void;
  track?: <K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>) => void;
  log?: (message: string, detail?: unknown) => void;
}

/**
 * A stand-in title from the goal's first line, cleaned like a set_title title (no control, bidi or
 * zero-width characters) and cut to 60; the agent then names the task (set_title).
 */
export function titleFromGoal(goal: string): string {
  const line = goal.split(/\r?\n/).map((l) => cleanAgentTitle(l)).find(Boolean) ?? '';
  const chars = [...line];
  return (chars.length > 60 ? `${chars.slice(0, 59).join('').trimEnd()}…` : line) || 'Agent task';
}

const cut = (s: string | undefined, n: number) => (s === undefined ? undefined : s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** How much of an agent's own words `agents_list` shows; the orchestrator, which sees every agent, reads the rest with `agent_read`. */
const INFO_CHARS = { lastMessage: 600, review: 2000 };
const ORCHESTRATOR_INFO_CHARS = { lastMessage: 200, review: 300 };

export function startedAgentInfo(a: AgentSummary, chars = INFO_CHARS): StartedAgentInfo {
  return {
    id: a.id,
    title: a.title,
    status: a.status,
    mode: a.mode,
    ...(a.branch ? { branch: a.branch } : {}),
    ...(a.lastMessage ? { lastMessage: cut(a.lastMessage, chars.lastMessage)! } : {}),
    ...(a.review ? { review: cut(a.review.summary, chars.review)! } : {}),
    ...(a.pendingPermission ? { pendingPermission: a.pendingPermission.summary } : {}),
    ...runningCommands(a),
  };
}

/** Agents at work, or waiting for their turn to work: listed after those that need the person. */
const WORKING: ReadonlySet<AgentStatus> = new Set<AgentStatus>(['queued', 'starting', 'running', 'waiting-on-job']);

/** The orchestrator's order: asks the person (0), waits for their review (1), works (2), idle (3). */
function listRank(a: AgentSummary): 0 | 1 | 2 | 3 {
  if (NEEDS_YOU.has(a.status) || a.pendingPermission) return 0;
  if (a.status === 'ready-for-review') return 1;
  return WORKING.has(a.status) ? 2 : 3;
}

export class AgentStarterService implements AgentsBackend {
  /**
   * Slots held per caller: a passed check waiting for the user's answer, or a start in progress.
   * Counted against the live limit, and taken before the first await.
   */
  private readonly held = new Map<string, number>();

  constructor(private readonly d: AgentStarterDeps) {}

  canStart(agentId: string): boolean {
    const spec = this.d.spec(agentId);
    if (spec?.kind === 'orchestrator') return true;
    // A board's planning agent plans; people approve and other agents build (kanban-boards.md › Plan with an agent).
    return this.d.settings().agents.agentsCanStartAgents !== false && !spec?.startedBy && !spec?.autopilot && !spec?.schedule && !spec?.boardPlan && !spec?.boardTriage && spec?.purpose === undefined && !this.d.isRetrievalAgent?.(agentId);
  }

  list(ctx: ArtifactContext, request: AgentsListRequest = {}): AgentsListing {
    // The orchestrator sees every live agent, as the person sees the Wall; any other agent the ones it started.
    const orchestrator = this.isOrchestrator(ctx.agentId);
    const live = this.d
      .agents()
      .filter((a) => !a.archived && (orchestrator ? a.id !== ctx.agentId : a.startedBy === ctx.agentId))
      .sort((a, b) => b.createdAt - a.createdAt);
    if (!orchestrator) return { agents: live.map((a) => startedAgentInfo(a)) };
    const { all, projectId } = request;
    const asked = live.filter((a) => !projectId || a.projectId === projectId).sort((a, b) => listRank(a) - listRank(b));
    const listed = all || projectId ? asked : asked.filter((a) => listRank(a) < 3);
    const idle = asked.length - listed.length;
    return {
      agents: listed.map((a) => ({ ...startedAgentInfo(a, ORCHESTRATOR_INFO_CHARS), projectId: a.projectId })),
      ...(idle ? { idle, short: 'idle: agents whose turn ended, paused, stopped or done, only counted. all: true lists them, projectId every agent of one project.' } : {}),
      ...(projectId && !this.d.hasProject(projectId) ? { short: 'No open project has that id.' } : {}),
    };
  }

  /**
   * Every rule, without starting anything: the MCP server calls this before it asks the user, so the
   * user is never asked for a start main would refuse. Returns what would be started.
   */
  async check(ctx: ArtifactContext, req: StartAgentRequest): Promise<StartApproval> {
    let held = false;
    try {
      const { caller, spec, projectId } = this.basics(ctx, req);
      // Synchronous up to the hold, so concurrent checks cannot all pass the limit.
      this.assertRoom(caller.id);
      this.hold(ctx.agentId);
      held = true;
      const plan = await this.resolve(ctx, req, caller, spec, projectId);
      return { title: plan.title, mode: plan.mode as StartApproval['mode'], ...(spec.kind === 'orchestrator' ? { projectId } : {}) };
    } catch (err) {
      if (held) this.unhold(ctx.agentId);
      this.trackRefusal(ctx, req, err);
      throw err;
    }
  }

  /** No start after a passed check: the user declined, or the prompt went away unanswered. */
  release(ctx: ArtifactContext, req: StartAgentRequest, outcome: 'denied' | 'abandoned'): void {
    this.unhold(ctx.agentId);
    this.d.track?.('agent_started_by_agent', { by: this.by(ctx.agentId), outcome, card: !!req.card });
  }

  /**
   * Start it. `approved` (from `check`, after the user allowed it) hands over the slot `check` held,
   * and caps the mode: the agent never starts looser than what the user saw.
   */
  async start(ctx: ArtifactContext, req: StartAgentRequest, approved?: StartApproval): Promise<StartedAgentInfo & { linkedCard?: boolean }> {
    let held = !!approved;
    try {
      // Synchronous up to the hold, so concurrent calls (e.g. parallel subagents of the same agent)
      // cannot all pass the live limit before any of them has spawned.
      const { caller, spec, projectId } = this.basics(ctx, req, approved?.projectId);
      if (!held) {
        this.assertRoom(caller.id);
        this.hold(ctx.agentId);
        held = true;
      }
      const fresh = await this.resolve(ctx, req, caller, spec, projectId);
      const plan: StartPlan = approved
        ? { ...fresh, title: approved.title, mode: MODE_RANK[fresh.mode] < MODE_RANK[approved.mode] ? fresh.mode : approved.mode }
        : fresh;
      const out = await this.spawn(ctx, req, plan);
      this.d.track?.('agent_started_by_agent', { by: this.by(ctx.agentId), outcome: 'started', mode: plan.mode, card: !!req.card });
      return out;
    } catch (err) {
      this.trackRefusal(ctx, req, err);
      throw err;
    } finally {
      if (held) this.unhold(ctx.agentId);
    }
  }

  private isOrchestrator(agentId: string): boolean {
    return this.d.spec(agentId)?.kind === 'orchestrator';
  }

  private hold(agentId: string): void {
    this.held.set(agentId, (this.held.get(agentId) ?? 0) + 1);
  }

  private unhold(agentId: string): void {
    const n = (this.held.get(agentId) ?? 1) - 1;
    if (n > 0) this.held.set(agentId, n);
    else this.held.delete(agentId);
  }

  private by(agentId: string): 'board' | 'artifact' | 'agent' {
    const artifactId = this.d.spec(agentId)?.artifactId;
    return artifactId ? (this.d.artifactKind?.(artifactId) === 'board' ? 'board' : 'artifact') : 'agent';
  }

  private trackRefusal(ctx: ArtifactContext, req: StartAgentRequest, err: unknown): void {
    this.d.track?.('agent_started_by_agent', { by: this.by(ctx.agentId), outcome: err instanceof AgentStartError ? err.reason : 'refused', card: !!req.card });
  }

  /**
   * The caller, the setting, the one-level rule and the project the new agent works in (synchronous). `chosen`: the one
   * resolved for the orchestrator before, so a project opened meanwhile does not get the agent.
   */
  private basics(ctx: ArtifactContext, req: StartAgentRequest, chosen?: string): { caller: AgentSummary; spec: AgentSpec; projectId: string } {
    const caller = this.d.agent(ctx.agentId);
    const spec = this.d.spec(ctx.agentId);
    if (!caller || !spec) throw new AgentStartError('oIDE does not know this agent.', 'refused');
    if (spec.kind !== 'orchestrator' && this.d.settings().agents.agentsCanStartAgents === false) {
      throw new AgentStartError('Starting agents from an agent is off in Settings › Agents. Tell the user; they can turn it on, or start the agents themselves.', 'off');
    }
    if (spec.startedBy) throw new AgentStartError('You were started by another agent, so you cannot start agents yourself. Do the task, or tell the user what else should be started.', 'nested');
    // ADR 0039: an Autopilot agent is one level too (a person approved its card, not the agents it would start).
    if (spec.autopilot) throw new AgentStartError('You were started by Autopilot for a board card, so you cannot start agents yourself. Do the task, or tell the user what else should be started.', 'nested');
    // A scheduled agent runs unattended: what it would start nobody chose (ADR 0039, Schedules).
    if (spec.schedule) throw new AgentStartError('You were started by a schedule, so you cannot start agents yourself. Do the task, or tell the user what else should be started.', 'nested');
    if (this.d.isRetrievalAgent?.(caller.id)) throw new AgentStartError('A retrieval agent does not start agents.', 'refused');
    // A board's triage agent (ADR 0057) reads and edits its round's cards only; it never starts agents.
    if (spec.boardTriage) throw new AgentStartError('A triage agent does not start agents.', 'refused');
    if (spec.kind === 'orchestrator') {
      const projectId = chosen ?? this.d.orchestratorProject(req.card?.boardId);
      if (projectId && !this.d.hasProject(projectId)) throw new AgentStartError('The project is not open any more.', 'refused');
      if (!projectId) throw new AgentStartError('No project is open in oIDE yet, and an agent works in one. Offer the person to add one first.', 'refused');
      return { caller, spec, projectId };
    }
    // The caller's own project, never one named by the agent (its settings and trust rules apply).
    if ((ctx.projectId && ctx.projectId !== caller.projectId) || !this.d.hasProject(caller.projectId)) throw new AgentStartError('Your project is not available any more.', 'refused');
    return { caller, spec, projectId: caller.projectId };
  }

  /** Live agents it started plus starts in progress, against the limit (synchronous). */
  private assertRoom(callerId: string): void {
    if (this.isOrchestrator(callerId)) return;
    const live = this.d.agents().filter((a) => a.startedBy === callerId && !a.archived).length + (this.held.get(callerId) ?? 0);
    if (live >= AGENT_START_LIMITS.live) {
      throw new AgentStartError(
        `You already have ${live} agents on the Wall, starting or waiting for the user (at most ${AGENT_START_LIMITS.live} at once). Wait until the user has reviewed and archived some, or tell the user.`,
        'limit',
      );
    }
  }

  /** Mode, base and card: what would be started. */
  private async resolve(ctx: ArtifactContext, req: StartAgentRequest, caller: AgentSummary, spec: AgentSpec, projectId: string): Promise<StartPlan> {
    // Never more permissive than the caller is right now, never Bypass.
    const cap: PermissionMode = spec.kind === 'orchestrator' || caller.mode === 'bypassPermissions' ? 'auto' : caller.mode;
    if (req.mode && MODE_RANK[req.mode] > MODE_RANK[cap]) {
      throw new AgentStartError(`You run in ${caller.mode} mode, so you can start agents in ${cap} mode or a stricter one, not ${req.mode}.`, 'refused');
    }
    let baseRef: string | undefined;
    if (req.base === 'mine') {
      if (!caller.branch || spec.workIn === 'project-folder' || spec.workIn === 'artifact-folder') {
        throw new AgentStartError('You do not work on a branch of your own, so the new agent cannot start from it. Leave base out to start from the default branch.', 'refused');
      }
      baseRef = caller.branch;
    }
    if (req.card) {
      if (!this.d.cards) throw new AgentStartError('Linking agents to cards is not available.', 'refused');
      await this.d.cards.check(ctx, req.card.boardId, req.card.cardId).catch((err: unknown) => {
        throw new AgentStartError((err as Error).message, 'refused');
      });
    }
    const callerSpec = this.d.spec(ctx.agentId);
    const provider = callerSpec?.provider ?? 'claude';
    if (provider === 'antigravity' && req.model && req.model !== AGY_DEFAULT_MODEL) {
      const known = this.d.agyModels?.();
      if (known?.length && !known.includes(req.model)) throw new AgentStartError(`Antigravity has no model ${req.model}. Leave model out to use yours, or name one of: ${known.join(', ')}.`, 'refused');
    }
    if (provider === 'codex' && req.model && req.model !== CODEX_DEFAULT_MODEL) {
      const known = this.d.codexModels?.();
      if (known?.length && !known.includes(req.model)) throw new AgentStartError(`Codex has no model ${req.model}. Leave model out to use yours, or name one of: ${known.join(', ')}.`, 'refused');
    }
    const defaults = await this.d.defaults(projectId, provider);
    // Never Bypass for a started agent; a Codex agent falls back to Edit automatically, never Auto (ADR 0040).
    const fallback = defaults.mode === 'bypassPermissions' ? (provider === 'codex' ? 'acceptEdits' : 'auto') : defaults.mode;
    const mode: PermissionMode = req.mode ?? (MODE_RANK[fallback] > MODE_RANK[cap] ? cap : fallback);
    return { title: req.title ?? titleFromGoal(req.goal), autoTitle: !req.title, mode, ...(baseRef ? { baseRef } : {}), projectId };
  }

  private async spawn(ctx: ArtifactContext, req: StartAgentRequest, plan: StartPlan): Promise<StartedAgentInfo & { linkedCard?: boolean }> {
    const { caller, spec, projectId } = this.basics(ctx, req, plan.projectId);
    // An Antigravity agent starts Antigravity agents (ADR 0030), a Codex agent Codex agents (ADR 0040): its own model
    // unless it names one of its CLI's models.
    const other = spec.provider === 'antigravity' || spec.provider === 'codex' ? spec.provider : undefined;
    const defaults = await this.d.defaults(projectId, other ?? 'claude');
    const strategy: ModelStrategy = other
      ? { kind: 'single', lead: req.model ? { model: req.model } : spec.strategy.lead }
      : req.model
        ? { kind: 'single', lead: { model: (await this.d.pinModel?.(projectId, req.model)) ?? req.model } }
        : defaults.strategy;
    const techniques = (await this.d.defaultTechniques?.(projectId)) ?? [];
    // Checked again after the awaits: the setting may have been turned off meanwhile.
    this.basics(ctx, req, projectId);
    const [agent] = await this.d.spawn({
      projectId,
      title: plan.title,
      ...(plan.autoTitle ? { autoTitle: true } : {}),
      goal: req.goal,
      workIn: 'worktree-from-main',
      ...(plan.baseRef ? { baseRef: plan.baseRef } : {}),
      mode: plan.mode,
      strategy,
      // The same agent CLI and account (plan and Max running pool) as the agent that asked.
      ...(other ? { provider: other } : {}),
      ...(spec.accountId && !other ? { accountId: spec.accountId } : {}),
      context: [],
      techniques,
      extensions: [],
      startedBy: caller.id,
    });
    if (!agent) throw new AgentStartError('The agent could not be started.', 'refused');
    if (spec.kind === 'orchestrator') this.d.handedOff?.(agent.id);
    let linkedCard: boolean | undefined;
    if (req.card && this.d.cards) {
      try {
        await this.d.cards.link(ctx, req.card.boardId, req.card.cardId, agent.id);
        linkedCard = true;
      } catch (err) {
        this.d.log?.('could not link the started agent to its card', err);
        linkedCard = false;
      }
    }
    return { ...startedAgentInfo(agent), ...(linkedCard !== undefined ? { linkedCard } : {}) };
  }
}
