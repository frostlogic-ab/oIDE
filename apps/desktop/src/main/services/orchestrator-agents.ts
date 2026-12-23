import type { ArtifactContext, OrchestratorAgentsBackend, OrchestratorAgentView, OrchestratorArtifactStart, OrchestratorRunningCommand, OrchestratorReadMessage, OrchestratorSendResult } from '@oide/mcp-server';
import { commandLabel, ORCHESTRATOR_AGENT_LIMITS, type AgentEvent, type AgentSpec, type AgentSummary, type OrchestratorAgentTool, type UserMessage } from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import type { StartArtifactAgentInput } from './artifact-agent.js';

/**
 * The orchestrator's agent tools (ADR 0059, mcp-server.md › Orchestrator): main's side of `artifact_agent_start`,
 * `agent_send` and `agent_read`. Only the live orchestrator (`AgentSpec.kind: 'orchestrator'`) may call them; every
 * call checks that again here.
 * - `artifact_agent_start` goes through `ArtifactAgentService.start`, the path of the artifact's Agent panel: the
 *   same cap of three live conversations, account and model rules. The conversation is the person's (no `startedBy`),
 *   under the artifact's project or else the orchestrator's; it is never Bypass (`byAgent`).
 * - `agent_send` is `AgentsService.send` with a `text` message: the person's own words, never an `oide-notice`. A
 *   working agent reads it mid-turn, an idle one wakes (taking a Max running slot or queueing for one). An agent over
 *   its budget per card is refused, as for every sender but the person at the window.
 * - `agent_read` reads the agent's stored transcript: its last messages from the person, the agent and oIDE.
 */
export interface OrchestratorAgentsDeps {
  /** A live agent (`supervisor.get`). */
  agent(id: string): AgentSummary | undefined;
  spec(id: string): AgentSpec | undefined;
  /** `ArtifactAgentService.start`. */
  startArtifactAgent(input: StartArtifactAgentInput): Promise<AgentSummary>;
  /** `AgentsService.send` (wakes an idle agent). */
  send(agentId: string, msg: UserMessage): void | Promise<void>;
  /** The orchestrator started or wrote to this agent: it hears every event of it (OrchestratorHandedOff). */
  handedOff?(agentId: string): void;
  /** The newest `limit` stored events of an agent, oldest first. */
  events(agentId: string, limit: number): AgentEvent[];
  /** `orchestrator_agent_tool`: the tool, the outcome and the kind of target only. */
  track?(props: { tool: OrchestratorAgentTool; outcome: 'ok' | 'busy' | 'refused'; target?: OrchestratorAgentView['kind'] }): void;
}

/** Statuses in which a sent message is read in the running turn. */
const IN_TURN: ReadonlySet<string> = new Set(['starting', 'running', 'needs-permission']);
/** Statuses in which a sent message waits for a slot or a launch. */
const WAITING: ReadonlySet<string> = new Set(['queued', 'paused']);
/** Stored events read per `agent_read`: enough for the last messages of a busy turn full of tool calls. */
const EVENTS_READ = 1_500;

const NOT_ORCHESTRATOR = "These tools are only for oIDE's orchestrator.";
const UNKNOWN = 'No live agent has that id: agents_list lists them.';

export class OrchestratorAgentsService implements OrchestratorAgentsBackend {
  constructor(private readonly d: OrchestratorAgentsDeps) {}

  isOrchestrator(agentId: string): boolean {
    const a = this.d.agent(agentId);
    return !!a && !a.archived && this.d.spec(agentId)?.kind === 'orchestrator';
  }

