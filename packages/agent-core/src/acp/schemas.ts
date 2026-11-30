import { z } from 'zod';

/**
 * Agent Client Protocol v1 messages oIDE reads, as Antigravity's `agy acp` sends them (shapes
 * recorded from agy 1.5.20: tools/agy-fixtures/real-*.jsonl). Loose objects: new fields are kept and
 * ignored; a message that does not parse is logged and skipped, never thrown.
 */

export const AcpContentBlock = z.looseObject({ type: z.string(), text: z.string().optional() });
export type AcpContentBlock = z.infer<typeof AcpContentBlock>;

export const AcpInitializeResult = z.looseObject({
  protocolVersion: z.number(),
  agentCapabilities: z
    .looseObject({
      loadSession: z.boolean().optional(),
      promptCapabilities: z.looseObject({ image: z.boolean().optional(), embeddedContext: z.boolean().optional() }).optional(),
      sessionCapabilities: z.looseObject({ resume: z.unknown().optional(), load: z.unknown().optional() }).optional(),
      _meta: z.unknown().optional(),
    })
    .optional(),
  agentInfo: z.looseObject({ name: z.string().optional(), version: z.string().optional() }).optional(),
  authMethods: z.array(z.looseObject({ id: z.string(), name: z.string().optional() })).optional(),
});
export type AcpInitializeResult = z.infer<typeof AcpInitializeResult>;

const AcpMode = z.looseObject({ id: z.string(), name: z.string().optional(), description: z.string().optional() });
const AcpModel = z.looseObject({ modelId: z.string(), name: z.string().optional() });

/** `session/new`, `session/load` and `session/resume` results (load and resume carry no sessionId). */
export const AcpSessionResult = z.looseObject({
  sessionId: z.string().optional(),
  models: z.looseObject({ availableModels: z.array(AcpModel).default([]), currentModelId: z.string().optional() }).optional(),
  modes: z.looseObject({ availableModes: z.array(AcpMode).default([]), currentModeId: z.string().optional() }).optional(),
  configOptions: z.array(z.looseObject({ id: z.string(), category: z.string().optional(), currentValue: z.unknown().optional() })).optional(),
});
export type AcpSessionResult = z.infer<typeof AcpSessionResult>;

/** The plan agy reports in `session/new`'s `_meta.antigravity.tier` (agy 1.5.20: {name, id, upgradeUri}). */
export function agyPlanName(result: unknown): string | undefined {
  const tier = (result as { _meta?: { antigravity?: { tier?: { name?: unknown } } } } | undefined)?._meta?.antigravity?.tier;
  const name = tier && typeof tier === 'object' ? tier.name : undefined;
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : undefined;
}

export const AcpUsage = z.looseObject({
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  cachedReadTokens: z.number().optional(),
  cachedWriteTokens: z.number().optional(),
  thoughtTokens: z.number().optional(),
  totalTokens: z.number().optional(),
});
export type AcpUsage = z.infer<typeof AcpUsage>;

/** `session/prompt` result. stopReason: end_turn, max_tokens, max_turn_requests, refusal, cancelled. */
export const AcpPromptResult = z.looseObject({ stopReason: z.string(), usage: AcpUsage.optional() });
export type AcpPromptResult = z.infer<typeof AcpPromptResult>;

/**
 * A tool call as agy sends it in `tool_call`, `tool_call_update` and `session/request_permission`.
 * Besides the ACP fields agy adds `name` (its tool name: run_command, read_file, write_file,
 * edit_file, update_steps, `mcp_<server>_<tool>`) and `args`.
 */
export const AcpToolCall = z.looseObject({
  toolCallId: z.string(),
  name: z.string().optional(),
  title: z.string().optional(),
  kind: z.string().optional(),
  status: z.string().optional(),
  args: z.unknown().optional(),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(),
  content: z.array(z.looseObject({ type: z.string(), content: z.unknown().optional(), path: z.string().optional(), newText: z.string().optional(), oldText: z.string().nullable().optional() })).optional(),
  locations: z.array(z.looseObject({ path: z.string() })).optional(),
});
export type AcpToolCall = z.infer<typeof AcpToolCall>;

export const AcpUpdate = z.discriminatedUnion('sessionUpdate', [
  z.looseObject({ sessionUpdate: z.literal('agent_message_chunk'), content: AcpContentBlock, messageId: z.string().optional() }),
  z.looseObject({ sessionUpdate: z.literal('agent_thought_chunk'), content: AcpContentBlock, messageId: z.string().optional() }),
  z.looseObject({ sessionUpdate: z.literal('user_message_chunk'), content: AcpContentBlock }),
  AcpToolCall.extend({ sessionUpdate: z.literal('tool_call') }),
  AcpToolCall.extend({ sessionUpdate: z.literal('tool_call_update') }),
  z.looseObject({ sessionUpdate: z.literal('plan'), entries: z.array(z.looseObject({ content: z.string(), status: z.string().optional() })) }),
  z.looseObject({ sessionUpdate: z.literal('available_commands_update'), availableCommands: z.array(z.looseObject({ name: z.string(), description: z.string().optional() })) }),
  z.looseObject({ sessionUpdate: z.literal('current_mode_update'), currentModeId: z.string() }),
  z.looseObject({ sessionUpdate: z.literal('usage_update'), used: z.number(), size: z.number() }),
  z.looseObject({ sessionUpdate: z.literal('session_info_update'), title: z.string().nullable().optional() }),
  z.looseObject({ sessionUpdate: z.literal('config_option_update'), configOptions: z.array(z.looseObject({ id: z.string(), category: z.string().optional(), currentValue: z.unknown().optional() })) }),
]);
export type AcpUpdate = z.infer<typeof AcpUpdate>;

export const AcpSessionNotification = z.looseObject({ sessionId: z.string(), update: z.looseObject({ sessionUpdate: z.string() }) });

export const AcpPermissionOption = z.looseObject({ optionId: z.string(), name: z.string().optional(), kind: z.string() });
export type AcpPermissionOption = z.infer<typeof AcpPermissionOption>;

export const AcpRequestPermission = z.looseObject({
  sessionId: z.string(),
  toolCall: AcpToolCall,
  options: z.array(AcpPermissionOption),
});
export type AcpRequestPermission = z.infer<typeof AcpRequestPermission>;
