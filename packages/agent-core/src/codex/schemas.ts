import { z } from 'zod';

/**
 * The parts of Codex's app-server protocol oIDE reads (ADR 0040). Every shape here was recorded from codex 0.172.0
 * (tools/codex-fixtures) and checked against `codex app-server generate-ts`. Objects pass unknown fields through:
 * Codex adds fields often, and a field oIDE does not use is never a reason to drop a message.
 */

/** `thread/start` and `thread/resume` responses: the thread and the settings it runs with. */
export const CodexThreadResult = z
  .object({
    thread: z.object({ id: z.string().min(1), cliVersion: z.string().optional() }).passthrough(),
    model: z.string().optional(),
    reasoningEffort: z.string().nullable().optional(),
  })
  .passthrough();
export type CodexThreadResult = z.infer<typeof CodexThreadResult>;

/** `turn/start` response: the turn Codex opened. */
export const CodexTurnStartResult = z.object({ turn: z.object({ id: z.string().min(1) }).passthrough() }).passthrough();

const CommandAction = z.object({ type: z.string(), command: z.string().optional(), path: z.string().nullable().optional() }).passthrough();
const FileUpdateChange = z.object({ path: z.string(), kind: z.object({ type: z.string() }).passthrough(), diff: z.string().optional() }).passthrough();

/** A thread item (`item/started`, `item/completed`). Only the kinds oIDE shows are typed; others pass as `other`. */
export const CodexItem = z.discriminatedUnion('type', [
  z.object({ type: z.literal('userMessage'), id: z.string() }).passthrough(),
  z.object({ type: z.literal('agentMessage'), id: z.string(), text: z.string(), phase: z.string().nullable().optional() }).passthrough(),
  z.object({ type: z.literal('reasoning'), id: z.string(), summary: z.array(z.string()).default([]), content: z.array(z.string()).default([]) }).passthrough(),
  z.object({ type: z.literal('plan'), id: z.string(), text: z.string() }).passthrough(),
  z
    .object({
      type: z.literal('commandExecution'),
      id: z.string(),
      command: z.string(),
      cwd: z.string().optional(),
      status: z.string(),
      commandActions: z.array(CommandAction).default([]),
      aggregatedOutput: z.string().nullable().optional(),
      exitCode: z.number().nullable().optional(),
    })
    .passthrough(),
  z.object({ type: z.literal('fileChange'), id: z.string(), status: z.string(), changes: z.array(FileUpdateChange).default([]) }).passthrough(),
  z
    .object({
      type: z.literal('mcpToolCall'),
      id: z.string(),
      server: z.string(),
      tool: z.string(),
      status: z.string(),
      arguments: z.unknown().optional(),
      result: z.object({ content: z.array(z.unknown()).default([]) }).passthrough().nullable().optional(),
      error: z.object({ message: z.string() }).passthrough().nullable().optional(),
    })
    .passthrough(),
  z.object({ type: z.literal('webSearch'), id: z.string(), query: z.string().optional() }).passthrough(),
  z.object({ type: z.literal('contextCompaction'), id: z.string() }).passthrough(),
]);
export type CodexItem = z.infer<typeof CodexItem>;

export const CodexItemNotification = z.object({ item: z.object({ type: z.string(), id: z.string() }).passthrough(), threadId: z.string(), turnId: z.string().optional() }).passthrough();

export const CodexDelta = z.object({ itemId: z.string(), delta: z.string(), threadId: z.string() }).passthrough();

/** `TurnError`: Codex's own classification in `codexErrorInfo` (a string, or an object keyed by the kind). */
export const CodexTurnError = z
  .object({
    message: z.string(),
    codexErrorInfo: z.union([z.string(), z.record(z.string(), z.unknown())]).nullable().optional(),
    additionalDetails: z.string().nullable().optional(),
  })
  .passthrough();
export type CodexTurnError = z.infer<typeof CodexTurnError>;

export const CodexTurnCompleted = z
  .object({ threadId: z.string(), turn: z.object({ id: z.string(), status: z.string(), error: CodexTurnError.nullable().optional() }).passthrough() })
  .passthrough();

/** `error` notification: `willRetry` true means Codex retries on its own (oIDE never does). */
export const CodexErrorNotification = z.object({ error: CodexTurnError, willRetry: z.boolean().default(false), threadId: z.string(), turnId: z.string().optional() }).passthrough();

const Breakdown = z
  .object({ totalTokens: z.number(), inputTokens: z.number(), cachedInputTokens: z.number().default(0), cacheWriteInputTokens: z.number().default(0), outputTokens: z.number(), reasoningOutputTokens: z.number().default(0) })
  .passthrough();
export const CodexTokenUsage = z
  .object({ threadId: z.string(), tokenUsage: z.object({ total: Breakdown, last: Breakdown, modelContextWindow: z.number().nullable().optional() }).passthrough() })
  .passthrough();
export type CodexTokenBreakdown = z.infer<typeof Breakdown>;

const Window = z.object({ usedPercent: z.number(), windowDurationMins: z.number().nullable().optional(), resetsAt: z.number().nullable().optional() }).passthrough();
/** `account/rateLimits/updated` (and `account/rateLimits/read`): the plan's usage windows. resetsAt is in seconds. */
export const CodexRateLimits = z
  .object({
    rateLimits: z
      .object({
        primary: Window.nullable().optional(),
        secondary: Window.nullable().optional(),
        planType: z.string().nullable().optional(),
        rateLimitReachedType: z.string().nullable().optional(),
      })
      .passthrough(),
  })
  .passthrough();
export type CodexRateLimits = z.infer<typeof CodexRateLimits>;

export const CodexPlanUpdated = z
  .object({ threadId: z.string(), plan: z.array(z.object({ step: z.string(), status: z.string() }).passthrough()).default([]) })
  .passthrough();

// ------------------------------------------------------------------ requests Codex sends to oIDE

export const CodexCommandApproval = z
  .object({
    threadId: z.string(),
    turnId: z.string().optional(),
    itemId: z.string(),
    approvalId: z.string().nullable().optional(),
    command: z.string().nullable().optional(),
    cwd: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
    commandActions: z.array(CommandAction).nullable().optional(),
    availableDecisions: z.array(z.unknown()).nullable().optional(),
  })
  .passthrough();

export const CodexFileChangeApproval = z
  .object({ threadId: z.string(), turnId: z.string().optional(), itemId: z.string(), reason: z.string().nullable().optional(), grantRoot: z.string().nullable().optional() })
  .passthrough();

/** An MCP elicitation. Codex asks before an MCP tool call this way (`_meta.codex_approval_kind: mcp_tool_call`). */
export const CodexElicitation = z
  .object({
    threadId: z.string(),
    serverName: z.string(),
    mode: z.string(),
    message: z.string().optional(),
    _meta: z
      .object({ codex_approval_kind: z.string().optional(), tool_name: z.string().optional(), tool_params: z.unknown().optional() })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();
export type CodexElicitation = z.infer<typeof CodexElicitation>;

/** `mcpServerStatus/list`: the MCP servers Codex loads, a page at a time (checked on 0.172.0; only the names are used). */
export const CodexMcpServerList = z
  .object({ data: z.array(z.object({ name: z.string() }).passthrough()), nextCursor: z.string().nullable().optional() })
  .passthrough();
