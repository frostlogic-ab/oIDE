import { z } from 'zod';

export const MODEL_FAMILY_VALUES = ['opus', 'sonnet', 'haiku', 'fable', 'gemini', 'gpt', 'custom', 'other'] as const;
export const ModelFamilyValue = z.enum(MODEL_FAMILY_VALUES);
export type ModelFamilyValue = z.infer<typeof ModelFamilyValue>;
/**
 * `opus`, `claude-opus-5-5`, `claude-opus-5-5[1m]` → `opus`; Antigravity's `gemini-…` slugs → `gemini`; Codex's
 * `gpt-…` slugs → `gpt` (recorded on codex 0.172.0: `gpt-6-luna`). Never the raw id of a custom model.
 */
export function modelFamilyOf(model: string | undefined, custom = false): ModelFamilyValue {
  if (custom) return 'custom';
  const m = /(opus|sonnet|haiku|fable|gemini)/i.exec(model ?? '');
  if (m) return m[1]!.toLowerCase() as ModelFamilyValue;
  return /^gpt-/i.test(model ?? '') ? 'gpt' : 'other';
}

/** Tool categories for permission answers. MCP tools are only ever `mcp` (never the server or tool name). */
export const TOOL_CATEGORIES = [
  'Bash',
  'Edit',
  'Write',
  'Read',
  'Search',
  'Web',
  'Task',
  'Plan',
  'Notebook',
  'Question',
  'mcp',
  'other',
] as const;
export const ToolCategory = z.enum(TOOL_CATEGORIES);
export type ToolCategory = z.infer<typeof ToolCategory>;
export function toolCategoryOf(toolName: string | undefined): ToolCategory {
  const t = toolName ?? '';
  // Claude Code names MCP tools `mcp__server__tool`; Antigravity `mcp_server_tool` (recorded on agy 1.5.20).
  if (t.startsWith('mcp_')) return 'mcp';
  // Antigravity's own tools (recorded on agy 1.5.20).
  if (t === 'run_command') return 'Bash';
  if (t === 'edit_file') return 'Edit';
  if (t === 'write_file') return 'Write';
  if (t === 'read_file') return 'Read';
  if (t === 'update_steps') return 'Plan';
  if (t === 'invoke_subagent') return 'Task';
  if (t === 'Bash' || t === 'BashOutput' || t === 'KillShell' || t === 'KillBash') return 'Bash';
  if (t === 'Edit' || t === 'MultiEdit') return 'Edit';
  if (t === 'Write') return 'Write';
  if (t === 'Read') return 'Read';
  if (t === 'Glob' || t === 'Grep' || t === 'LS') return 'Search';
  if (t === 'WebFetch' || t === 'WebSearch') return 'Web';
  if (t === 'Task' || t === 'Agent') return 'Task';
  if (t === 'ExitPlanMode' || t === 'TodoWrite') return 'Plan';
  if (t === 'NotebookEdit') return 'Notebook';
  if (t === 'AskUserQuestion') return 'Question';
  return 'other';
}

/** What kind of program held a worktree folder that could not be deleted (never its name or path). */
export const HOLDER_CATEGORIES = ['docker', 'editor', 'terminal', 'node', 'unknown'] as const;

/** Built-in command bar commands (renderer `lib/coreCommands.ts`). Extension commands are never sent. */
export const BUILTIN_COMMAND_IDS = [
  'oide.spawn',
  'oide.jumpToSession',
  'oide.nextNeedsYou',
  'oide.askAgent',
  'oide.go.wall',
  'oide.go.artifacts',
  'oide.go.files',
  'oide.files.search',
  'oide.go.sourceControl',
  'oide.go.vault',
  'oide.vault.unlock',
  'oide.go.marketplace',
  'oide.go.settings',
  'oide.go.usage',
  'oide.scope.all',
  'oide.openProject',
  'oide.cloneProject',
  'oide.newRepository',
  'oide.theme.next',
  'oide.agent.rename',
  'oide.agent.runAgain',
  'oide.agent.copyTranscript',
  'oide.wall.search',
  'oide.wall.switchView',
  'oide.notifications.snooze',
  'oide.shortcuts',
  'oide.setup',
] as const;

