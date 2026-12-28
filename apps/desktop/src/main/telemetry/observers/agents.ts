import {
  countBucket,
  durationBucket,
  modelFamilyOf,
  providerOf,
  slashCommandOf,
  waitsAfterAutoBlock,
  type AgentSpec,
  type AgentSummary,
  type ArchiveReason,
  type BackgroundStopResult,
  type CommandInput,
  type MessageAttachment,
  type PermissionAnswer,
  type PermissionMode,
  type UserMessage,
} from '@oide/protocol';
import { capOldest, type CommandHandlers, type EmittedHandler, type ObserverSection } from './state.js';

/** Agents: spawning, messages, permissions, modes, archive and delete. Never titles, goals, prompts or tool inputs. */

function attachmentCounts(list: readonly MessageAttachment[] | undefined): { images: number; files: number } {
  let images = 0;
  let files = 0;
  for (const a of list ?? []) {
    if (a.kind === 'image') images++;
    else files++;
  }
  return { images: Math.min(images, 50), files: Math.min(files, 50) };
}

const commands: CommandHandlers = {
  'agents.spawn': (ctx, { input }) => {
    const spec = input as AgentSpec;
    const a = attachmentCounts(spec.attachments);
    ctx.emit('agent_spawned', {
      model: modelFamilyOf(spec.strategy.lead.model, !!spec.customModel),
      effort: spec.strategy.lead.effort ?? 'default',
      strategy: spec.strategy.kind,
      mode: spec.mode,
      work_in: spec.workIn,
      attempts: spec.attempts,
      has_attachments: a.images + a.files > 0,
      has_context: spec.context.length > 0,
      techniques: Math.min(spec.techniques.length, 10_000),
      extensions: Math.min(spec.extensions.length, 10_000),
      auto_title: spec.autoTitle === true,
      other_account: !!spec.accountId,
      provider: spec.provider ?? 'claude',
    });
    if (a.images + a.files > 0) ctx.emit('attachments_sent', { where: 'spawn', ...a });
  },
  'agents.send': (ctx, { input }) => {
    const { message } = input as { message: UserMessage };
    if (message.kind === 'command') ctx.emit('slash_command_used', { command: slashCommandOf(message.command) });
    else if (message.kind === 'plan-feedback')
      ctx.emit('plan_feedback_sent', { comments: countBucket(message.comments.length), has_note: !!message.note?.trim() });
    else if (message.kind === 'text' || message.kind === 'artifact') {
      const a = attachmentCounts(message.attachments);
      if (a.images + a.files > 0) ctx.emit('attachments_sent', { where: 'message', ...a });
      // How many artifacts rode on the message: a count only, never ids or titles.
      if (message.kind === 'artifact') ctx.emit('artifacts_attached', { where: 'message', count: countBucket(message.artifactIds.length) });
    }
  },
  'agents.answerPermission': (ctx, { input }) => {
    const { answer } = input as { answer: PermissionAnswer };
    const p = ctx.state.pending.get(answer.requestId);
    ctx.state.pending.delete(answer.requestId);
    const decision = answer.behavior === 'deny' ? 'deny' : answer.always ? 'always' : 'allow';
    ctx.emit('permission_answered', {
      decision,
      tool: p?.tool ?? 'other',
      wait: durationBucket(p ? ctx.now() - p.at : 0),
      ...(answer.behavior === 'allow' && answer.implementIn ? { implement_in: answer.implementIn } : {}),
    });
  },
  'agents.setMode': (ctx, { input }) => {
    const { agentId, mode } = input as { agentId: string; mode: PermissionMode };
    const m = ctx.state.modes.get(agentId);
    const from = !m ? 'unknown' : m.now === mode ? (m.before ?? 'unknown') : m.now;
    if (from !== mode) ctx.emit('agent_mode_changed', { from, to: mode });
  },
  'agents.compact': (ctx) => {
    ctx.emit('compact_requested', {});
  },
  'agents.remove': (ctx, { input }) => {
    ctx.emit('agent_discarded', { worktree_deleted: !!(input as { deleteWorktree?: boolean }).deleteWorktree });
  },
  // Reported from the `agents.archived` event (covers automatic archiving too).
  'agents.archive': () => {},
  'agents.unarchive': (ctx, { input, output }) => {
    ctx.state.archived.delete((input as { agentId: string }).agentId);
    // `artifact`: an artifact's earlier conversation continued from its Agent panel's History.
    // `worktree_recreated`: its cleaned-up worktree was made again from its kept branch (setup still to run).
    const out = output as Pick<AgentSummary, 'artifactId' | 'worktreeRecreated'> | undefined;
    ctx.emit('agent_unarchived', { artifact: Boolean(out?.artifactId), worktree_recreated: Boolean(out?.worktreeRecreated) });
  },
  'agents.deletePermanently': (ctx, { output }) => {
    if ((output as { deleted?: boolean }).deleted) ctx.emit('agent_deleted', {});
  },
  // One background command stopped from oIDE (ADR 0054): the CLI, the outcome and how long it ran; never the command.
  'agents.stopBackgroundCommand': (ctx, { output }) => {
    const o = output as BackgroundStopResult;
    ctx.emit('background_command_stopped', { cli: o.cli, outcome: o.outcome, ran_for: durationBucket(o.ranForMs) });
  },
  'shell.openLink': (ctx, { input, output }) => {
    // The window reports a terminal's links itself (`terminal_bar_used`).
    if ((input as CommandInput<'shell.openLink'>).from === 'terminal') return;
    // A link in the chat. Never the URL: only whether it opened and whether main had to ask first.
    const out = output as { opened?: boolean; asked?: boolean } | undefined;
    if (out?.opened) ctx.emit('chat_link_opened', { asked: !!out.asked });
  },
};

