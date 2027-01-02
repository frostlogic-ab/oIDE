import type { ArtifactContext, OrchestratorAgentsBackend, OrchestratorAgentView, OrchestratorArtifactStart, OrchestratorFollowed, OrchestratorFollowResult, OrchestratorRunningCommand, OrchestratorReadMessage, OrchestratorSendResult } from '@oide/mcp-server';
import { CLI_INTERRUPT_NOTE, commandLabel, ORCHESTRATOR_AGENT_LIMITS, type AgentEvent, type AgentSpec, type AgentSummary, type OrchestratorAgentTool, type OrchestratorAnnounceScope, type UserMessage } from '@oide/protocol';
import { IpcError } from '../ipc/router.js';
import type { StartArtifactAgentInput } from './artifact-agent.js';
import type { FollowedItem, OrchestratorHandedOff } from './orchestrator-handed-off.js';

/**
 * The orchestrator's agent tools (ADR 0059, mcp-server.md › Orchestrator): main's side of `artifact_agent_start`,
 * `agent_send`, `agent_read` and `work_follow`. Only the live orchestrator (`AgentSpec.kind: 'orchestrator'`) may call them; every
 * call checks that again here.
 * - `artifact_agent_start` goes through `ArtifactAgentService.start`, the path of the artifact's Agent panel: the
 *   same cap of three live conversations, account and model rules. The conversation is the person's (no `startedBy`),
 *   under the artifact's project or else the orchestrator's; it is never Bypass (`byAgent`).
 * - `agent_send` is `AgentsService.send` with a `text` message: the person's own words, never an `oide-notice`. A
 *   working agent reads it mid-turn, an idle one wakes (taking a Max running slot or queueing for one). An agent over
 *   its budget per card is refused, as for every sender but the person at the window.
 * - `agent_read` reads the agent's stored transcript: its last messages from the person, the agent and oIDE.
 * - `work_follow` changes the list OrchestratorHeardService reads (`OrchestratorHandedOff`), and nothing else: from then
 *   on every event of that agent, or of every agent on that board, is told. Stopping an agent also lets go of one the
 *   orchestrator handed off itself.
 */
