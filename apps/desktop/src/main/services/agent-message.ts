import { peerMessageSentSummary } from '@oide/agent-core';
import type { AgentMessageResult } from '@oide/mcp-server';
import { PEER_MESSAGE_LIMITS, type AgentMessageRefusal, type AgentSummary, type PeerMessageNotice, type UserMessage } from '@oide/protocol';
import type { PeersService } from './peers.js';

/**
 * Agents message each other (ADR 0049 amendment 2026-12-09): one agent sends a short note to another live
 * branch agent of the same project (`message_agent`), so two agents can agree on a shared file or name
 * without a person. The target is one `peers` lists: never a reviewer, a board planner, an artifact agent,
 * an agent of another project or the sender itself. Untrusted projects: off.
 *
 * Delivery goes through the supervisor as an `oide-notice` (`sendOrHold`): mid-turn to a working target; an
 * idle one is never woken (no Max running slot) and gets the note with its next message. The note is data for
 * the target: it never answers a permission, changes a mode or reaches the person's input box.
 *
 * Caps, in memory while oIDE runs: PEER_MESSAGE_LIMITS.perSender notes per sending agent, and one per
 * PEER_MESSAGE_LIMITS.perTargetMs to the same target. Refusals say why in one sentence and count nothing.
 */
export interface AgentMessageDeps {
  peers: Pick<PeersService, 'available' | 'branchAgents'>;
  /** The agent as it is now (`supervisor.get`). */
  agent(id: string): AgentSummary | undefined;
  trusted(projectId: string): boolean;
  /** `supervisor.sendOrHold`: `now` (delivered mid-turn) or `held` (until the target's next message). */
  sendOrHold(agentId: string, msg: UserMessage): 'now' | 'held';
  /** `supervisor.recordNotice`: one small oIDE line in the sender's transcript. */
  recordNotice(agentId: string, notice: string, text: string): void;
  /** `agent_message_sent`: the outcome and a refusal reason (an enum) only; never a title, an id or the text. */
  track?(props: { delivered: 'now' | 'held' | 'refused'; refused?: AgentMessageRefusal }): void;
  log?(message: string, detail?: unknown): void;
  now?(): number;
}

/** One sentence per refusal, told to the sender. */
const REFUSALS: Record<AgentMessageRefusal, string> = {
  not_available: 'message_agent is only for an oIDE agent working in its own worktree of a trusted project.',
  empty: 'The note is empty: write one or two sentences.',
  too_long: `The note is longer than ${PEER_MESSAGE_LIMITS.text} characters: say it in one or two sentences.`,
  self: 'That is your own agent id: a note goes to another agent that peers lists.',
  unknown: 'No agent with that id works in this project: send a note only to an agent id that peers lists.',
  // The same sentence as `unknown`: the sender learns nothing about other projects.
  other_project: 'No agent with that id works in this project: send a note only to an agent id that peers lists.',
  not_branch_agent: 'That agent is not a branch agent of this project (a reviewer, planner or artifact agent gets no notes): send a note only to an agent id that peers lists.',
  sender_cap: `You already sent ${PEER_MESSAGE_LIMITS.perSender} notes, the most one agent may send: carry on with your task and mention what is left to agree on in your summary.`,
  rate: 'You sent this agent a note less than a minute ago: wait for its reply or carry on with your task.',
  failed: 'oIDE could not hand the note over: carry on with your task.',
};

export class AgentMessageService {
  /** Notes each agent sent while oIDE runs. */
  private readonly sent = new Map<string, number>();
  /** `from→to` → when the last note went. */
  private readonly last = new Map<string, number>();

  constructor(private readonly deps: AgentMessageDeps) {}

  /** Whether `message_agent` is offered to this agent: a live branch agent of a trusted project. */
  available(agentId: string): boolean {
    const self = this.deps.agent(agentId);
    return !!self && this.deps.trusted(self.projectId) && this.deps.peers.available(agentId);
  }

  send(fromId: string, input: { agentId: string; text: string }): AgentMessageResult {
    const r = this.check(fromId, input);
    if (!r.ok) return this.refuse(r.reason);
    const { from, to, text } = r;
    const msg: PeerMessageNotice = { kind: 'oide-notice', notice: 'message', from: { agentId: from.id, title: (from.title.trim() || 'Untitled agent').slice(0, 500) }, text };
    let delivered: 'now' | 'held';
    try {
      delivered = this.deps.sendOrHold(to.id, msg);
    } catch (err) {
      this.deps.log?.('agent message not sent', (err as Error).message);
      return this.refuse('failed');
    }
    this.sent.set(from.id, (this.sent.get(from.id) ?? 0) + 1);
    this.last.set(`${from.id}→${to.id}`, this.now());
    const toTitle = to.title.trim() || 'Untitled agent';
    try {
      this.deps.recordNotice(from.id, peerMessageSentSummary(toTitle, text, delivered), text);
    } catch (err) {
      this.deps.log?.('agent message not recorded on the sender', (err as Error).message);
    }
    this.deps.track?.({ delivered });
    return { ok: true, delivered, to: { agentId: to.id, title: toTitle } };
  }

  /** An agent left the Wall: drop its caps. */
  forget(agentId: string): void {
    this.sent.delete(agentId);
    for (const k of [...this.last.keys()]) if (k.startsWith(`${agentId}→`) || k.endsWith(`→${agentId}`)) this.last.delete(k);
  }

  private check(
    fromId: string,
    input: { agentId: string; text: string },
  ): { ok: true; from: AgentSummary; to: AgentSummary; text: string } | { ok: false; reason: AgentMessageRefusal } {
    const from = this.deps.agent(fromId);
    if (!from || !this.available(fromId)) return { ok: false, reason: 'not_available' };
    const text = input.text.trim();
    if (!text) return { ok: false, reason: 'empty' };
    if ([...text].length > PEER_MESSAGE_LIMITS.text) return { ok: false, reason: 'too_long' };
    const targetId = input.agentId.trim();
    if (targetId === from.id) return { ok: false, reason: 'self' };
    const to = this.deps.agent(targetId);
    if (!to || to.archived) return { ok: false, reason: 'unknown' };
    // Told like an unknown id: the sender learns nothing outside its project.
    if (to.projectId !== from.projectId) return { ok: false, reason: 'other_project' };
    if (!this.deps.peers.branchAgents(from.projectId).some((a) => a.id === to.id)) return { ok: false, reason: 'not_branch_agent' };
    if ((this.sent.get(from.id) ?? 0) >= PEER_MESSAGE_LIMITS.perSender) return { ok: false, reason: 'sender_cap' };
    const last = this.last.get(`${from.id}→${to.id}`);
    if (last !== undefined && this.now() - last < PEER_MESSAGE_LIMITS.perTargetMs) return { ok: false, reason: 'rate' };
    return { ok: true, from, to, text };
  }

  private refuse(reason: AgentMessageRefusal): AgentMessageResult {
    this.deps.track?.({ delivered: 'refused', refused: reason });
    return { ok: false, message: REFUSALS[reason] };
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