/**
 * A turn Auto mode stopped (`agent_auto_blocked`): reported once per block, when its turn ends on it. The first
 * summary seen of an agent (oIDE started) only records its block: that turn ended before this run.
 */
function noteAutoBlocked(ctx: Parameters<EmittedHandler>[0], s: Partial<AgentSummary>): void {
  if (!s.id || !s.status) return;
  const { autoBlocked } = ctx.state;
  const b = s.autoBlocked;
  const id = b && waitsAfterAutoBlock({ status: s.status, autoBlocked: b }) ? b.last.toolUseId : undefined;
  const seen = autoBlocked.get(s.id);
  if (seen !== undefined && (!id || id === seen)) return;
  autoBlocked.set(s.id, id ?? '');
  capOldest(autoBlocked, 5000);
  if (seen !== undefined && b) ctx.emit('agent_auto_blocked', { artifact: Boolean(s.artifactId), count: countBucket(b.count), cli: providerOf(s) });
}

/** Mode per agent from its summaries (for `agent_mode_changed`), each archive once with its reason, and Auto-mode stops. */
const onSummary: EmittedHandler = (ctx, payload, event) => {
  if (event === 'agents.summary') noteAutoBlocked(ctx, payload as Partial<AgentSummary>);
  const s = payload as { id?: string; mode?: PermissionMode; archived?: { reason: ArchiveReason } };
  const { modes, archived } = ctx.state;
  if (s.id && s.mode) {
    const m = modes.get(s.id);
    if (m?.now !== s.mode) {
      modes.set(s.id, { now: s.mode, ...(m ? { before: m.now } : {}) });
      capOldest(modes, 5000);
    }
  }
  if (event === 'agents.archived' && s.id && s.archived && archived.get(s.id) !== s.archived.reason) {
    archived.set(s.id, s.archived.reason);
    capOldest(archived, 5000);
    ctx.emit('agent_archived', { reason: s.archived.reason });
  }
};

export const agents: ObserverSection = {
  name: 'agents',
  commands,
  emitted: { 'agents.summary': onSummary, 'agents.archived': onSummary },
};