/** Built-in Claude Code CLI slash commands. Skills, plugin and MCP commands are sent as `other`, never by name. */
export const BUILTIN_SLASH_COMMANDS = [
  'compact',
  'context',
  'init',
  'clear',
  'cost',
  'review',
  'security-review',
  'pr-comments',
  'release-notes',
  'model',
  'memory',
  'status',
  'todos',
  'usage',
  'help',
  'agents',
  'hooks',
  'mcp',
  'permissions',
  'doctor',
  'export',
  'add-dir',
] as const;
export function slashCommandOf(command: string): (typeof BUILTIN_SLASH_COMMANDS)[number] | 'other' {
  const name = /^\/?([a-z][\w-]*)/i.exec(command.trim())?.[1]?.toLowerCase() ?? '';
  return (BUILTIN_SLASH_COMMANDS as readonly string[]).includes(name)
    ? (name as (typeof BUILTIN_SLASH_COMMANDS)[number])
    : 'other';
}

/**
 * Settings whose changes are counted (`setting_changed` carries the key, never the value). Keys not
 * listed here (custom models, techniques, permission rules, paths, the marketplace URL's value…) are
 * not reported at all.
 */
export const TELEMETRY_SETTING_KEYS = [
  'claude.cliPath',
  'claude.defaultMode',
  'claude.allowBypass',
  'claude.extraFlags',
  'antigravity.cliPath',
  'antigravity.defaultMode',
  'antigravity.allowBypass',
  'antigravity.extraFlags',
  'antigravity.defaultModel',
  'codex.cliPath',
  'codex.defaultMode',
  'codex.allowBypass',
  'codex.extraFlags',
  'codex.defaultModel',
  'spawn.defaultProvider',
  'models.defaultPresetId',
  'models.defaultEffort',
  'models.versions',
  'agents.maxRunning',
  'agents.worktreeLocation',
  'agents.cleanup',
  'agents.worktrees.pool',
  'agents.contextWarnAt',
  'agents.contextSuggestCompactAt',
  'agents.notifications',
  'agents.fetchIntervalMinutes',
  'agents.autoFixPrs',
  'agents.agentsCanStartAgents',
  'agents.collaboration.overlapNotices',
  'agents.verification.checks',
  'agents.verification.reviewer',
  'agents.verification.maxRounds',
  'agents.autopilot.usageCeiling',
  'agents.autopilot.startsPerDay',
  'agents.autopilot.reviewWip',
  'agents.autopilot.holdWhileMainFails',
  'agents.autopilot.maxTokens',
  'agents.autopilot.maxHours',
  'agents.autopilot.budgetHandStarted',
  'agents.autopilot.fixMain',
  'agents.autopilot.pool',
  'agents.autopilot.pick',
  'agents.autopilot.gateReserve',
  'agents.autopilot.triage',
  'agents.autopilot.models',
  'agents.autopilot.extensions',
  'agents.verification.reviewerCli',
  'agents.verification.reviewerOrder',
  'agents.verification.rerunFailedChecks',
  'agents.verification.rerunOnlyFailed',
  'agents.verification.reviewWhileChecking',
  'agents.verification.gateBatch',
  'agents.landing.mode',
  'agents.landing.openPr',
  'agents.landing.autoMerge',
  'agents.landing.keepCurrent',
  'agents.landing.localMerge',
  'agents.landing.batch',
  'permissions.defaults',
  'ui.accent',
  'ui.crashReports',
  'ui.filesLegendHidden',
  'editor.npmVersions',
  'editor.autoSave',
  'artifacts.keepVersions',
  'updates.channel',
  'updates.checkAutomatically',
  'updates.downloadAutomatically',
  'updates.installOnQuit',
  'marketplace.indexUrl',
  'keybindings',
  // Settings › Orchestrator (ADR 0059): which of its options people change; the key only, never the model, device, language or voice.
  'orchestrator.enabled',
  'orchestrator.provider',
  'orchestrator.model',
  'orchestrator.effort',
  'orchestrator.presentation',
  'orchestrator.driveSpeed',
  'orchestrator.voiceMode',
  'orchestrator.realtimeModel',
  'orchestrator.realtimeVoice',
  'orchestrator.pushToTalk',
  'orchestrator.tapSend',
  'orchestrator.wakeWord',
  'orchestrator.microphoneId',
  'orchestrator.microphoneLabel',
  'orchestrator.sttModel',
  'orchestrator.sttLanguage',
  'orchestrator.startOnPartial',
  'orchestrator.tapPauseMs',
  'orchestrator.speakReplies',
  'orchestrator.voice',
  'orchestrator.confirmSeconds',
  'orchestrator.bypassApprovals',
  'orchestrator.announceEvents',
  'orchestrator.announceScope',
] as const;
export type TelemetrySettingKey = (typeof TELEMETRY_SETTING_KEYS)[number];

