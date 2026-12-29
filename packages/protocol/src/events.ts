import { z } from 'zod';
import { AgentStatus, Effort, Id, MessageAttachments, PermissionRequest, ReviewSubmission, SubagentInfo, TodoItem, TokenUsage } from './agent.js';

/** Why a permission prompt ended without the person's answer (`permission-resolved`). */
export const PermissionResolvedReason = z.enum(['quit', 'expired']);
export type PermissionResolvedReason = z.infer<typeof PermissionResolvedReason>;

/** The transcript line for a prompt that ended `expired`; `summary` is what the prompt asked (`PermissionRequest.summary`). */
export const permissionExpiredText = (summary?: string): string => `The permission request expired before it was answered${summary ? `: ${summary}` : '.'}`;

/**
 * Normalized agent events. `packages/agent-core` parses raw CLI stream-json into these.
 * Raw CLI JSON is stored alongside (see store `events.raw`) so a newer parser can re-read old sessions.
 * Unknown CLI event types become `{ type: 'unknown' }` and are logged, never thrown.
 */

const base = {
  agentId: Id,
  /** Monotonic per agent. */
  seq: z.number().int().nonnegative(),
  ts: z.number(),
  /** Set when the event belongs to a subagent (the lead's Task tool_use id). */
  parentToolUseId: z.string().optional(),
};