export interface OrchestratorAgentsDeps {
  /** A live agent (`supervisor.get`). */
  agent(id: string): AgentSummary | undefined;
  spec(id: string): AgentSpec | undefined;
  /** The last opened project, if any: an artifact without an open project of its own gets its agent there. */
  openProject(): string | undefined;
  /** `ArtifactAgentService.start`. */
  startArtifactAgent(input: StartArtifactAgentInput): Promise<AgentSummary>;
  /** `AgentsService.send` (wakes an idle agent). */
  send(agentId: string, msg: UserMessage): void | Promise<void>;
  /** The orchestrator started or wrote to this agent: it hears every event of it (OrchestratorHandedOff). */
  handedOff?(agentId: string): void;
  /** What the orchestrator follows for the person, kept across restarts. */
  followed: Pick<OrchestratorHandedOff, 'followed' | 'follow' | 'has' | 'hasBoard' | 'drop' | 'dropBoard'>;
  /** A board that exists, or undefined (unknown, deleted, or another kind of artifact). */
  board(id: string): { title: string } | undefined;
  /** The boards an agent works on (the same lookup OrchestratorHeardService uses). */
  boardsOf(agentId: string): readonly string[];
  /** Settings › Orchestrator: what it is told at once, or `off` when Tell me when agents finish or need me is off. */
  announces(): OrchestratorAnnounceScope | 'off';
  /** The newest `limit` stored events of an agent, oldest first. */
  events(agentId: string, limit: number): AgentEvent[];
  /** `orchestrator_agent_tool`: the tool, the outcome and the kind of target only. */
  track?(props: { tool: OrchestratorAgentTool; outcome: 'ok' | 'busy' | 'refused'; target?: OrchestratorAgentView['kind'] | 'board' }): void;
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
    this.caller(ctx, 'artifact_agent_start');
    const text = input.text.trim();
    this.assertText(text, 'artifact_agent_start');
    const projectId = this.d.openProject();
    try {
      const a = await this.d.startArtifactAgent({
        id: input.artifactId,
        ...(projectId ? { projectId } : {}),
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

  follow(ctx: ArtifactContext, input: { agentId?: string; boardId?: string; on: boolean }): OrchestratorFollowResult {
    this.caller(ctx, 'work_follow');
    if ((input.agentId === undefined) === (input.boardId === undefined)) throw this.refused('Give exactly one of agentId and boardId.', 'invalid_input');
    const list = this.d.followed;
    this.dropGone();
    let target: OrchestratorAgentView['kind'] | 'board';
    let item: FollowedItem;
    let known: boolean;
    if (input.boardId !== undefined) {
      const id = input.boardId.trim();
      if (!this.d.board(id)) throw this.refused('No board has that id: artifacts_list lists them.', 'not_found');
      [target, item, known] = ['board', { kind: 'board', id }, list.hasBoard(id)];
    } else {
      const a = this.target(ctx, input.agentId!, 'work_follow');
      // Its events are never told (OrchestratorHeardService `ignored`): following it would promise what never comes.
      if (this.d.spec(a.id)?.reviewOf) throw this.refused("That agent reviews another one's work, and its verdict comes with that work: follow the agent it reviews.", 'invalid_input');
      [target, item, known] = [this.kindOf(a), { kind: 'agent', id: a.id }, list.followed().some((f) => f.kind === 'agent' && f.id === a.id)];
    }
    if (!input.on) {
      if (item.kind === 'board') list.dropBoard(item.id);
      else list.drop(item.id);
    } else if (!known) {
      if (list.followed().length >= ORCHESTRATOR_AGENT_LIMITS.followed) throw this.refused(`You already follow ${ORCHESTRATOR_AGENT_LIMITS.followed} agents and boards, the most at once: stop following one first.`, 'busy');
      list.follow(item);
    }
    this.d.track?.({ tool: 'work_follow', outcome: 'ok', target });
    const note = this.followNote(item, input.on);
    return { following: list.followed().map((f) => this.followedView(f)), ...(note ? { note } : {}) };
  }

  /** What would make "I'll tell you" or "I stopped" untrue: a setting, or a followed board the agent is on. */
  private followNote(item: FollowedItem, on: boolean): string | undefined {
    const announces = this.d.announces();
    if (on) return announces === 'off' ? 'Settings › Orchestrator › Tell me when agents finish or need me is off, so nothing is told until the person turns it on.' : undefined;
    if (announces === 'all') return 'Settings › Orchestrator › What it is told at once is Everything, so this work is still told.';
    const boardId = item.kind === 'agent' ? this.d.boardsOf(item.id).find((id) => this.d.followed.hasBoard(id)) : undefined;
    return boardId === undefined ? undefined : `This agent is on the board "${this.d.board(boardId)?.title ?? 'Untitled board'}", which you still follow, so it is still told.`;
  }

  /** Followed work that went without an event (a board deleted while its project was closed) holds no place in the list. */
  private dropGone(): void {
    for (const f of this.d.followed.followed()) {
      if (f.kind === 'board') {
        if (!this.d.board(f.id)) this.d.followed.dropBoard(f.id);
        continue;
      }
      const a = this.d.agent(f.id);
      if (!a || a.archived) this.d.followed.drop(f.id);
    }
  }

  private followedView(f: FollowedItem): OrchestratorFollowed {
    if (f.kind === 'board') return { boardId: f.id, title: this.d.board(f.id)?.title ?? 'Untitled board' };
    return { agentId: f.id, title: this.d.agent(f.id)?.title.trim() || 'Untitled agent' };
  }

  private refused(message: string, code: 'invalid_input' | 'not_found' | 'busy'): IpcError {
    this.d.track?.({ tool: 'work_follow', outcome: 'refused' });
    return new IpcError(message, code);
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
 * agent's replies (text blocks of one message joined). The CLI's own line about an interruption is nobody's message and
 * is left out. The newest `last`, oldest first.
 */
export function conversationMessages(events: readonly AgentEvent[], last: number): OrchestratorReadMessage[] {
  const out: Array<OrchestratorReadMessage & { messageId?: string }> = [];
  for (const e of events) {
    if (e.type === 'user-text') {
      if (CLI_INTERRUPT_NOTE.test(e.text)) continue;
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