/** Allow-listed setting keys a `settings.update` patch touches (most specific first, de-duplicated). */
export function settingKeysOf(patch: unknown): TelemetrySettingKey[] {
  const out = new Set<TelemetrySettingKey>();
  const walk = (v: unknown, path: string, depth: number) => {
    const hit = TELEMETRY_SETTING_KEYS.find((k) => k === path);
    if (hit) {
      out.add(hit);
      return;
    }
    if (depth >= 3 || !v || typeof v !== 'object' || Array.isArray(v)) return;
    for (const k of Object.keys(v as Record<string, unknown>))
      walk((v as Record<string, unknown>)[k], path ? `${path}.${k}` : k, depth + 1);
  };
  walk(patch, '', 0);
  return [...out];
}

/** npm-style package names (marketplace ids). Only sent for extensions from the official index. */
export const MarketplaceExtensionId = z
  .string()
  .regex(/^(?:@[a-z0-9][a-z0-9._-]{0,50}\/)?[a-z0-9][a-z0-9._-]{0,80}$/);

/** The extensions that ship with oIDE (`extensions/`), for events that may name only those. */
export const BuiltinExtensionId = z.enum(['@oide/ext-browser-preview', '@oide/ext-git', '@oide/ext-languages', '@oide/ext-spannercg', '@oide/ext-themes']);

/** CLI stream-json event types oIDE did not recognise (`system/foo`), counted per type. */
export const CliEventType = z.string().regex(/^[a-z][a-z0-9_]{0,39}(?:\/[a-z][a-z0-9_]{0,39})?$/);

/** Why `message_agent` refused a note (ADR 0049 amendment 2026-12-09): `agent_message_sent` sends it as an enum. */
export const AgentMessageRefusal = z.enum(['not_available', 'empty', 'too_long', 'self', 'unknown', 'other_project', 'not_branch_agent', 'sender_cap', 'rate', 'failed']);
export type AgentMessageRefusal = z.infer<typeof AgentMessageRefusal>;

/** Surfaces with a right-click menu (`useContextMenu` in @oide/ui). Add one per new right-click menu. */
export const CONTEXT_MENU_SURFACES = ['files_tab', 'files_tree', 'wall_project', 'review_file', 'wall_tile', 'wall_line', 'source_control_worktree', 'design_frame', 'design_asset', 'focus_tool_line', 'focus_message', 'artifacts_card', 'artifacts_folder', 'artifacts_grid', 'subagent', 'background_command', 'board_card', 'board_column', 'wall_sidebar_agent', 'focus_agent_list', 'wall_archived'] as const;
export type ContextMenuSurface = (typeof CONTEXT_MENU_SURFACES)[number];