export const AgentEvent = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('init'),
    sessionId: z.string(),
    model: z.string(),
    cwd: z.string(),
    tools: z.array(z.string()).default([]),
    mcpServers: z.array(z.object({ name: z.string(), status: z.string() })).default([]),
    permissionMode: z.string().optional(),
    cliVersion: z.string().optional(),
    /** The CLI's `slash_commands` (without the leading "/"), e.g. ["compact","context","init"]. Focus's `/` menu. */
    slashCommands: z.array(z.string()).optional(),
    /** The plan the CLI says the user is on (Antigravity: `_meta.antigravity.tier.name`, e.g. "Antigravity Starter Quota"). */
    planName: z.string().max(200).optional(),
  }),
  /** `attachments`: what oIDE sent with the message (images inline, files as their copies' relative paths). */
  /** `origin: 'oide'`: oIDE wrote this message (merge conflicts sent back to the agent), not the user. */
  /** `notice`: an `oide-notice` heads-up; Focus shows this one line instead of a message bubble (the text stays behind a disclosure). */
  z.object({
    ...base,
    type: z.literal('user-text'),
    text: z.string(),
    attachments: MessageAttachments.optional(),
    origin: z.literal('oide').optional(),
    notice: z.string().max(400).optional(),
  }),
  z.object({ ...base, type: z.literal('assistant-text'), messageId: z.string().optional(), text: z.string() }),
  z.object({ ...base, type: z.literal('thinking'), messageId: z.string().optional(), text: z.string() }),
  /** Partial streaming delta (from --include-partial-messages). Not persisted. */
  z.object({
    ...base,
    type: z.literal('partial'),
    messageId: z.string().optional(),
    kind: z.enum(['text', 'thinking', 'tool-input']),
    delta: z.string(),
  }),
  z.object({
    ...base,
    type: z.literal('tool-use'),
    toolUseId: z.string(),
    name: z.string(),
    input: z.unknown(),
  }),
  z.object({
    ...base,
    type: z.literal('tool-result'),
    toolUseId: z.string(),
    isError: z.boolean().default(false),
    content: z.string(),
    /** The command's exit code, when the CLI reports one with the result (Codex `exitCode`, agy `rawOutput.exit_code`). */
    exitCode: z.number().int().optional(),
    /** Claude Code: the call went on in the background under this task id (`tool_use_result.backgroundTaskId`). */
    backgroundTaskId: z.string().min(1).max(200).optional(),
  }),
  /**
   * Claude Code's Auto mode classifier blocked a tool call (CLI 2.1.333: an `is_error` tool_result with
   * `tool_result_meta` `non_execution_kind:"automode-blocked"`, wiki cli-integration › Auto mode denials). Follows the
   * call's `tool-result`. Never a person's deny, a rule deny or a prompt denied at quit. Claude Code only: Codex and
   * Antigravity have no Auto mode classifier, and their translators never emit it.
   */
  z.object({
    ...base,
    type: z.literal('auto-denied'),
    toolUseId: z.string(),
    tool: z.string().max(200),
    /** The same short text a permission prompt shows (`summarizeTool`), e.g. "Run curl … | sh". */
    summary: z.string().max(500),
  }),
  z.object({
    ...base,
    type: z.literal('usage'),
    messageId: z.string().optional(),
    model: z.string().optional(),
    usage: TokenUsage,
    /**
     * Token totals only: do not read the context size from it. Set for ACP agents, whose per-turn usage
     * sums every request of the turn; their context comes from `context-usage` (ACP `usage_update`).
     */
    totalsOnly: z.boolean().optional(),
  }),
  z.object({
    ...base,
    type: z.literal('result'),
    subtype: z.string(),
    isError: z.boolean(),
    durationMs: z.number().optional(),
    numTurns: z.number().optional(),
    totalCostUsd: z.number().optional(),
    text: z.string().optional(),
    usage: TokenUsage.optional(),
    /** Largest context window in the result's `modelUsage` (kept for older readers; prefer `contextWindows`). */
    contextWindow: z.number().optional(),
    /** Context window per model id from the result's `modelUsage` (authoritative over the table). */
    contextWindows: z.record(z.string(), z.number()).optional(),
    /** Set for local slash commands such as `/compact`. */
    localCommand: z.string().optional(),
    /** HTTP status of the API error that ended the turn (401, 404, 429, ...). */
    apiErrorStatus: z.number().nullable().optional(),
  }),
  /**
   * The CLI's own context count from `/context` (the synthetic assistant message's `context_usage`):
   * `used` tokens of `window`, as the CLI's context screen shows them. Authoritative refresh.
   */
  z.object({
    ...base,
    type: z.literal('context-usage'),
    used: z.number().nonnegative(),
    window: z.number().positive(),
    percentage: z.number().optional(),
    model: z.string().optional(),
    categories: z.array(z.object({ name: z.string(), tokens: z.number(), kind: z.string().optional() })).optional(),
  }),
  /** Permission mode changed (from a set_permission_mode control request or plan-mode exit). */
  z.object({ ...base, type: z.literal('mode-changed'), mode: z.string() }),
  /** The user picked another model or effort (`agents.setModel`); the next turn uses it. */
  z.object({ ...base, type: z.literal('model-changed'), model: z.string().min(1), effort: Effort.optional() }),
  /** `/compact` lifecycle: `started` on status=compacting, `done` on compact_boundary. */
  z.object({
    ...base,
    type: z.literal('compact'),
    phase: z.enum(['started', 'done', 'failed']),
    preTokens: z.number().optional(),
    postTokens: z.number().optional(),
  }),
  /** The CLI's own subagent task lifecycle (`system/task_started|task_progress|task_updated|task_notification`). */
  z.object({
    ...base,
    type: z.literal('subagent-task'),
    phase: z.enum(['started', 'progress', 'updated', 'notification']),
    /** The lead's Agent/Task tool_use id, when the CLI reports it. */
    toolUseId: z.string().optional(),
    taskId: z.string(),
    status: z.string().optional(),
    description: z.string().optional(),
    subagentType: z.string().optional(),
    summary: z.string().optional(),
    lastToolName: z.string().optional(),
    totalTokens: z.number().optional(),
    /** `local_bash` for a shell command, `local_agent` for a subagent (CLI 2.1.333). */
    taskType: z.string().max(64).optional(),
    /** `task_started.is_backgrounded`: the command runs on in the background. */
    backgrounded: z.boolean().optional(),
    /** `task_notification.output_file`: where the CLI writes the command's output. */
    outputFile: z.string().max(4096).optional(),
  }),
  /**
   * The CLI's live background tasks (`system/background_tasks_changed`): `count`, and since 2.1.333 the list itself
   * (REPLACE semantics: a task missing from it is gone). Events stored before carry only the count.
   */
  z.object({
    ...base,
    type: z.literal('background-tasks'),
    count: z.number().int().nonnegative(),
    tasks: z
      .array(z.object({ taskId: z.string().min(1).max(200), taskType: z.string().max(64).optional(), description: z.string().max(2000).optional() }))
      .max(500)
      .optional(),
  }),
  /** Plan usage from `rate_limit_event` with status allowed / allowed_warning (not a limit hit). */
  z.object({
    ...base,
    type: z.literal('plan-usage'),
    status: z.string(),
    window: z.string().optional(),
    utilization: z.number().optional(),
    resetsAt: z.number().optional(),
  }),
  z.object({ ...base, type: z.literal('status'), status: AgentStatus, detail: z.string().optional() }),
  /**
   * The agent went on in a new CLI session (`Supervisor.renewSession`, the orchestrator only): its context starts empty
   * from here, while the agent, its events and its totals stay. `previousSessionId`: the session it left, whose
   * transcript the CLI keeps. For the context report and debugging; Focus and the panel show nothing for it.
   */
  z.object({ ...base, type: z.literal('session-renewed'), sessionId: z.string().min(1), previousSessionId: z.string().min(1) }),
  z.object({ ...base, type: z.literal('permission-request'), request: PermissionRequest }),
  z.object({
    ...base,
    type: z.literal('permission-resolved'),
    requestId: z.string(),
    behavior: z.enum(['allow', 'deny']),
    /** Set when nobody answered it: `quit` = denied because oIDE was closing, `expired` = the CLI gave up waiting. */
    reason: PermissionResolvedReason.optional(),
  }),
  z.object({ ...base, type: z.literal('todos'), todos: z.array(TodoItem) }),
  z.object({ ...base, type: z.literal('subagent'), subagent: SubagentInfo }),
  z.object({ ...base, type: z.literal('review-submitted'), review: ReviewSubmission }),
  /** The agent named its task (`mcp__oide__set_title`), replacing the title made from the goal. */
  z.object({ ...base, type: z.literal('title-changed'), title: z.string().min(1).max(200), /** `user`: renamed in oIDE; absent: the agent named itself (`set_title`). */ by: z.enum(['agent', 'user']).optional() }),
  z.object({
    ...base,
    type: z.literal('rate-limit'),
    resetAt: z.number().optional(),
    message: z.string(),
  }),
  z.object({ ...base, type: z.literal('stderr'), text: z.string() }),
  z.object({ ...base, type: z.literal('exit'), code: z.number().nullable(), signal: z.string().nullable() }),
  z.object({
    ...base,
    type: z.literal('error'),
    message: z.string(),
    /** Machine-readable cause when known: `auth`, `model_not_found`, `api_error`, `spawn`, `protocol`. */
    code: z.string().optional(),
  }),
  z.object({ ...base, type: z.literal('unknown'), rawType: z.string() }),
]);
export type AgentEvent = z.infer<typeof AgentEvent>;
export type AgentEventType = AgentEvent['type'];

/** Distributive Omit so callers can build events without seq/ts. */
export type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type AgentEventDraft = DistributiveOmit<AgentEvent, 'seq' | 'ts' | 'agentId'>;

/**
 * The note Claude Code adds after a Read of an image it resized: `[Image: original 2600x1839, displayed
 * at 2296x1624. Multiply coordinates by 1.13 to map to original image.]`. CLI 2.1.333 sends it as its own
 * `user` message flagged `isSynthetic` (tools/fake-claude/fixtures/real-read-image.jsonl); it is the CLI
 * talking to the model, never the person, so it is never a user row.
 */
export const CLI_IMAGE_NOTE = /^\[Image: (original|source)[^\]]*\]$/;

/**
 * The user line Claude Code writes when its turn is interrupted: `[Request interrupted by user]`, or
 * `[Request interrupted by user for tool use]`. It is the CLI's, not the person's, so no transcript shows it as theirs.
 */
export const CLI_INTERRUPT_NOTE = /^\s*\[Request interrupted/;