  async startArtifactAgent(ctx: ArtifactContext, input: OrchestratorArtifactStart): Promise<{ agentId: string; title: string; status: string }> {
    const caller = this.caller(ctx, 'artifact_agent_start');
    const text = input.text.trim();
    this.assertText(text, 'artifact_agent_start');
    try {
      const a = await this.d.startArtifactAgent({
        id: input.artifactId,
        projectId: caller.projectId,
        text,
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.model ? { model: { model: input.model } } : {}),
        byAgent: true,
      });
      this.d.handedOff?.(a.id);
      this.d.track?.({ tool: 'artifact_agent_start', outcome: 'ok', target: 'artifact' });
      return { agentId: a.id, title: a.title, status: a.status };
    } catch (err) {
      this.d.track?.({ tool: 'artifact_agent_start', outcome: err instanceof IpcError && err.code === 'busy' ? 'busy' : 'refused', target: 'artifact' });
      throw err;
    }
  }

  async send(ctx: ArtifactContext, input: { agentId: string; text: string }): Promise<OrchestratorSendResult> {
    this.caller(ctx, 'agent_send');
    const text = input.text.trim();
    this.assertText(text, 'agent_send');
    const to = this.target(ctx, input.agentId, 'agent_send');
    const target = this.kindOf(to);
    const before = to.status;
    try {
      await this.d.send(to.id, { kind: 'text', text });
    } catch (err) {
      this.d.track?.({ tool: 'agent_send', outcome: 'refused', target });
      throw err;
    }
    this.d.handedOff?.(to.id);
    const after = this.d.agent(to.id)?.status ?? before;
    const delivered: OrchestratorSendResult['delivered'] = IN_TURN.has(before) ? 'now' : WAITING.has(after) ? 'queued' : 'woken';
    this.d.track?.({ tool: 'agent_send', outcome: 'ok', target });
    return { agentId: to.id, title: to.title.trim() || 'Untitled agent', delivered };
  }

  read(ctx: ArtifactContext, input: { agentId: string; last: number }): OrchestratorAgentView {
    this.caller(ctx, 'agent_read');
    const a = this.target(ctx, input.agentId, 'agent_read');
    const last = Math.max(1, Math.min(ORCHESTRATOR_AGENT_LIMITS.last.max, Math.round(input.last)));
    const kind = this.kindOf(a);
    const artifactId = this.d.spec(a.id)?.artifactId;
    this.d.track?.({ tool: 'agent_read', outcome: 'ok', target: kind });
    return {
      agentId: a.id,
      title: a.title.trim() || 'Untitled agent',
      status: a.status,
      kind,
      ...(artifactId ? { artifactId } : {}),
      ...(a.pendingPermission ? { pendingPermission: a.pendingPermission.summary } : {}),
      ...(a.review ? { review: a.review.summary } : {}),
      ...runningCommands(a),
      messages: conversationMessages(this.d.events(a.id, EVENTS_READ), last),
    };
  }

  private caller(ctx: ArtifactContext, tool: OrchestratorAgentTool): AgentSummary {
    const a = this.d.agent(ctx.agentId);
    if (!a || !this.isOrchestrator(ctx.agentId)) {
      this.d.track?.({ tool, outcome: 'refused' });
      throw new IpcError(NOT_ORCHESTRATOR, 'forbidden');
    }
    return a;
  }

  private assertText(text: string, tool: OrchestratorAgentTool): void {
    if (text && [...text].length <= ORCHESTRATOR_AGENT_LIMITS.text) return;
    this.d.track?.({ tool, outcome: 'refused' });
    throw new IpcError(text ? `Keep the message under ${ORCHESTRATOR_AGENT_LIMITS.text} characters.` : 'Write the message: it is empty.', 'invalid_input');
  }

  /** A live agent that is not the orchestrator itself. */
  private target(ctx: ArtifactContext, agentId: string, tool: OrchestratorAgentTool): AgentSummary {
    const id = agentId.trim();
    const a = this.d.agent(id);
    if (!a || a.archived) {
      this.d.track?.({ tool, outcome: 'refused' });
      throw new IpcError(UNKNOWN, 'not_found');
    }
    if (a.id === ctx.agentId) {
      this.d.track?.({ tool, outcome: 'refused' });
      throw new IpcError('That is your own id: name another agent.', 'invalid_input');
    }
    return a;
  }

  private kindOf(a: AgentSummary): OrchestratorAgentView['kind'] {
    const spec = this.d.spec(a.id);
    if (spec?.artifactId) return 'artifact';
    if (spec && !spec.reviewOf && spec.kind !== 'orchestrator' && (spec.workIn === 'worktree-from-main' || spec.workIn === 'worktree-from-current')) return 'branch';
    return 'other';
  }
}

/**
 * What a `waiting-on-job` agent waits on, for `agent_read` and `agents_list`: its running commands, oldest first,
 * within ORCHESTRATOR_AGENT_LIMITS. Nothing for any other status, or when no running command is listed.
 */
export function runningCommands(a: AgentSummary): { runningCommands?: OrchestratorRunningCommand[] } {
  if (a.status !== 'waiting-on-job') return {};
  const running = a.backgroundCommands
    .filter((c) => c.status === 'running')
    .slice(0, ORCHESTRATOR_AGENT_LIMITS.commands)
    .map((c) => ({ label: commandLabel(c, ORCHESTRATOR_AGENT_LIMITS.commandLabel), startedAt: new Date(c.startedAt).toISOString() }));
  return running.length ? { runningCommands: running } : {};
}

/**
 * The conversation in an agent's events: the person's messages, oIDE's (a notice line, or text oIDE wrote), and the
 * agent's replies (text blocks of one message joined). The newest `last`, oldest first.
 */
export function conversationMessages(events: readonly AgentEvent[], last: number): OrchestratorReadMessage[] {
  const out: Array<OrchestratorReadMessage & { messageId?: string }> = [];
  for (const e of events) {
    if (e.type === 'user-text') {
      out.push({ from: e.origin === 'oide' ? 'oide' : 'person', text: e.origin === 'oide' && e.notice ? e.notice : e.text });
    } else if (e.type === 'assistant-text') {
      const prev = out[out.length - 1];
      if (prev?.from === 'agent' && e.messageId && prev.messageId === e.messageId) prev.text = `${prev.text}\n\n${e.text}`;
      else out.push({ from: 'agent', text: e.text, ...(e.messageId ? { messageId: e.messageId } : {}) });
    }
  }
  return out
    .filter((m) => m.text.trim())
    .slice(-last)
    .map(({ from, text }) => ({ from, text }));
}
