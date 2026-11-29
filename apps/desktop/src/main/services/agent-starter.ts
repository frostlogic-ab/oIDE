import { AGENT_START_LIMITS, type AgentSpec, type AgentSpecInput, type AgentSummary, type ArtifactKind, type ModelStrategy, type PermissionMode, type Settings, type TelemetryEventName, type TelemetryEventProps } from '@oide/protocol';
import type { AgentsBackend, ArtifactContext, StartAgentRequest, StartedAgentInfo } from '@oide/mcp-server';

/**
 * Agents starting agents (ADR 0026): main's side of `mcp__oide__agents_start` and `agents_list`.
 * A started agent is an ordinary oIDE agent (the user's own `claude` CLI, its own worktree, queued
 * behind Max running, asking the user for permissions). The rules, all checked here:
 * - Settings › Agents › "Agents can start agents" is on (read on every call, so off is off at once).
 * - One level: an agent started by an agent cannot start agents (no chains, no fork bombs).
 * - The caller's own project only (its trust rules and settings apply to the new agent).
 * - At most AGENT_START_LIMITS.live of its agents on the Wall at once.
 * - Never more permissive than the caller's current mode, and never Bypass.
 * - The caller's Claude Code account (the same plan and Max running pool, ADR 0024).
 * - A card link only on a board the caller may see (and, for an artifact agent, its own board).
 */

/** Permission modes from least to most permissive (plan runs nothing until the user approves). */
const MODE_RANK: Record<PermissionMode, number> = { plan: 0, default: 1, acceptEdits: 2, auto: 3, bypassPermissions: 4 };

/** Why a start was refused, for telemetry (the message goes to the agent). */
export type StartRefusal = 'off' | 'nested' | 'limit' | 'refused';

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
  /** What Spawn would use for this project: the default permission mode and model strategy. */
  defaults(projectId: string): Promise<{ mode: PermissionMode; strategy: ModelStrategy }>;
  /** The kind of an artifact (telemetry: which kind of artifact agent asked). */
  artifactKind?(id: string): ArtifactKind | undefined;
  cards?: {
    /** Throws (with a message for the agent) unless the caller may link agents to this card. */
    check(ctx: ArtifactContext, boardId: string, cardId: string): Promise<void>;
    link(ctx: ArtifactContext, boardId: string, cardId: string, agentId: string): Promise<void>;
  };
  track?: <K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>) => void;
  log?: (message: string, detail?: unknown) => void;
}

/** A stand-in title from the goal's first line; the agent then names the task (set_title). */
export function titleFromGoal(goal: string): string {
  const line = goal.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  const t = line.replace(/\s+/g, ' ');
  const chars = [...t];
  return (chars.length > 60 ? `${chars.slice(0, 59).join('').trimEnd()}…` : t) || 'Agent task';
}

const cut = (s: string | undefined, n: number) => (s === undefined ? undefined : s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function startedAgentInfo(a: AgentSummary): StartedAgentInfo {
  return {
    id: a.id,
    title: a.title,
    status: a.status,
    mode: a.mode,
    ...(a.branch ? { branch: a.branch } : {}),
    ...(a.lastMessage ? { lastMessage: cut(a.lastMessage, 600)! } : {}),
    ...(a.review ? { review: cut(a.review.summary, 2000)! } : {}),
    ...(a.pendingPermission ? { pendingPermission: a.pendingPermission.summary } : {}),
  };
}

export class AgentStarterService implements AgentsBackend {
  constructor(private readonly d: AgentStarterDeps) {}

  canStart(agentId: string): boolean {
    return this.d.settings().agents.agentsCanStartAgents !== false && !this.d.spec(agentId)?.startedBy;
  }

  list(ctx: ArtifactContext): StartedAgentInfo[] {
    return this.d
      .agents()
      .filter((a) => a.startedBy === ctx.agentId && !a.archived)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(startedAgentInfo);
  }

  async start(ctx: ArtifactContext, req: StartAgentRequest): Promise<StartedAgentInfo & { linkedCard?: boolean }> {
    const spec = this.d.spec(ctx.agentId);
    const by: 'board' | 'artifact' | 'agent' = spec?.artifactId ? (this.d.artifactKind?.(spec.artifactId) === 'board' ? 'board' : 'artifact') : 'agent';
    const card = !!req.card;
    try {
      const out = await this.startChecked(ctx, req);
      this.d.track?.('agent_started_by_agent', { by, outcome: 'started', mode: out.mode as PermissionMode, card: out.linkedCard === true });
      return out;
    } catch (err) {
      const reason = err instanceof AgentStartError ? err.reason : 'refused';
      this.d.track?.('agent_started_by_agent', { by, outcome: reason, card });
      throw err;
    }
  }

  private async startChecked(ctx: ArtifactContext, req: StartAgentRequest): Promise<StartedAgentInfo & { linkedCard?: boolean }> {
    const caller = this.d.agent(ctx.agentId);
    const spec = this.d.spec(ctx.agentId);
    if (!caller || !spec) throw new AgentStartError('oIDE does not know this agent.', 'refused');
    if (this.d.settings().agents.agentsCanStartAgents === false) {
      throw new AgentStartError('Starting agents from an agent is off in Settings › Agents. Tell the user; they can turn it on, or start the agents themselves.', 'off');
    }
    if (spec.startedBy) throw new AgentStartError('You were started by another agent, so you cannot start agents yourself. Do the task, or tell the user what else should be started.', 'nested');
    // The caller's own project, never one named by the agent (its settings and trust rules apply).
    const projectId = caller.projectId;
    if ((ctx.projectId && ctx.projectId !== projectId) || !this.d.hasProject(projectId)) throw new AgentStartError('Your project is not available any more.', 'refused');
    const live = this.d.agents().filter((a) => a.startedBy === caller.id && !a.archived).length;
    if (live >= AGENT_START_LIMITS.live) {
      throw new AgentStartError(
        `You already have ${live} agents on the Wall (at most ${AGENT_START_LIMITS.live} at once). Wait until the user has reviewed and archived some, or tell the user.`,
        'limit',
      );
    }

    // Never more permissive than the caller is right now, never Bypass.
    const cap: PermissionMode = caller.mode === 'bypassPermissions' ? 'auto' : caller.mode;
    if (req.mode && MODE_RANK[req.mode] > MODE_RANK[cap]) {
      throw new AgentStartError(`You run in ${caller.mode} mode, so you can start agents in ${cap} mode or a stricter one, not ${req.mode}.`, 'refused');
    }
    const defaults = await this.d.defaults(projectId);
    const fallback = defaults.mode === 'bypassPermissions' ? 'auto' : defaults.mode;
    const mode: PermissionMode = req.mode ?? (MODE_RANK[fallback] > MODE_RANK[cap] ? cap : fallback);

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

    const strategy: ModelStrategy = req.model ? { kind: 'single', lead: { model: req.model } } : defaults.strategy;
    const [agent] = await this.d.spawn({
      projectId,
      title: req.title ?? titleFromGoal(req.goal),
      ...(req.title ? {} : { autoTitle: true }),
      goal: req.goal,
      workIn: 'worktree-from-main',
      ...(baseRef ? { baseRef } : {}),
      mode,
      strategy,
      // The same Claude Code account (plan and Max running pool) as the agent that asked.
      ...(spec.accountId ? { accountId: spec.accountId } : {}),
      context: [],
      techniques: [],
      extensions: [],
      startedBy: caller.id,
    });
    if (!agent) throw new AgentStartError('The agent could not be started.', 'refused');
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
