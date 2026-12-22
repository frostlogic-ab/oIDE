import {
  CliEventType,
  countBucket,
  durationBucket,
  tokenBucket,
  toolCategoryOf,
  type AgentEvent,
} from '@oide/protocol';
import { capOldest, type ObserverContext, type ObserverSection } from './state.js';

/**
 * Agent events (the `agentEvents` batcher): runs and their outcome, permission requests, titles,
 * merge conflicts resolved, driver errors and unknown CLI events. Never the CLI's text or tool inputs.
 */

type AgentEventType = AgentEvent['type'];
type AgentEventHandler<T extends AgentEventType> = (ctx: ObserverContext, e: Extract<AgentEvent, { type: T }>) => void;
export type AgentEventHandlers = { [T in AgentEventType]?: AgentEventHandler<T> };

const TERMINAL = new Set(['ready-for-review', 'done', 'error', 'stopped']);
/** Events that count as the run's first output. */
export const OUTPUT_EVENTS: ReadonlySet<string> = new Set(['partial', 'assistant-text', 'thinking', 'tool-use']);
const ERROR_CODES = new Set(['auth', 'model_not_found', 'api_error', 'spawn', 'protocol']);

export const agentEventHandlers: AgentEventHandlers = {
  status: (ctx, e) => {
    const { runs } = ctx.state;
    const run = runs.get(e.agentId);
    if (e.status === 'starting' || (e.status === 'running' && !run)) {
      if (!run) runs.set(e.agentId, { startedAt: e.ts, tokens: 0, subagents: new Set() });
    } else if (TERMINAL.has(e.status) && run) {
      runs.delete(e.agentId);
      const duration = Math.max(0, e.ts - run.startedAt);
      ctx.emit('agent_finished', {
        outcome: e.status as 'ready-for-review' | 'done' | 'error' | 'stopped',
        duration: durationBucket(duration),
        duration_ms: Math.min(duration, 86_400_000),
        ...(run.firstOutputAt !== undefined
          ? { first_output_ms: Math.min(Math.max(0, run.firstOutputAt - run.startedAt), 86_400_000) }
          : {}),
        subagents: countBucket(run.subagents.size),
        tokens: tokenBucket(run.tokens),
        ...(run.turns !== undefined ? { turns: countBucket(run.turns) } : {}),
        ...(run.errorCode ? { error_code: run.errorCode as 'auth' } : {}),
      });
    }
  },
  usage: (ctx, e) => {
    const run = ctx.state.runs.get(e.agentId);
    if (run) run.tokens += e.usage.input + e.usage.output;
  },
  subagent: (ctx, e) => {
    ctx.state.runs.get(e.agentId)?.subagents.add(e.subagent.id);
  },
  result: (ctx, e) => {
    const run = ctx.state.runs.get(e.agentId);
    if (run && e.numTurns !== undefined) run.turns = e.numTurns;
  },
  'title-changed': (ctx, e) => {
    // The duration only, never the title itself.
    const run = ctx.state.runs.get(e.agentId);
    if (run && !e.parentToolUseId) ctx.emit('agent_titled', { after: durationBucket(Math.max(0, e.ts - run.startedAt)) });
  },
  'review-submitted': (ctx, e) => {
    // Merge conflicts oIDE sent the agent (`git.askToResolve`, source control) are resolved once it submits.
    const { resolving } = ctx.state;
    const since = resolving.get(e.agentId);
    if (since === undefined || e.parentToolUseId) return;
    resolving.delete(e.agentId);
    ctx.emit('merge_conflict_resolved', { duration: durationBucket(Math.max(0, e.ts - since)) });
  },
  'permission-request': (ctx, e) => {
    // Matched by request id when the user answers (`agents.answerPermission`, agents).
    ctx.state.pending.set(e.request.requestId, {
      tool: toolCategoryOf(e.request.toolName),
      at: e.request.createdAt || e.ts,
    });
    capOldest(ctx.state.pending, 500);
  },
  'permission-resolved': (ctx, e) => {
    // Ended without the user: no `permission_answered`. A quit is not reported; an expired prompt is.
    if (!e.reason) return;
    const p = ctx.state.pending.get(e.requestId);
    ctx.state.pending.delete(e.requestId);
    if (e.reason === 'expired') ctx.emit('permission_expired', { tool: p?.tool ?? 'other', wait: durationBucket(p ? Math.max(0, e.ts - p.at) : 0) });
  },
  error: (ctx, e) => {
    const code = e.code && ERROR_CODES.has(e.code) ? e.code : 'other';
    const run = ctx.state.runs.get(e.agentId);
    if (run) run.errorCode = code;
    // Agent driver failures as error reports: the code only, never the CLI's message.
    const { errorCodeSeen } = ctx.state;
    const last = errorCodeSeen.get(code) ?? -Infinity;
    if (ctx.now() - last >= 10 * 60_000) {
      errorCodeSeen.set(code, ctx.now());
      ctx.error(
        { name: 'AgentError', message: `agent error: ${code}`, stack: '' },
        { source: 'agent', process: 'agent', handled: true, tags: { code } },
      );
    }
  },
  unknown: (ctx, e) => {
    const { unknownCounts } = ctx.state;
    const t = CliEventType.safeParse(e.rawType.toLowerCase());
    const key = t.success ? t.data : 'unparsed';
    if (unknownCounts.size < 50 || unknownCounts.has(key)) unknownCounts.set(key, (unknownCounts.get(key) ?? 0) + 1);
  },
};

/** One normalized agent event: output events mark the run's first output, the rest go to their handler. */
export function observeAgentEvent(ctx: ObserverContext, e: AgentEvent): void {
  if (OUTPUT_EVENTS.has(e.type)) {
    const run = ctx.state.runs.get(e.agentId);
    if (run && run.firstOutputAt === undefined) run.firstOutputAt = e.ts;
    return;
  }
  const handler = agentEventHandlers[e.type] as AgentEventHandler<AgentEventType> | undefined;
  handler?.(ctx, e);
}

/** Report the CLI event types oIDE did not recognise since the last call (top 5), then reset. */
export function flushUnknownCliEvents(ctx: ObserverContext): void {
  const { unknownCounts } = ctx.state;
  const top = [...unknownCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  unknownCounts.clear();
  for (const [event_type, count] of top)
    if (event_type !== 'unparsed') ctx.emit('cli_unknown_event', { event_type, count: Math.min(count, 1_000_000) });
}

export const agentEvents: ObserverSection = {
  name: 'agent-events',
  emitted: {
    // A removed agent's run is never finished.
    'agents.removed': (ctx, payload) => {
      const id = (payload as { agentId?: string }).agentId;
      if (id) ctx.state.runs.delete(id);
    },
  },
};
