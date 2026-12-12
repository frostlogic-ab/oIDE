import { z } from 'zod';
import { GateBatchEnd } from './gate-batch.js';
import { LOCAL_LANDING_HOLDS } from './local-landing.js';
import { AgentProvider, ArchiveReason, BaseConflictHeldReason, Effort, PermissionMode, WorkIn } from './agent.js';
import { ArtifactCreatedFrom, ArtifactKind, FigmaConnectorState } from './artifacts.js';
import { BoardPlanDesignSince, BoardPlanSource } from './board-plan.js';
import { AUTOPILOT_HOLD_REASONS } from './autopilot.js';
import { AUTOPILOT_PICKS, AUTOPILOT_POOL_BUCKETS } from './autopilot-pool.js';
import { ScriptRunner } from './scripts.js';
import { UpdateChannel, UpdateInstallTrigger, WhatsNewClose } from './updates.js';
import { WindowOpenTrigger } from './windows.js';
import { AppMenuItem } from './menu.js';
import { AgentSetupHow, TIP_IDS, TipId } from './settings.js';
import { VideoAspect } from './video-export.js';
import { VideoVoiceId } from './video-voices.js';

/**
 * Opt-in usage analytics and error reports (docs/wiki/pages/telemetry.md, ADR 0011).
 *
 * This file is the ONE allow-list. Main is the only sender: it drops any event whose name is not in
 * `TELEMETRY_EVENTS`, strips any property the event does not declare, and drops the event when a
 * declared property has a value outside its schema. Values are enums, booleans, bounded numbers and
 * buckets, never free text. To add an event: add it here (with the product question it answers),
 * emit it from main (or list it as `from: 'renderer'`), and add it to the wiki page in the same change.
 *
 * Never send: file paths, project / repo / branch names, agent titles or goals, prompts, model
 * output, tool inputs, commit messages, artifact contents, extension settings, env values, URLs the
 * user visits, Claude account information, or ids of custom / local extensions.
 */

// ------------------------------------------------------------------------------------ buckets

export const COUNT_BUCKETS = ['0', '1', '2-5', '6-20', '21-100', '100+'] as const;
export const CountBucket = z.enum(COUNT_BUCKETS);
export type CountBucket = z.infer<typeof CountBucket>;
export function countBucket(n: number): CountBucket {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 2) return '1';
  if (n <= 5) return '2-5';
  if (n <= 20) return '6-20';
  if (n <= 100) return '21-100';
  return '100+';
}

/** Where a Sketch was drawn: the prompt inputs that have Attach (components/SketchDialog.tsx). */
export const SKETCH_SURFACES = ['agent_panel', 'focus', 'plan', 'spawn', 'wall', 'new_artifact'] as const;
export const SketchSurface = z.enum(SKETCH_SURFACES);
export type SketchSurface = z.infer<typeof SketchSurface>;

export const DURATION_BUCKETS = ['<10s', '10s-1m', '1-5m', '5-15m', '15-60m', '1h+'] as const;
export const DurationBucket = z.enum(DURATION_BUCKETS);
export type DurationBucket = z.infer<typeof DurationBucket>;
export function durationBucket(ms: number): DurationBucket {
  const s = Number.isFinite(ms) ? ms / 1000 : 0;
  if (s < 10) return '<10s';
  if (s < 60) return '10s-1m';
  if (s < 300) return '1-5m';
  if (s < 900) return '5-15m';
  if (s < 3600) return '15-60m';
  return '1h+';
}

export const TOKEN_BUCKETS = ['<10k', '10k-100k', '100k-1M', '1M-10M', '10M+'] as const;
export const TokenBucket = z.enum(TOKEN_BUCKETS);
export type TokenBucket = z.infer<typeof TokenBucket>;
export function tokenBucket(n: number): TokenBucket {
  if (!Number.isFinite(n) || n < 10_000) return '<10k';
  if (n < 100_000) return '10k-100k';
  if (n < 1_000_000) return '100k-1M';
  if (n < 10_000_000) return '1M-10M';
  return '10M+';
}

export const MEMORY_BUCKETS = ['<256MB', '256-512MB', '512MB-1GB', '1-2GB', '2GB+'] as const;
export const MemoryBucket = z.enum(MEMORY_BUCKETS);
export type MemoryBucket = z.infer<typeof MemoryBucket>;
export function memoryBucket(bytes: number): MemoryBucket {
  const mb = Number.isFinite(bytes) ? bytes / (1024 * 1024) : 0;
  if (mb < 256) return '<256MB';
  if (mb < 512) return '256-512MB';
  if (mb < 1024) return '512MB-1GB';
  if (mb < 2048) return '1-2GB';
  return '2GB+';
}

/**
 * How the login shell answered when asked for its PATH at this start (an app opened from the Dock or
 * Finder gets launchd's PATH, without the folders the shell adds): its PATH had folders the
 * inherited one lacked (`added`) or none (`unchanged`), it did not answer in time (`timeout`) or at
 * all (`failed`), or it was not asked (`skipped`: Windows, development builds). With a PATH saved at
 * an earlier start (`shell_path_saved`), `timeout` and `failed` still leave the saved PATH in use.
 */
export const ShellPathOutcome = z.enum(['added', 'unchanged', 'timeout', 'failed', 'skipped']);
export type ShellPathOutcome = z.infer<typeof ShellPathOutcome>;

/** `2.1.325` → `2.1`; anything that is not a version → `unknown`. */
export const CliVersionBucket = z.string().regex(/^(?:\d{1,3}\.\d{1,3}|unknown|none)$/);
export function cliVersionBucket(v: string | undefined | null): string {
  const m = /^(\d{1,3})\.(\d{1,3})(?:\.|$)/.exec((v ?? '').trim());
  return m ? `${m[1]}.${m[2]}` : 'unknown';
}

/** Screen size rounded down to 100 px steps (`1920x1080` → `1900x1000`): enough for layout questions. */
export function screenBucket(width: number, height: number): string {
  const r = (n: number) =>
    Math.max(0, Math.min(99_900, Math.floor((Number.isFinite(n) ? n : 0) / 100) * 100));
  return `${r(width)}x${r(height)}`;
}

/** An app version such as `0.1.0` or `0.2.0-beta.3`. */
export const AppVersion = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.]{1,20})?$/);
/** An app version, or `unknown` when the running build's version string is not one. */
export const AppVersionValue = z.union([AppVersion, z.literal('unknown')]);
/** The running app version as sent on events: `0.5.1` stays `0.5.1`; anything else → `unknown`. */
export function appVersionValue(v: string | undefined | null): string {
  const t = (v ?? '').trim();
  return AppVersion.safeParse(t).success ? t : 'unknown';
}

// ------------------------------------------------------------------------------- enum helpers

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
  'oide.notifications.snooze',
  'oide.shortcuts',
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
  'agents.verification.reviewerCli',
  'agents.verification.reviewerOrder',
  'agents.verification.rerunFailedChecks',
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

/** CLI stream-json event types oIDE did not recognise (`system/foo`), counted per type. */
export const CliEventType = z.string().regex(/^[a-z][a-z0-9_]{0,39}(?:\/[a-z][a-z0-9_]{0,39})?$/);

// ---------------------------------------------------------------------------------- screens

/** Settings sections (renderer `screens/Settings/index.tsx`), for `/settings/<section>` pageviews. */
export const SETTINGS_SECTION_IDS = [
  'cli',
  'models',
  'antigravity',
  'codex',
  'agents',
  'tech',
  'perms',
  'projects',
  'artifacts',
  'ext',
  'keys',
  'look',
  'editor',
  'privacy',
  'updates',
  'diag',
] as const;
export const TELEMETRY_SCREENS = [
  'wall',
  'focus',
  'spawn',
  'source-control',
  'review',
  'files',
  'artifacts',
  'marketplace',
  'settings',
  'usage',
  'extension',
] as const;
export const TelemetryScreen = z.enum(TELEMETRY_SCREENS);
export type TelemetryScreen = z.infer<typeof TelemetryScreen>;

/** The synthetic pageview URL of a screen: `/wall`, `/settings/privacy`. Never ids or names. */
export function screenPath(screen: TelemetryScreen, section?: string): string {
  if (screen === 'settings')
    return (SETTINGS_SECTION_IDS as readonly string[]).includes(section ?? '')
      ? `/settings/${section}`
      : '/settings/cli';
  return `/${screen}`;
}
/** Every pageview path oIDE can send (docs and tests). */
export const TELEMETRY_PATHS: string[] = TELEMETRY_SCREENS.flatMap((s) =>
  s === 'settings' ? SETTINGS_SECTION_IDS.map((x) => `/settings/${x}`) : [`/${s}`],
);

// -------------------------------------------------------------------------------- catalogue

const Ms = z.number().int().min(0).max(86_400_000);
const SmallCount = z.number().int().min(0).max(10_000);

interface EventDef<S extends z.ZodObject> {
  /** Who may report it: main observes it itself, or the renderer reports it over `telemetry.track`. */
  from: 'main' | 'renderer';
  /** The product question this event answers (every event must answer one). */
  question: string;
  props: S;
}
/** Why `message_agent` refused a note (ADR 0049 amendment 2026-12-09): `agent_message_sent` sends it as an enum. */
export const AgentMessageRefusal = z.enum(['not_available', 'empty', 'too_long', 'self', 'unknown', 'other_project', 'not_branch_agent', 'sender_cap', 'rate', 'failed']);
export type AgentMessageRefusal = z.infer<typeof AgentMessageRefusal>;

const def = <S extends z.ZodObject>(d: EventDef<S>): EventDef<S> => d;

export const TELEMETRY_EVENTS = {
  app_started: def({
    from: 'main',
    question:
      'Which oIDE versions are people running, how fast does it start, on which CLI versions, and how big are real workspaces? Does oIDE find the CLI and the tools on the shell PATH by itself, or do people have to set the CLI path?',
    props: z.object({
      app_version: AppVersionValue,
      cold_start_ms: Ms,
      cli_found: z.boolean(),
      cli_version: CliVersionBucket,
      /** A CLI path is set in Settings › Claude Code (instead of finding `claude` by itself). */
      cli_path_set: z.boolean(),
      shell_path: ShellPathOutcome,
      /** Startup used the PATH saved at an earlier start (the shell had not answered in time, or failed). */
      shell_path_saved: z.boolean(),
      /** The Antigravity CLI (`agy`) was found, and its version (ADR 0030). */
      agy_found: z.boolean().optional(),
      agy_version: CliVersionBucket.optional(),
      /** The Codex CLI (`codex`) was found, and its version (ADR 0040). */
      codex_found: z.boolean().optional(),
      codex_version: CliVersionBucket.optional(),
      projects: CountBucket,
      agents: CountBucket,
    }),
  }),
  update_installed: def({
    from: 'main',
    question: 'Do people move to new versions, and from which ones?',
    props: z.object({ from_version: AppVersion, to_version: AppVersion }),
  }),
  update_install_started: def({
    from: 'main',
    question: 'How do people apply updates: from the header Update button, from Settings, or by quitting oIDE?',
    props: z.object({ trigger: UpdateInstallTrigger, channel: UpdateChannel }),
  }),
  whats_new_closed: def({
    from: 'main',
    question:
      "After an update, do people read What's new: do they close it at once, close it with Got it, or open the full changelog, and how many versions did it cover?",
    props: z.object({ via: WhatsNewClose, releases: CountBucket }),
  }),
  window_opened: def({
    from: 'main',
    question: 'Do people work in more than one oIDE window, how do they open the extra windows, and how many do they keep open?',
    props: z.object({ trigger: WindowOpenTrigger, windows: CountBucket }),
  }),
  update_checked: def({
    from: 'main',
    question:
      'Does auto-update work in the field: do checks find releases, and when they fail, is it a missing release, a missing update file or something else?',
    props: z.object({
      outcome: z.enum(['available', 'not_available', 'no_release', 'feed_missing', 'error']),
      channel: UpdateChannel,
    }),
  }),
  telemetry_opt_in: def({
    from: 'main',
    question:
      'Where do people opt in (the first-run prompt or Settings)? Sent only on opt-in, never on opt-out.',
    props: z.object({ source: z.enum(['prompt', 'settings']), errors: z.boolean() }),
  }),
  agent_spawned: def({
    from: 'main',
    question:
      'Which models, efforts, permission modes and isolation do people pick, and do they use parallel attempts and attachments?',
    props: z.object({
      model: ModelFamilyValue,
      effort: z.union([Effort, z.literal('default')]),
      strategy: z.enum(['single', 'subagent-model', 'routed']),
      mode: PermissionMode,
      work_in: WorkIn,
      attempts: z.number().int().min(1).max(6),
      has_attachments: z.boolean(),
      has_context: z.boolean(),
      techniques: SmallCount,
      extensions: SmallCount,
      /** The title is a stand-in from the goal; the agent is asked to name the task (set_title). */
      auto_title: z.boolean().optional(),
      /** Runs on an extra Claude Code account, not the CLI's default config (ADR 0021). */
      other_account: z.boolean().optional(),
      /** The agent CLI it runs on (ADR 0030). Unset on events from versions before providers. */
      provider: AgentProvider.optional(),
    }),
  }),
  agent_started_by_agent: def({
    from: 'main',
    question:
      'Do agents start other agents (ADR 0027), from which kind of agent, in which mode, for a board card, and how often is it refused (and why) or declined by the user?',
    props: z.object({
      /** The kind of agent that asked: an artifact agent of a board, of another artifact, or a worktree/folder agent. */
      by: z.enum(['board', 'artifact', 'agent']),
      /**
       * `denied`: the user said no in oIDE's prompt; `abandoned`: the prompt went away unanswered (the
       * call was dropped, the agent removed, oIDE quit); the others are main's refusals.
       */
      outcome: z.enum(['started', 'denied', 'abandoned', 'off', 'nested', 'limit', 'refused']),
      mode: PermissionMode.optional(),
      /** The agent asked to link the new agent to a board card. */
      card: z.boolean(),
    }),
  }),
  agent_setup: def({
    from: 'main',
    question:
      "How long does a new agent's worktree setup take, how often does it fail, and how much do reused or prewarmed worktrees save? (Never the command, a path or its output.)",
    props: z.object({
      /** How long the setup command ran. */
      ms: DurationBucket,
      how: AgentSetupHow,
      outcome: z.enum(['ok', 'failed']),
    }),
  }),
  agent_titled: def({
    from: 'main',
    question: 'Do agents asked to name their task do so, and how soon after they start?',
    props: z.object({ after: DurationBucket }),
  }),
  agent_finished: def({
    from: 'main',
    question:
      'How do agent runs end, how long do they take, how fast is the first output, and how many subagents and tokens do they use?',
    props: z.object({
      outcome: z.enum(['ready-for-review', 'done', 'error', 'stopped']),
      duration: DurationBucket,
      duration_ms: Ms,
      first_output_ms: Ms.optional(),
      subagents: CountBucket,
      tokens: TokenBucket,
      turns: CountBucket.optional(),
      error_code: z.enum(['auth', 'model_not_found', 'api_error', 'spawn', 'protocol', 'other']).optional(),
    }),
  }),
  permission_answered: def({
    from: 'main',
    question:
      'Which kinds of tools ask for permission, how do people answer, and how long do agents wait? When a plan is approved, do people let the agent edit automatically or ask before each edit?',
    props: z.object({
      decision: z.enum(['allow', 'always', 'deny']),
      tool: ToolCategory,
      wait: DurationBucket,
      /** Only when a plan (ExitPlanMode) is approved: the mode the agent implements it in. */
      implement_in: z.enum(['acceptEdits', 'default']).optional(),
    }),
  }),
  agent_merged: def({
    from: 'main',
    question:
      'How often does agent work get merged locally, and how often does it conflict? How often were uncommitted main-checkout files in the way (stashed, and put back or kept in the stash)? How long does Merge keep the person waiting?',
    props: z.object({
      result: z.enum(['merged', 'conflicts']),
      local_changes: z.enum(['none', 'stashed_restored', 'stashed_kept']).optional(),
      /** From the click's IPC call to Merge's answer (commit of leftovers, merge, archive; never the worktree delete). */
      duration_ms: Ms.optional(),
    }),
  }),
  merge_conflict_predicted: def({
    from: 'main',
    question:
      'How often does "Merge into main?" predict conflicts before merging, how many files, and how often are binary files or submodules involved? (Once per agent and pair of commits; never file names.)',
    props: z.object({ files: CountBucket, binary: z.boolean(), submodules: z.boolean() }),
  }),
  merge_conflict_sent_to_agent: def({
    from: 'main',
    question:
      'Do people hand merge conflicts back to the agent, from the prediction or from a merge that stopped, and does the agent have to be resumed or unarchived first?',
    props: z.object({
      source: z.enum(['prediction', 'merge']),
      files: CountBucket,
      agent: z.enum(['running', 'resumed', 'unarchived']),
    }),
  }),
  merge_conflict_resolved: def({
    from: 'main',
    question: 'How long does an agent take to resolve merge conflicts and submit for review again?',
    props: z.object({ duration: DurationBucket }),
  }),
  needs_person_flagged: def({
    from: 'main',
    question: 'How often does submitted work touch paths that always need a person, and which kind of rule catches it (built-in, global, project, package.json scripts, package.json dependencies)? Never a path, a pattern or a name.',
    props: z.object({
      files: CountBucket,
      built_in: z.boolean(),
      global: z.boolean(),
      project: z.boolean(),
      /** package.json: a script a check reaches, a lifecycle script, or any script when the reach is unknown. */
      scripts: z.boolean(),
      /** package.json: a dependency or package-manager field. */
      dependencies: z.boolean(),
      unreadable: z.boolean(),
    }),
  }),
  agent_discarded: def({
    from: 'main',
    question: 'How often is agent work thrown away rather than merged?',
    props: z.object({ worktree_deleted: z.boolean() }),
  }),
  agent_archived: def({
    from: 'main',
    question: 'Why do agents leave the Wall: merged, discarded, completed, or archived by hand?',
    props: z.object({ reason: ArchiveReason }),
  }),
  agent_unarchived: def({
    from: 'main',
    question: "Do people bring archived agents back to the Wall, and do they continue an artifact's earlier conversation from its Agent panel's History (`artifact`)?",
    props: z.object({ artifact: z.boolean() }),
  }),
  agent_deleted: def({
    from: 'main',
    question: 'Do people delete archived agents for good?',
    props: z.object({}),
  }),
  pr_opened: def({
    from: 'main',
    question:
      'How often does agent work leave as a pull request instead of a local merge, and how often did one already exist? Do new PRs follow the project conventions (agent draft or project template) or go up as the plain summary?',
    props: z.object({ existing: z.boolean(), draft: z.enum(['agent', 'template', 'plain', 'given']).optional() }),
  }),
  pr_pushed: def({
    from: 'main',
    question:
      'Do people send follow-up work to a pull request that is already open (Push to PR), how many commits at a time, and how often were there uncommitted files that oIDE committed first?',
    props: z.object({ commits: CountBucket, committed: z.boolean() }),
  }),
  changes_reverted: def({
    from: 'main',
    question: 'Do people throw away uncommitted changes in the main checkout from Source control (Revert…), how many files, and all of them or a pick?',
    props: z.object({ files: CountBucket, all: z.boolean() }),
  }),
  branch_switched: def({
    from: 'main',
    question: 'Do people change the branch of the main checkout from Source control, to an existing local branch, a remote one or a new one, and do uncommitted changes come along?',
    props: z.object({ source: z.enum(['local', 'remote', 'new']), carried: z.boolean() }),
  }),
  file_changes_discarded: def({
    from: 'main',
    question: 'Do people throw away changes from the Files tree (right click › Discard changes), in the main checkout or an agent worktree, and how many files at once?',
    props: z.object({ files: CountBucket, checkout: z.enum(['main', 'worktree']) }),
  }),
  project_pulled: def({
    from: 'main',
    question: 'Do people bring a project up to date from the Pull button in the Projects sidebar (after a background fetch) or from Source control?',
    props: z.object({ from: z.enum(['sidebar', 'source_control']) }),
  }),
  diverged_pulled: def({
    from: 'main',
    question: 'When main and its upstream have diverged, do people rebase or merge from oIDE, does it go through or conflict, and do they push straight after?',
    props: z.object({ strategy: z.enum(['rebase', 'merge']), outcome: z.enum(['ok', 'conflict']), pushed: z.boolean(), from: z.enum(['sidebar', 'source_control']) }),
  }),
  diverged_sent_to_agent: def({
    from: 'main',
    question: 'When combining a diverged main with its upstream conflicts, do people hand the conflicts to an agent, and how many files?',
    props: z.object({ files: CountBucket }),
  }),
  pr_view_opened: def({
    from: 'main',
    question: 'Do people follow the pull request of an agent from oIDE (View PR)?',
    props: z.object({}),
  }),
  pr_merged_detected: def({
    from: 'main',
    question: 'How often does oIDE see the pull request of an agent merged (and archive the agent)?',
    props: z.object({}),
  }),
  pr_checks_finished: def({
    from: 'main',
    question: "Do agents' pull requests pass CI, as oIDE sees the checks on the PR finish (the tile's CI indicator)?",
    props: z.object({ result: z.enum(['success', 'failure']) }),
  }),
  pr_autofix: def({
    from: 'main',
    question:
      "When an agent's pull request conflicts with its base or fails CI, how often does oIDE hand it back to the agent on its own, does the fix get pushed, how often does oIDE give up after repeated tries, how often did CI fail only on jobs that never ran (no runner, cancelled by another job's failure), and how often, and why, could an Autopilot agent's PR conflicts not be sent?",
    props: z.object({
      kind: z.enum(['conflicts', 'ci']),
      /** `not_run` (kind `ci`): every failed check produced no result about the code; no agent turn, one PR comment. */
      outcome: z.enum(['sent', 'pushed', 'push_failed', 'gave_up', 'not_run', 'held']),
      attempt: CountBucket,
      /** On `held` (kind `conflicts`, Autopilot agents): why the conflicts could not be sent; once per PR head and reason. */
      reason: z.enum(['budget', 'gate', 'resume_blocked', 'status']).optional(),
      /** On `pushed`: the fix was Verified first (false: a conflict fix pushed before its reviewer, or no gate). */
      verified: z.boolean().optional(),
    }),
  }),
  merge_conflict_auto: def({
    from: 'main',
    question:
      'When keeping a branch current or local landing merges main in and it conflicts, how often is every conflicted hunk one where both sides only added lines (resolved by keeping both, no agent turn), and how often does it still need the agent? How many hunks? (Never file names.)',
    props: z.object({
      outcome: z.enum(['resolved', 'needs_agent']),
      /** Conflicted hunks found (resolved, or classified before one that was not add/add). */
      hunks: CountBucket,
    }),
  }),
  gate_preflight: def({
    from: 'main',
    question:
      'For work that lands on its own, how often is a submitted branch already conflicting with what it lands on when the verification gate starts (conflicts sent to the agent before any check or reviewer runs, or kept both with no agent turn), how often is it behind but clean, and how often can the pre-flight not tell?',
    props: z.object({
      /**
       * `clean`: current with what it lands on. `behind_clean`: behind, merges cleanly (the checks run as before).
       * `conflicts_sent`: the conflicts went to the agent as the gate's round. `kept_both`: both sides only added
       * lines, kept both, then the checks ran. `error`: git could not tell (the checks ran as before).
       */
      outcome: z.enum(['clean', 'behind_clean', 'conflicts_sent', 'kept_both', 'error']),
    }),
  }),
  branch_kept_current: def({
    from: 'main',
    question:
      'With Settings › Agents › Keep branches current with main on (or for work that lands on its own), how often does oIDE merge main into a waiting branch cleanly, and how often does it find conflicts: offered to a person, sent back as a gated round, or held (and why) so the send waits for a later round?',
    props: z.object({
      /**
       * `merged`: main merged in cleanly. `conflicts`: conflicts offered to a person (Ask to resolve).
       * `conflicts_sent`: sent to the agent as a gated round. `conflicts_held`: the send could not happen yet (`reason`).
       */
      outcome: z.enum(['merged', 'conflicts', 'conflicts_sent', 'conflicts_held']),
      /** The branch has an open pull request (merged with `origin/<base>`). */
      pr: z.boolean(),
      /** Conflicts only: the verification gate sent them to the agent as a round (else Ask to resolve is offered). */
      gated: z.boolean(),
      /** `conflicts_held` only: why the send waits (`gave_up`: tried `maxRounds` times on one commit of main). */
      reason: z.enum([...BaseConflictHeldReason.options, 'gave_up']).optional(),
    }),
  }),
  pr_auto_opened: def({
    from: 'main',
    question:
      'With Settings › Agents › Open pull requests on their own on, how often does oIDE open a pull request (or push to the open one) for work that reached Verified, and how often does gh refuse?',
    props: z.object({
      outcome: z.enum(['opened', 'pushed', 'failed']),
    }),
  }),
  pr_auto_merge: def({
    from: 'main',
    question:
      'With Settings › Projects › Ask the forge to merge verified pull requests on, how often does oIDE ask GitHub to auto-merge, refuse because the base branch requires nothing, hold because main is red, turn auto-merge off for unverified work, hit a gh error, and see the PR merged?',
    props: z.object({
      outcome: z.enum(['requested', 'refused_unprotected', 'held_main_red', 'turned_off_stale', 'error', 'merged']),
    }),
  }),
  landing_mode_changed: def({
    from: 'main',
    question:
      'Which landing mode do people choose per project in Settings › Projects › How work lands (Manual, Pull request, Merge into main), and how often do they change it?',
    props: z.object({
      mode: z.enum(['manual', 'pull_request', 'merge_main']),
    }),
  }),
  local_landing: def({
    from: 'main',
    question:
      'With Settings › Projects › Merge Verified work into main on this machine on, how often does the queue merge (and push) verified work, how often do the checks fail on main merged in, how often does main conflict (and how often the agent is sent the conflicts on its own) or a push fail, how often does the remote move between building the merge and pushing it, how often does the project folder follow a landing and how often does it stay behind (local changes or commits), how often does a person revert a merge, how often does the queue hold (why, and with how much Verified work waiting), and how often does it retry work skipped for a reason that clears?',
    props: z.object({
      outcome: z.enum(['merged', 'pushed', 'push_failed', 'checks_failed', 'conflicts', 'blocked_uncommitted', 'failed', 'reverted', 'held', 'retried', 'checkout_followed', 'checkout_behind', 'remote_moved']),
      /** Conflicts only: the verification gate sent them to the agent as a round (else Ask to resolve is offered). */
      gated: z.boolean().optional(),
      /** `held` only (once per hold, when it starts): why the project's queue holds. */
      reason: z.enum(LOCAL_LANDING_HOLDS).optional(),
      /** `held` only: how many Verified agents wait in the project's queue. */
      queued: CountBucket.optional(),
    }),
  }),
  local_landing_batch: def({
    from: 'main',
    question:
      'When the merge queue checks several Verified changes together, how often does the batch land, fail its checks, get abandoned (a member changed, a person or git stopped it) or find the remote moved; how many changes are in it, how long does the check take, and how often was its tree already checked (a gate batch passed on it) so no check ran? One event per batch.',
    props: z.object({
      outcome: z.enum(['landed', 'failed', 'abandoned', 'remote_moved']),
      size: CountBucket,
      /** From the batch being built to its answer (waiting for the machine included), or to when it was dropped. */
      check_ms: DurationBucket,
      /** The answer was one kept for this exact tree (checked-trees.ts): no check ran. */
      reused: z.boolean(),
    }),
  }),
  gate_batch: def({
    from: 'main',
    question:
      'Does checking several submissions together (ADR 0050) pay off: how often does a gate batch pass, fail and have its culprit found, fail where main fails too, fail only together, fall back to everyone alone or get cancelled; how many submissions are in it, how many check runs did it cost (the hunt for a culprit included), how long from taking its slot to its last answer, and how long had its members waited before it started? One event per batch, once its hunt is over.',
    props: z.object({
      outcome: GateBatchEnd,
      size: CountBucket,
      /** Check runs it cost: its own, each smaller group's and each member's own run while its culprit was looked for. */
      runs: CountBucket,
      /** From the batch taking its slot to its last member's answer (the hunt included), or to when it ended. */
      check_ms: DurationBucket,
      /** The longest wait of its members in the gate queue before it started (held for more submissions, or a slot). */
      held_ms: DurationBucket,
    }),
  }),
  local_landing_time: def({
    from: 'main',
    question:
      'How long does Verified work take to land through the merge queue (Verified to merged, and pushed), and how much of that is the checks on main merged in and how much the queue holding? One event per landing.',
    props: z.object({
      total: DurationBucket,
      checking: DurationBucket,
      holding: DurationBucket,
    }),
  }),
  checks_run: def({
    from: 'main',
    question:
      "How often does oIDE run a project's own checks on an agent's work (on submit or by hand), how many checks do projects declare, how often do they pass, fail, time out or get cancelled, how often a failure looks like an overloaded machine rather than the code, how long runs wait for the machine, how many only passed on a rerun (flaky), how many reruns ran only the failing test files instead of the whole check, and how often the fast checks run alone before a gate batch stop bad work from joining it?",
    props: z.object({
      trigger: z.enum(['submit', 'manual']),
      /** `environment`: it failed, but like the machine, not the code (timeouts, far slower than usual, load errors only). */
      outcome: z.enum(['passed', 'failed', 'timed_out', 'cancelled', 'environment']),
      /** How long it waited in the queue for a slot and for the machine to have room. */
      waited_ms: Ms.optional(),
      checks: CountBucket,
      /** Checks that failed, then passed when the gate ran them once more (0 for manual runs). */
      flaky: CountBucket,
      /** Checks the gate reran by their failing test files only (`rerunFiles`), not as a whole. */
      file_reruns: CountBucket,
      /**
       * Gate batches › Fast checks first: `ended` the run ended in its fast checks alone (one failed, or it was cancelled
       * there); `passed` its fast checks passed alone first, then the whole list ran (in a batch or alone). Unset otherwise.
       */
      fast_first: z.enum(['ended', 'passed']).optional(),
    }),
  }),
  checks_list_changed: def({
    from: 'main',
    question:
      "When a person saves or accepts a changed checks list, how often does work already wait at the gate (its runs take the new list over) and how many working agents are told of the new list? Never a check's name or command.",
    props: z.object({
      how: z.enum(['saved', 'accepted']),
      /** Queued check runs of the project at that moment. */
      queued: CountBucket,
      /** Agents told because their prompt listed other checks. */
      builders: CountBucket,
    }),
  }),
  pr_checks_opened: def({
    from: 'main',
    question: "Do people open a pull request's CI checks from the tile's CI indicator?",
    props: z.object({}),
  }),
  chat_link_opened: def({
    from: 'main',
    question: 'Do people follow links from the chat to the system browser, and how often to a site off the allow-list (they confirmed a dialog first)?',
    props: z.object({
      /** The site was off the allow-list: main asked and the person chose Open link. */
      asked: z.boolean(),
    }),
  }),
  leftovers_cleaned: def({
    from: 'main',
    question:
      'Do people clean up leftover agent branches and worktree folders (Settings › Projects), with which action (one row, Delete merged branches, Remove orphan folders), how many at once, and do they confirm deleting unmerged commits?',
    props: z.object({
      action: z.enum(['row', 'merged', 'orphan-folders']),
      branches: CountBucket,
      folders: CountBucket,
      failed: CountBucket,
      unmerged: z.boolean(),
    }),
  }),
  worktree_delete_failed: def({
    from: 'main',
    question:
      'How often can a worktree folder not be deleted, and what kind of program holds it (Docker Desktop, an editor, a terminal, a Node process)?',
    props: z.object({ holder: z.enum(HOLDER_CATEGORIES) }),
  }),
  worktree_delete_retried_ok: def({
    from: 'main',
    question: 'Does the background retry finish removing worktree folders, and after how many tries?',
    props: z.object({ attempts: CountBucket }),
  }),
  worktree_pool: def({
    from: 'main',
    question:
      "Do warm worktrees pay off: how many finished agents' worktrees are kept ready, how many new agents start in one, and how often can one not be kept or used (the agent then gets a fresh worktree)? Does preparing them ahead pay off: how many are prepared, refreshed, failed or stopped, and how many prepared ones does an agent take (prewarmed)?",
    props: z.object({ event: z.enum(['kept', 'keep_failed', 'reused', 'reuse_failed', 'prepared', 'refreshed', 'prepare_failed', 'prepare_stopped']), /** With `reused` and `reuse_failed`: oIDE had prepared it, no agent worked in it before. */ prewarmed: z.boolean().optional() }),
  }),
  agent_mode_changed: def({
    from: 'main',
    question:
      'Do people change the permission mode of an agent after it started, and between which modes (Plan, then Manual after the plan is approved, then Auto or Bypass)?',
    props: z.object({ from: z.union([PermissionMode, z.literal('unknown')]), to: PermissionMode }),
  }),
  compact_requested: def({
    from: 'main',
    question: 'Do people compact context by hand (the context ring, /compact)?',
    props: z.object({}),
  }),
  slash_command_used: def({
    from: 'main',
    question: 'Which built-in CLI slash commands are used from the composer?',
    props: z.object({ command: z.enum([...BUILTIN_SLASH_COMMANDS, 'other']) }),
  }),
  plan_feedback_sent: def({
    from: 'main',
    question: "Do people comment on an agent's plan in the Plan tab, and how many comments go at once?",
    props: z.object({ comments: CountBucket, has_note: z.boolean() }),
  }),
  attachments_sent: def({
    from: 'main',
    question: 'Do people attach images and files to prompts, and where?',
    props: z.object({
      where: z.enum(['spawn', 'message']),
      images: z.number().int().min(0).max(50),
      files: z.number().int().min(0).max(50),
    }),
  }),
  artifacts_attached: def({
    from: 'main',
    question:
      'Do people hand an agent several artifacts in one message, and how many? `message`: a message to a running agent; `artifact_start`: the first message of an artifact conversation (the Agent panel start composer).',
    props: z.object({ where: z.enum(['message', 'artifact_start']), count: CountBucket }),
  }),
  sketch_attached: def({
    from: 'renderer',
    question:
      'Do people draw what they mean (Sketch next to Attach) instead of describing it, where, how much do they draw, and do they go back to edit a sketch before sending?',
    props: z.object({ surface: SketchSurface, elements: CountBucket, edited: z.boolean() }),
  }),
  sketch_discarded: def({
    from: 'renderer',
    question: 'How often is a started sketch thrown away (Discard after Esc or Cancel), and where?',
    props: z.object({ surface: SketchSurface }),
  }),
  file_search_used: def({
    from: 'main',
    question:
      'Is Files search used (quick open by name, content search, replace), and does it find anything?',
    props: z.object({
      kind: z.enum(['name', 'content', 'replace']),
      results: CountBucket,
      queries: SmallCount,
      regex: z.boolean().optional(),
      engine: z.enum(['git-grep', 'scan', 'mixed']).optional(),
    }),
  }),
  files_markdown_view: def({
    from: 'renderer',
    question: 'Do people read Markdown files in the Files preview or switch to editing them beside it, and with the button or the shortcut?',
    props: z.object({
      view: z.enum(['preview', 'edit']),
      via: z.enum(['button', 'shortcut']),
      /** Which kind of previewed file (absent before SVG previews existed: Markdown). */
      file: z.enum(['markdown', 'svg']).optional(),
    }),
  }),
  files_image_opened: def({
    from: 'renderer',
    question: 'Do people open images in the Files viewer, and which formats?',
    props: z.object({ format: z.enum(['png', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg']) }),
  }),
  files_image_edited: def({
    from: 'renderer',
    question: 'Are the Files image tools used (crop, resize, convert, optimize for web), to which format, and do people save a copy or replace the original?',
    props: z.object({
      source: z.enum(['raster', 'svg']),
      format: z.enum(['png', 'jpeg', 'webp', 'ico']),
      cropped: z.boolean(),
      resized: z.boolean(),
      converted: z.boolean(),
      optimized: z.boolean(),
      target: z.enum(['copy', 'replace']),
    }),
  }),
  files_diff_view: def({
    from: 'renderer',
    question: 'When a changed file opens on its changes in Files, do people read them unified, side by side, or switch to the plain editor?',
    props: z.object({ view: z.enum(['off', 'unified', 'split']) }),
  }),
  files_opened_from_outside: def({
    from: 'main',
    question: 'Do people open files in oIDE from the file manager or Files › Open file…, which kinds, and are they inside a project or loose files?',
    props: z.object({ source: z.enum(['shell', 'dialog']), kind: z.enum(['javascript', 'typescript', 'html', 'css', 'markdown', 'other']), in_project: z.boolean() }),
  }),
  files_dependency_upgrade: def({
    from: 'renderer',
    question: 'Do people use the newer-version hints in package.json to start an upgrade agent, and for which size of upgrade?',
    props: z.object({
      /** How far the latest version is ahead of the one package.json asks for. */
      bump: z.enum(['major', 'minor', 'patch', 'prerelease']),
      via: z.enum(['click', 'menu']),
    }),
  }),
  files_problem_fix: def({
    from: 'renderer',
    question: 'Do people hand language-server problems to an agent ("Fix with an agent"), from where, one problem or a whole file, and how severe are they?',
    props: z.object({
      /** row: a Problems row; all: the Problems header; editor / editor_all: the editor's quick fix (the problems under the cursor, or the whole file). */
      via: z.enum(['row', 'all', 'editor', 'editor_all']),
      /** The most severe problem handed over. */
      severity: z.enum(['error', 'warning', 'info', 'hint']),
      problems: CountBucket,
    }),
  }),
  file_managed: def({
    from: 'main',
    question: 'Do people manage files from the Files tree (new, rename, copy, move, delete), and which actions?',
    props: z.object({
      action: z.enum(['create_file', 'create_folder', 'rename', 'copy', 'move', 'delete']),
      /** The copy or move went to another checkout (main ↔ an agent worktree). */
      crossCheckout: z.boolean().optional(),
    }),
  }),
  script_run: def({
    from: 'main',
    question: 'Do people run project scripts from Files › Run, and for which kinds of project (npm, pnpm, make, cargo…)?',
    props: z.object({
      /** The tool that runs it, from a fixed list (never the script name or its command). */
      runner: ScriptRunner,
    }),
  }),
  language_server_started: def({
    from: 'main',
    question: 'Do the Files editor language servers start for people, for which languages, and how often is the server simply not installed?',
    props: z.object({
      /** The built-in Languages extension's language, from a fixed list; any other extension's is `other`. */
      language: z.enum(['typescript', 'python', 'rust', 'go', 'c_cpp', 'css', 'html', 'json', 'yaml', 'shell', 'other']),
      outcome: z.enum(['running', 'not_installed', 'failed']),
    }),
  }),
  language_server_install: def({
    from: 'renderer',
    question: "When a language server is not installed, do people let oIDE install it (from the prompt or the server menu), or say Don't ask again?",
    props: z.object({ choice: z.enum(['install', 'declined']), via: z.enum(['prompt', 'menu']) }),
  }),
  artifact_created: def({
    from: 'main',
    question:
      'Do people make artifacts in oIDE (New artifact › Create) more than they import them, which kinds, do they keep them in the repo or personal, and do designs start from a reference, a sketch or a whiteboard instead of a blank page?',
    props: z.object({ kind: ArtifactKind, location: z.enum(['repo', 'app_data']), from: ArtifactCreatedFrom }),
  }),
  artifact_imported: def({
    from: 'main',
    question:
      'How do people bring artifacts in (a link with pasted content, one exported file, several files, a folder), which kinds, and how many are React?',
    props: z.object({
      source: z.enum(['link_content', 'file', 'files', 'folder']),
      kind: ArtifactKind,
      linked: z.boolean(),
      format: z.enum(['html', 'react', 'svg', 'markdown', 'excalidraw', 'kanban']),
      /** Files in the new artifact (multi-file imports, ADR 0014). */
      files: CountBucket.optional(),
    }),
  }),
  artifact_import_refused: def({
    from: 'main',
    question: 'Why are imports refused before anything is created (no content, a bad link, the wrong kind, too big, a file name that is not allowed)?',
    props: z.object({ reason: z.enum(['no_content', 'bad_link', 'wrong_kind', 'too_large', 'stub_content', 'bad_path', 'other']) }),
  }),
  figma_connector_checked: def({
    from: 'main',
    question:
      'When people paste a Figma link in New artifact, is the Figma connector of their Claude Code CLI there (connected, waiting for sign-in, failing or missing), and do they press Check again after fixing it (ADR 0047)?',
    props: z.object({ state: FigmaConnectorState, refresh: z.boolean() }),
  }),
  artifact_retrieval_started: def({
    from: 'main',
    question: 'How often do people have an agent retrieve a linked artifact (a new link, Update, Retry), of which kind, and from where (a claude.ai link or a Figma frame, ADR 0047)?',
    props: z.object({ trigger: z.enum(['import', 'update', 'retry']), kind: ArtifactKind, source: z.enum(['claude', 'figma']) }),
  }),
  artifact_retrieval_finished: def({
    from: 'main',
    question:
      'Do agent retrievals of claude.ai artifacts work: how many end ready, fail (no tool can read the link, bad files), are cancelled, or lose their agent, and how many files do they bring?',
    props: z.object({
      trigger: z.enum(['import', 'update', 'retry']),
      outcome: z.enum(['ready', 'failed', 'cancelled', 'agent_stopped']),
      kind: ArtifactKind,
      files: CountBucket,
    }),
  }),
  issues_synced: def({
    from: 'main',
    question:
      'Do boards bring GitHub issues in as cards (kanban-boards.md › Sources): how often a sync runs, how often it fails or cannot run (gh missing, offline, untrusted project), and how many cards one adds?',
    props: z.object({ outcome: z.enum(['ok', 'error', 'unavailable']), added: CountBucket }),
  }),
  main_ci_watch: def({
    from: 'main',
    question:
      "Main stays green (autopilot.md): how often does the latest CI run on a project's default branch turn red (oIDE adds a card) and green again? Sent once per change, per workflow.",
    props: z.object({ outcome: z.enum(['red', 'green']) }),
  }),
  autopilot_toggled: def({
    from: 'main',
    question: 'Do people switch Autopilot (ADR 0039) on for their boards, and do they switch it off again?',
    props: z.object({ enabled: z.boolean() }),
  }),
  autopilot_start: def({
    from: 'main',
    question:
      'Does Autopilot (ADR 0039) start agents for approved cards, and when it holds back, which line of the governor holds it (a full slot, a rate limit, the usage ceiling, the daily cap, the review limit, Pause, nothing approved)? A hold is sent once per change of reason per board. How often does a start pass over cards of the same priority that name files running work touches (`reordered`, started only)? Do people let Autopilot pick from a pool of CLIs and accounts (`pick`), how big is it (`pool`: 1, 2, 3+), and how often does the whole pool hold? Never which accounts.',
    props: z.object({
      outcome: z.enum(['started', 'held']),
      reason: z.enum(AUTOPILOT_HOLD_REASONS).optional(),
      reordered: z.boolean().optional(),
      pick: z.enum(AUTOPILOT_PICKS).optional(),
      pool: z.enum(AUTOPILOT_POOL_BUCKETS).optional(),
    }),
  }),
  autopilot_main_hold: def({
    from: 'main',
    question:
      'Autopilot holding while main fails a check (autopilot.md): how does a hold end (the checks pass on the same tip, main moved, the check list changed) and do people use Check main again, with what answer? Sent when a hold starts, when it ends, and per Check main again; never the project, the check or the commit.',
    props: z.object({
      kind: z.enum(['started', 'ended', 'check_again']),
      outcome: z.enum(['passing', 'tip_moved', 'list_changed', 'failing', 'unknown', 'none']).optional(),
    }),
  }),
  main_fix: def({
    from: 'main',
    question:
      'Main fails: does Autopilot fix main on its own (autopilot.md › Fix main on its own)? How often does oIDE start a fixer agent, does its fix land, does it fail (the gate gave up, its budget ran out, it errored or was discarded), or does it wait for a person to land it? And which red signal brought it (a declared check failing on main, red CI on main, or both on the same commit): does fixing red CI work as well? Sent once per step of a fixer; never the project, the check, the workflow, the commit or the agent.',
    props: z.object({ outcome: z.enum(['started', 'landed', 'failed', 'waiting_person']), source: z.enum(['checks', 'ci', 'both']) }),
  }),
  autopilot_budget_hit: def({
    from: 'main',
    question:
      'How often does an unattended card (Autopilot, a schedule, or by hand with the option on) go over its budget per card (autopilot.md › Budget per card), and is it the token cap or the working time that stops it? One event per hit; never the card, its tokens or its time.',
    props: z.object({ kind: z.enum(['tokens', 'time']) }),
  }),
  autopilot_readiness_opened: def({
    from: 'renderer',
    question:
      'Do people open Autopilot readiness (autopilot.md › Setup), from where (the header link, the switch when a station is missing, Columns and properties, the board menu), and how many of its eleven stations are ready when they do?',
    props: z.object({ from: z.enum(['header', 'switch', 'board_settings', 'menu']), ready: z.number().int().min(0).max(11) }),
  }),
  autopilot_readiness_action: def({
    from: 'renderer',
    question: 'Which station of Autopilot readiness do people fix from the panel (its action: trust, roles, a card, checks, the gate, human paths, landing, merge, main CI, the accounts Autopilot uses, limits)?',
    props: z.object({ station: z.enum(['project', 'board', 'cards', 'checks', 'gate', 'human-paths', 'landing', 'merge', 'main-ci', 'accounts', 'limits']) }),
  }),
  pool_saved: def({
    from: 'main',
    question:
      "Do people with several sign-ins choose how Autopilot spreads its starts (autopilot.md › Account pool: Spawn's default, round robin or least usage), and over how many CLIs and accounts? Sent when the pool or the strategy is saved (the readiness panel's Accounts station or Settings › Agents › Autopilot); never which CLIs or accounts, nor their labels or ids.",
    props: z.object({ pick: z.enum(['spawn_default', 'round_robin', 'least_usage']), size: CountBucket }),
  }),
  schedule_saved: def({
    from: 'main',
    question: 'Do people save schedules (ADR 0039, Schedules), and which kind of time rule do they use: daily, chosen weekdays or every N hours? Never the goal, the project or the times.',
    props: z.object({ rule: z.enum(['daily', 'weekdays', 'hours']) }),
  }),
  schedule_run: def({
    from: 'main',
    question:
      'When a schedule comes due, does its agent start, or is the run skipped because oIDE was closed or asleep (missed), the previous run was still on the Wall (live), the governor held it for 30 minutes (limits), or the start was refused (failed)?',
    props: z.object({ outcome: z.enum(['started', 'skipped_missed', 'skipped_live', 'skipped_limits', 'failed']), manual: z.boolean() }),
  }),
  verification_gate: def({
    from: 'main',
    question:
      'Does the verification gate (ADR 0036) get agents to Verified on their own: how often does it end verified, failed or cancelled, after how many send-backs, what did the checks and the reviewer say, and how often did declared checks not run at all (checks_missing)?',
    props: z.object({
      outcome: z.enum(['verified', 'failed', 'cancelled', 'needs_person', 'base_failing', 'checks_missing']),
      rounds: CountBucket,
      checks: z.enum(['none', 'passed', 'failed']),
      reviewer: z.enum(['off', 'pass', 'fail', 'no_verdict']),
      /**
       * What started the gate: a submit, a change to Verified work, a restart during its checks, or main
       * moving after a gate that failed for reasons not of the branch's making (`main_moved`).
       */
      trigger: z.enum(['submit', 'changed', 'restart', 'main_moved']).optional(),
      /** Only main was merged in cleanly: the checks ran again and the reviewer's earlier pass was kept. */
      review_kept: z.boolean().optional(),
      /** A check that failed on the branch failed on its base (main) too, in the gate's last pass. */
      base_failing: z.boolean().optional(),
      /** Verified, and the only change since it was last Verified is main merged in (its card got one line, no notice). */
      merge_only: z.boolean().optional(),
      /** `checks_missing` only: why the declared checks did not run (a changed list not accepted, an unreadable file...). */
      missing: z.enum(['not_accepted', 'unreadable', 'off', 'not_run']).optional(),
    }),
  }),
  review_agent_run: def({
    from: 'main',
    question:
      'Do independent reviewer agents (ADR 0034) end with a verdict: how often do reviews pass, fail, end without a verdict, get cancelled or fail to run, what starts them, how many findings do they report, how many acceptance criteria do they judge and find unmet, how often does the other vendor’s CLI review (cross-vendor review), how often does it fall back to the builder’s own CLI, and how often does a merge of main with resolved conflicts get a resolution review instead of a full one? With the opt-in “Review while the checks wait”, how many reviews start before the checks finish, and how many of those are cancelled?',
    props: z.object({
      trigger: z.enum(['manual', 'gate']),
      outcome: z.enum(['pass', 'fail', 'no_verdict', 'cancelled', 'error']),
      findings: CountBucket,
      /** Acceptance criteria the review had (never their text). */
      criteria: CountBucket,
      /** Criteria the reviewer found unmet (0 without a verdict). */
      unmet: CountBucket,
      /** The reviewer ran on the builder's own CLI (`same`) or on another vendor's (`cross`). */
      reviewer: z.enum(['same', 'cross']),
      /** The CLI the reviewer ran on (unset when it could not be chosen). */
      provider: AgentProvider.optional(),
      /** Settings asked for another CLI than the one that reviewed (it was not found, signed out or out of quota). */
      fallback: z.boolean(),
      /** Screenshots of the running app the reviewer was shown (ADR 0041; never an image, caption or URL). */
      evidence: CountBucket.optional(),
      /** The whole change (`full`), or only how a merge of main with conflicts was resolved (`resolution`, ADR 0036). */
      scope: z.enum(['full', 'resolution']).optional(),
      /** It started while the gate's checks on the same work still waited or ran in a batch (`reviewWhileChecking`). */
      parallel: z.boolean(),
    }),
  }),
  reviewer_design_verdict: def({
    from: 'main',
    question:
      "When the reviewed work's card links a design, does the independent reviewer find the built screens match it (matches, minor differences, a mismatch that sends the work back), or could it not check them (no screenshots, or the design did not render)? Never the design, a screenshot or a finding.",
    props: z.object({ result: z.enum(['matches', 'minor', 'mismatch', 'not_checked']) }),
  }),
  page_captured: def({
    from: 'main',
    question:
      "Do agents capture screenshots of the pages they build (capture_page, ADR 0041) and do design agents look at their own designs (artifact_capture), and how often is a capture refused (not loopback, a redirect to another site, not a page of the agent's design, the per-turn limit), timed out or failed?",
    props: z.object({
      outcome: z.enum(['ok', 'refused', 'timeout', 'error']),
      /** `dev-server`: capture_page; `artifact`: artifact_capture of the agent's own design. */
      source: z.enum(['dev-server', 'artifact']),
    }),
  }),
  peers_read: def({
    from: 'main',
    question:
      'Do agents look at what the other agents of their project are changing (mcp__oide__peers, ADR on agents seeing their peers), how many peers do they see, and how often does one of them change the same files? Never a path, a note, a title or an id.',
    props: z.object({
      /** Other live branch agents of the same project listed. */
      peers: CountBucket,
      /** Of those, the ones that change at least one file the caller changes too. */
      overlapping: CountBucket,
      /** The caller gave a note this call. */
      note: z.boolean(),
    }),
  }),
  overlap_notice_sent: def({
    from: 'main',
    question:
      'How often does oIDE tell a working agent that another agent of its project started changing the same files (Settings › Agents › Tell agents when they change the same files), and how many files does a notice name? Never a path, a title or an id.',
    props: z.object({
      /** New overlapping files the notice is about (it names at most 10). */
      files: CountBucket,
    }),
  }),
  agent_message_sent: def({
    from: 'main',
    question:
      'Do agents send each other short notes (mcp__oide__message_agent, ADR 0049 amendment 2026-12-09) to agree on a shared file or name, does a note reach a working peer at once or wait for an idle one, and how often, and why, is a note refused? Never the text, a title or an id.',
    props: z.object({
      /** `now`: delivered mid-turn; `held`: kept for an idle peer until its next message; `refused`: not sent. */
      delivered: z.enum(['now', 'held', 'refused']),
      /** Why a note was refused (only with `refused`). */
      refused: AgentMessageRefusal.optional(),
    }),
  }),
  landed_overlap_notice: def({
    from: 'main',
    question:
      'How often does work that lands (a local merge, or a merged PR found by a fetch) touch files a still-running agent changes, so oIDE tells it to merge the base now, and how often is a conflict predicted? Never a path, a title or an id.',
    props: z.object({
      /** `git merge-tree` predicted a conflict with the agent's committed work (false when clean or unknown). */
      conflicts: z.boolean(),
      /** Overlapping files the notice is about (it names at most 10). */
      files: CountBucket,
    }),
  }),
  review_design_compare_opened: def({
    from: 'renderer',
    question:
      "When a builder's card links a design, do people compare its screenshots with the design in Review (Compare with design, ADR 0041 amendment), and do they look side by side or as an overlay? Never the design, the screenshot or the card.",
    props: z.object({ mode: z.enum(['side_by_side', 'overlay']) }),
  }),
  artifact_exported: def({
    from: 'main',
    question:
      'Do designs leave oIDE, and how: a PNG (the preview size or the full page, at 1× or 2×), a PDF, a copy on the clipboard, or their files saved to a folder; and of the entry page, a variation or another page?',
    props: z.object({ format: z.enum(['png', 'png_full_page', 'pdf', 'clipboard', 'files']), scale: z.enum(['1x', '2x']), page: z.enum(['entry', 'variant', 'other']) }),
  }),
  artifact_export_revealed: def({
    from: 'main',
    question: "After an export, do people open the file's folder from the done toast (Show in folder)?",
    props: z.object({}),
  }),
  artifact_video_export_started: def({
    from: 'main',
    question:
      'Do people export designs as videos (ADR 0052), at which length and shape, and with which voice-over, if any? Never the goal, the design or the folder.',
    props: z.object({
      duration: z.enum(['15', '30', '60', '90']),
      voice: z.boolean(),
      /** `none` when the video has no voice-over. */
      voice_id: z.union([VideoVoiceId, z.literal('none')]),
      aspect: VideoAspect,
    }),
  }),
  artifact_video_take: def({
    from: 'main',
    question:
      'How often does a video agent deliver a take, and how often does it fail; how many takes (replies asking for changes) does a session take? Never the note, the reason or the path.',
    props: z.object({ outcome: z.enum(['saved', 'failed']), take: CountBucket }),
  }),
  artifact_video_export_closed: def({
    from: 'main',
    question: 'When people archive a video export session, how many takes did it save?',
    props: z.object({ takes: CountBucket }),
  }),
  artifact_thumbnail_rendered: def({
    from: 'main',
    question: 'How long does main take to snapshot a design for its Artifacts card (once per version), and how often does the snapshot fail or time out?',
    props: z.object({ outcome: z.enum(['ok', 'failed', 'timeout']), duration_ms: Ms, react: z.boolean() }),
  }),
  artifact_host_answered: def({
    from: 'renderer',
    question:
      'Do artifact previews need web assets (fonts, images, scripts from other sites), and when oIDE asks, do people allow a site once, always, or deny it?',
    props: z.object({ decision: z.enum(['once', 'always', 'deny']) }),
  }),
  artifact_design_check: def({
    from: 'renderer',
    question:
      'Do people run the design checks on a preview (Preview › Check), which problems do designs have (low contrast, missing alt text, unnamed controls, small tap targets, overflow) and how many, and does the cap of 100 findings get hit?',
    props: z.object({
      contrast: CountBucket,
      alt: CountBucket,
      name: CountBucket,
      tap_size: CountBucket,
      overflow: CountBucket,
      truncated: z.boolean(),
      /** The check ran on the live preview of unsaved edits (absent before it existed: the saved version). */
      draft: z.boolean().optional(),
    }),
  }),
  artifact_preview_size: def({
    from: 'renderer',
    question:
      'Do people check designs at phone and tablet widths, and which Preview size do they pick (Fit, Desktop 1440, Tablet 768, Mobile 390, a Custom width), in landscape, from Preview or Compare, by click or shortcut?',
    props: z.object({
      size: z.enum(['fit', 'desktop', 'tablet', 'mobile', 'custom']),
      /** Landscape on (absent before it existed). */
      landscape: z.boolean().optional(),
      /** Where it was changed (absent before Compare had the switch: Preview, or a Canvas frame opened in Preview). */
      where: z.enum(['preview', 'compare', 'canvas']).optional(),
      /** A click on the switch or its keyboard shortcut (absent before shortcuts existed). */
      via: z.enum(['click', 'key']).optional(),
    }),
  }),
  doc_outline_jump: def({
    from: 'renderer',
    question: "Do people move around long doc artifacts with the Preview's Outline, and how long are the docs they use it on (their number of headings)?",
    props: z.object({ headings: CountBucket }),
  }),
  artifact_compare_opened: def({
    from: 'renderer',
    question:
      "Do people review an artifact's versions by looking at them (Compare › Visual: a design's two versions rendered side by side or overlaid) or by reading the code diff, and for which kinds of artifact?",
    props: z.object({ view: z.enum(['visual', 'code']), kind: ArtifactKind }),
  }),
  artifact_compare_layout: def({
    from: 'renderer',
    question:
      "When people compare two versions, how do they look for what changed: a design side by side, as a wipe overlay, faded over each other (Opacity) or as a Difference that lights up changed pixels; code side by side or inline?",
    props: z.object({ layout: z.enum(['side_by_side', 'overlay', 'opacity', 'difference', 'code_side_by_side', 'code_inline']) }),
  }),
  artifact_version_restored: def({
    from: 'renderer',
    question: 'Do people restore past versions of an artifact, and from where: the grid\'s detail pane, the open view\'s History or Compare?',
    props: z.object({ from: z.enum(['grid', 'history', 'compare']), kind: ArtifactKind }),
  }),
  artifact_variants: def({
    from: 'renderer',
    question:
      'Do people explore design variations (Agent panel › Explore variations…), look at them full size or beside the current page, and do they pick one (Use this one) or throw them away (Discard), and do they take that back (Undo)? How many variations are there to choose from?',
    props: z.object({ action: z.enum(['requested', 'opened', 'compared', 'used', 'discarded', 'undone']), count: CountBucket }),
  }),
  design_canvas_opened: def({
    from: 'renderer',
    question: "Do people lay a design's pages and sizes side by side on the Canvas, and how many frames do they keep there?",
    props: z.object({ frames: CountBucket }),
  }),
  design_canvas_frame: def({
    from: 'renderer',
    question:
      "Do people reshape the Canvas's frames (change a frame's size from its menu or by dragging its right edge, show a page at full height, duplicate a frame), take back a removed frame with Undo, and start an emptied canvas over? Never the pages, sizes or the design.",
    props: z.object({ action: z.enum(['size', 'drag_width', 'full_height', 'duplicate', 'remove', 'undo_remove', 'reset_layout', 'undo_reset']) }),
  }),
  design_select_used: def({
    from: 'renderer',
    question:
      "Do people inspect designs with the Preview's Select tool and Design panel: select an element, measure between two (Alt), or copy the selection's CSS or Tailwind classes?",
    props: z.object({ action: z.enum(['select', 'measure', 'copy_css', 'copy_tailwind']) }),
  }),
  design_styles_action: def({
    from: 'renderer',
    question:
      "Do people use a design's Styles tab (Design panel) to change a variable once for every page, or to turn a colour written out across the files into a variable?",
    props: z.object({ action: z.enum(['edit_var', 'make_var']) }),
  }),
  design_edit: def({
    from: 'renderer',
    question:
      "Do people edit designs by hand in the Design panel (text, fill, type, spacing, size, radius, auto layout, a React design's Tailwind class chips), which sections do they use, and do the edits get saved, discarded (and brought back with Undo discard), taken back one by one from the pending list, refused by Save, or sent to the agent as a request (an element the source map can't edit), at once or queued in Feedback? Never the values, the elements or the design.",
    props: z.object({
      section: z.enum(['text', 'fill', 'stroke', 'radius', 'size', 'spacing', 'layout', 'effects', 'opacity', 'classes', 'layers', 'insert']),
      outcome: z.enum(['saved', 'discarded', 'via_agent', 'queued', 'restored', 'reverted', 'refused']),
      count: CountBucket,
    }),
  }),
  design_field_action: def({
    from: 'renderer',
    question:
      "Do the Design panel's fields work for people: do they reset one changed field to the page's value, how often is a typed value refused, do they jump from the selection to its source with Show in Code, edit text from the keyboard (Edit text, F2), and pick the design's colour variables? Never the values, properties, variables, elements or the design.",
    props: z.object({ action: z.enum(['reset', 'refused', 'show_in_code', 'edit_text', 'use_variable']) }),
  }),
  design_layers_action: def({
    from: 'renderer',
    question:
      "Do people restructure designs from the Layers panel (duplicate, delete, group, ungroup, reorder, drag, rename), hide elements in the preview (and show them all again), filter the list and select ranges of rows, and which actions do they use? Never the elements, their names, the filter text or the design.",
    props: z.object({ action: z.enum(['duplicate', 'delete', 'group', 'ungroup', 'move_up', 'move_down', 'drag', 'rename', 'hide', 'show_all', 'filter', 'range_select']) }),
  }),
  design_insert: def({
    from: 'renderer',
    question:
      "Do people add things to a design by hand (the Insert tools: a frame, text, an image, a button, a field, a divider; a reusable block from Assets), and where (at the selection, where they drop or click, at the end of the page); and do they replace images and make, rename or unmark blocks? Never the content, file names, block names or the design.",
    props: z.object({
      what: z.enum(['frame', 'text', 'image', 'button', 'input', 'divider', 'block', 'replace_image', 'make_block', 'rename_block', 'unblock']),
      place: z.enum(['selection', 'drop', 'click', 'end']).optional(),
    }),
  }),
  design_canvas_action: def({
    from: 'renderer',
    question:
      "Do people move and resize design elements directly on the canvas (resize handles, padding and gap handles, drag to reorder, moving positioned elements and arrow-key nudges) and align or distribute a multiple selection, and which gestures do they use? Never the elements, values or the design.",
    props: z.object({ action: z.enum(['resize', 'padding', 'gap', 'reorder', 'move', 'align', 'distribute']) }),
  }),
  board_changed: def({
    from: 'main',
    question:
      'Do people and agents work kanban boards together: who changes a board (the user or an agent), what they change (cards, comments, columns, properties, agents started from a card) and how many changes go at once?',
    props: z.object({
      by: z.enum(['user', 'agent']),
      area: z.enum(['cards', 'comments', 'columns', 'properties', 'agent_link', 'design_link', 'roles', 'blockers', 'sources', 'mixed']),
      ops: CountBucket,
    }),
  }),
  board_column_collapsed: def({
    from: 'renderer',
    question:
      'Do long columns crowd kanban boards: do people collapse columns to a strip (kanban-boards.md › Collapsing columns), which kind of column (its role: queue, in progress, in review, done, or none) and how many cards it holds? Never the board, the column name or its cards.',
    props: z.object({ role: z.enum(['queue', 'in_progress', 'in_review', 'done', 'none']), cards: CountBucket }),
  }),
  board_card_approved: def({
    from: 'main',
    question:
      'Do people approve kanban cards for agents to pick up (ADR 0037), by moving them into the queue column or with the Approve button (after a change, or on a card already there), and how many at once?',
    props: z.object({ via: z.enum(['move', 'button']), cards: CountBucket }),
  }),
  board_card_images_added: def({
    from: 'main',
    question: 'Do people paste screenshots into kanban card descriptions to show agents what they mean, and how many at once?',
    props: z.object({ images: CountBucket }),
  }),
  board_design_linked: def({
    from: 'main',
    question:
      'Do people and agents link designs to kanban cards so the agent that builds a card gets the design as context (kanban-boards.md › Designs): who links or unlinks one (the user or an agent)? Never the card, the design or its title.',
    props: z.object({ action: z.enum(['link', 'unlink']), by: z.enum(['user', 'agent']) }),
  }),
  board_card_followed: def({
    from: 'main',
    question:
      'Do kanban cards follow their agents without anyone moving them: how often does oIDE move a linked card to in progress, in review or done (or note that its agent was discarded), how often does it add a one-line re-verify comment instead of a full summary (re_verified), and how often was the card already there or further along?',
    props: z.object({ step: z.enum(['in_progress', 'in_review', 'done', 'discarded', 're_verified']), moved: z.boolean() }),
  }),
  board_change_reached_agent: def({
    from: 'main',
    question:
      "Do board changes reach the running agent: how often does closing or deleting a card with a live agent offer to stop it, how often is it stopped, how often does a person send a changed card to its agent, and how often is landing or auto-merge refused because the card is in Won't do?",
    props: z.object({ kind: z.enum(['stop_offered', 'stopped', 'changes_sent', 'landing_refused']), autopilot: z.boolean() }),
  }),
  board_plan_started: def({
    from: 'main',
    question:
      "Do people turn a goal into cards with Plan with an agent (kanban boards), how many files or docs do they give it as context, does the board Agent panel's pointer to Plan send people there (where the dialog was opened: header, agent_panel, or design: a design's Plan the build…), how many screenshots do they paste or attach to the goal, how often does planning start alongside the board's live conversations (`alongside`: how many were live), and when a design is planned again, how many of its files changed since it was last planned (`design_changes`), and does Plan the build's Changes since guess the right starting version (`design_since`: the default kept and the rule that gave it, or what the person picked instead; `none` without it), and how often is a design planned again while it is already on cards, and do people then plan only what's not covered (`covered`: none, missing or all), and do people pick another model for the planner than the project's default (`model`: `default`, or the family picked)?",
    props: z.object({
      context: CountBucket,
      source: BoardPlanSource,
      images: CountBucket,
      alongside: CountBucket,
      design_changes: CountBucket,
      design_since: z.union([BoardPlanDesignSince, z.literal('none')]),
      covered: z.enum(['none', 'missing', 'all']),
      model: z.union([z.literal('default'), ModelFamilyValue]),
    }),
  }),
  card_proposed: def({
    from: 'main',
    question:
      'Do agents file the problems they find on the way as Proposed cards (propose_card) instead of fixing them in the wrong branch: who files them (the builder of a card or the reviewer of its work), and how often is the problem already on the board (a comment on a proposed card with a close title, or nothing because one is already approved or in work)?',
    props: z.object({ by: z.enum(['builder', 'reviewer']), outcome: z.enum(['card', 'comment', 'existing']) }),
  }),
  board_plan_refused: def({
    from: 'main',
    question:
      "How often does oIDE refuse a planning agent's board change, and which rule did it break (an operation other than adding cards, a column other than the plan column, a card it did not add, the board's columns or properties)?",
    props: z.object({ reason: z.enum(['op', 'column', 'not_own', 'board']) }),
  }),
  artifact_agent_started: def({
    from: 'main',
    question:
      'Do people work on artifacts with an agent in the open view, on which kinds, in which permission mode, and how often do they start one alongside live conversations of the same artifact (`alongside`: how many were live)?',
    props: z.object({ kind: ArtifactKind, mode: PermissionMode, alongside: CountBucket }),
  }),
  artifact_committed: def({
    from: 'main',
    question: 'Do people commit the work of an artifact agent on a repo artifact, and how many files go in one commit?',
    props: z.object({ kind: ArtifactKind, files: CountBucket, with_agent: z.boolean() }),
  }),
  artifact_moved: def({
    from: 'main',
    question:
      'Do people move artifacts between Personal and a project\'s repository after making them, which way, which kinds, and how much history (versions) goes with them?',
    props: z.object({ to: z.enum(['repo', 'app_data']), kind: ArtifactKind, versions: CountBucket }),
  }),
  artifact_move_refused: def({
    from: 'main',
    question:
      'Why are artifact moves refused: a retrieval or an agent still working, already there, no project for the repository, an unknown project, or something else (such as design rules that would break)?',
    props: z.object({ reason: z.enum(['busy_retrieval', 'busy_agent', 'same_location', 'needs_project', 'unknown_project', 'other']) }),
  }),
  artifact_design_rules_set: def({
    from: 'main',
    question:
      'Do people give designs a style guide to follow (Design rules), from a doc artifact or a project file, per design or as the project default, how often do they have an agent write it from the code of the project (`generated`), and how often do they turn it off for one design (`none`)?',
    props: z.object({ source: z.enum(['artifact', 'project_file', 'generated', 'none']), project_default: z.boolean() }),
  }),
  artifact_agent_message: def({
    from: 'renderer',
    question: 'Do people point at the preview to give an artifact agent feedback, and how many comments do they send at once?',
    props: z.object({ kind: ArtifactKind, feedback: SmallCount, has_text: z.boolean() }),
  }),
  artifact_pin_review: def({
    from: 'renderer',
    question: "Once an artifact agent saves its next version, do people check the comments they sent against it (Resolve, Resolve all), look at what changed first (Compare) or send them again (Reopen)? And do they move a comment whose element is gone to another one (Re-pin)?",
    props: z.object({ kind: ArtifactKind, action: z.enum(['resolve', 'reopen', 'resolve_all', 'compare', 'repin']) }),
  }),
  agent_model_changed: def({
    from: 'main',
    question: 'Do people switch the model or effort of a running agent, and to what?',
    props: z.object({ model: ModelFamilyValue, effort: z.union([Effort, z.literal('default')]), artifact_agent: z.boolean() }),
  }),
  project_added: def({
    from: 'main',
    question:
      'How do people start projects (open a repo, initialise git in a folder, clone from a URL or their GitHub list, create a new repository)?',
    props: z.object({
      method: z.enum(['open', 'init', 'clone', 'create']),
      /** Clones only: typed or pasted URL, or picked from the GitHub list. */
      source: z.enum(['url', 'github']).optional(),
    }),
  }),
  project_removed: def({
    from: 'main',
    question:
      'Do people remove projects from oIDE only, or remove and delete the folder too (Projects sidebar › right click), and does moving the folder to the trash go through?',
    props: z.object({ delete_files: z.boolean(), deleted: z.boolean() }),
  }),
  project_add_failed: def({
    from: 'main',
    question: 'Why do new projects fail (not a repo, sign-in, not found, network, folder exists, no git identity), so the dialog can explain it?',
    props: z.object({
      method: z.enum(['open', 'init', 'clone', 'create']),
      reason: z.enum(['not_a_repo', 'auth', 'not_found', 'network', 'exists', 'no_identity', 'forbidden_path', 'other']),
    }),
  }),
  extension_installed: def({
    from: 'main',
    question:
      'Which marketplace extensions do people install? (Official index only; custom and local extensions are never named.)',
    props: z.object({ extension: MarketplaceExtensionId, source: z.enum(['marketplace', 'builtin']) }),
  }),
  setting_changed: def({
    from: 'main',
    question: 'Which settings do people change? (The key only, never the value.)',
    props: z.object({ key: z.enum(TELEMETRY_SETTING_KEYS) }),
  }),
  cli_unknown_event: def({
    from: 'main',
    question: 'Which CLI stream-json events does oIDE not understand yet (protocol drift)?',
    props: z.object({ event_type: CliEventType, count: z.number().int().min(1).max(1_000_000) }),
  }),
  app_menu_used: def({
    from: 'main',
    question: 'Which macOS menu bar items do people use, and which are never opened?',
    props: z.object({ item: AppMenuItem }),
  }),
  wall_promo_clicked: def({
    from: 'renderer',
    question: "Do people act on the Wall's rotating promo card (oIDE's own: Marketplace, Product Hunt, Discord), and on which one?",
    props: z.object({ promo: z.enum(['marketplace', 'product_hunt', 'discord']) }),
  }),
  agent_renamed: def({
    from: 'main',
    question: 'Do people rename agents after Spawn (or after the agent named itself), and do they rename archived ones?',
    props: z.object({ archived: z.boolean(), was_auto_title: z.boolean() }),
  }),
  agent_goal_edited: def({
    from: 'main',
    question: 'Do people correct the goal of a queued agent before it starts, and was its title still a stand-in from the goal?',
    props: z.object({ title_remade: z.boolean() }),
  }),
  agent_run_again: def({
    from: 'renderer',
    question: 'Do people start an agent again with the same goal, and from which state (archived, error, stopped)?',
    props: z.object({ from: z.enum(['archived', 'error', 'stopped', 'other']) }),
  }),
  focus_transcript_copied: def({
    from: 'renderer',
    question: 'Do people copy an agent transcript out as Markdown, and how long are those transcripts?',
    props: z.object({ events: CountBucket, archived: z.boolean() }),
  }),
  focus_transcript_find: def({
    from: 'renderer',
    question: 'Is Find in transcript used in Focus, and does it find anything?',
    props: z.object({ results: CountBucket }),
  }),
  focus_worktree_action: def({
    from: 'renderer',
    question: "Which of the Focus header's worktree actions are used (copy branch, copy path, reveal folder, open in Files)?",
    props: z.object({ action: z.enum(['copy-branch', 'copy-path', 'reveal', 'open-files']) }),
  }),
  wall_search_used: def({
    from: 'renderer',
    question: 'Do people search the Wall to find an agent, and how many tiles match?',
    props: z.object({ results: CountBucket, agents: CountBucket }),
  }),
  notifications_snoozed: def({
    from: 'renderer',
    question: 'Do people use Do not disturb for agent notifications, and for how long?',
    props: z.object({ duration: z.enum(['1h', '4h', 'tomorrow', 'off']) }),
  }),
  shortcuts_overlay_opened: def({
    from: 'renderer',
    question: 'Do people open the keyboard shortcuts overlay, and with the ? key or the command bar?',
    props: z.object({ via: z.enum(['key', 'command']) }),
  }),
  spawn_dock_used: def({
    from: 'renderer',
    question: 'Do people minimize the Spawn dialog to the status bar dock while writing a goal, and do they come back to the draft or discard it?',
    props: z.object({ action: z.enum(['minimize', 'restore', 'discard']) }),
  }),
  tip_closed: def({
    from: 'renderer',
    question:
      'Do the one-time teaching tips work: do people read and close them, act on what they point at, or does the thing go away first?',
    props: z.object({ tip: TipId, how: z.enum(['dismissed', 'acted', 'gone']) }),
  }),
  tips_reset: def({
    from: 'renderer',
    question: 'Do people ask to see the one-time teaching tips again (Settings › Appearance › Show tips again), and after seeing how many?',
    props: z.object({ seen: z.number().int().min(0).max(TIP_IDS.length) }),
  }),
  command_palette_used: def({
    from: 'renderer',
    question: 'Which built-in command bar commands are used?',
    props: z.object({ command: z.enum(BUILTIN_COMMAND_IDS) }),
  }),
  perf_summary: def({
    from: 'renderer',
    question:
      'Is the UI fast: IPC round trips, long tasks, memory, and Wall render time at a given number of agents?',
    props: z.object({
      window_min: z.number().int().min(1).max(1440),
      ipc_samples: SmallCount,
      ipc_p50_ms: Ms.optional(),
      ipc_p95_ms: Ms.optional(),
      long_tasks: SmallCount,
      memory: MemoryBucket.optional(),
      wall_render_ms: Ms.optional(),
      wall_agents: CountBucket.optional(),
    }),
  }),
} as const;

export type TelemetryEventName = keyof typeof TELEMETRY_EVENTS;
export type TelemetryEventProps<K extends TelemetryEventName> = z.input<
  (typeof TELEMETRY_EVENTS)[K]['props']
>;
export const TELEMETRY_EVENT_NAMES = Object.keys(TELEMETRY_EVENTS) as TelemetryEventName[];

export function isTelemetryEventName(name: unknown): name is TelemetryEventName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(TELEMETRY_EVENTS, name);
}

/** A value Umami event data may hold after validation. */
export type TelemetryValue = string | number | boolean;

/**
 * Validate one event against the catalogue. Returns the cleaned properties (unknown properties
 * removed), or null when the name is unknown, the event may not come from `from`, or a declared
 * property is invalid. Never throws.
 */
export function validateTelemetryEvent(
  name: unknown,
  props: unknown,
  from?: 'main' | 'renderer',
): { name: TelemetryEventName; props: Record<string, TelemetryValue> } | null {
  if (!isTelemetryEventName(name)) return null;
  const d = TELEMETRY_EVENTS[name];
  // The renderer may only report renderer events; main may emit any (it observes the rest itself).
  if (from === 'renderer' && d.from !== 'renderer') return null;
  const r = d.props.safeParse(props ?? {});
  if (!r.success) return null;
  const out: Record<string, TelemetryValue> = {};
  for (const [k, v] of Object.entries(r.data as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      out[k] = v;
  }
  return { name, props: out };
}

// ---------------------------------------------------------------------------- IPC contract

const Vital = z.number().nonnegative().max(60_000);

/** What the renderer may report (`telemetry.track`). Main validates again and decides; it may drop anything. */
export const TelemetryTrackInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pageview'), screen: TelemetryScreen, section: z.string().max(40).optional() }),
  z.object({
    type: z.literal('event'),
    name: z.string().min(1).max(50),
    props: z.record(z.string().max(50), z.union([z.string().max(200), z.number(), z.boolean()])).default({}),
  }),
  z.object({
    type: z.literal('error'),
    source: z.enum(['window', 'unhandledrejection', 'boundary']),
    name: z.string().max(120),
    message: z.string().max(2000),
    stack: z.string().max(8000).optional(),
  }),
  /** Web vitals of one screen visit, as Umami's tracker measures them (`performance` payloads). */
  z.object({
    type: z.literal('vitals'),
    screen: TelemetryScreen,
    section: z.string().max(40).optional(),
    fcp: Vital.optional(),
    lcp: Vital.optional(),
    cls: z.number().nonnegative().max(100).optional(),
    inp: Vital.optional(),
    ttfb: Vital.optional(),
  }),
]);
export type TelemetryTrackInput = z.infer<typeof TelemetryTrackInput>;

/** Why telemetry cannot be turned on in this run. */
export const TelemetryUnavailableReason = z.enum(['compiled-out', 'do-not-track', 'env', 'test']);
export type TelemetryUnavailableReason = z.infer<typeof TelemetryUnavailableReason>;

export const TelemetryStatus = z.object({
  /** False when this build or run can never send (no endpoint compiled in, DO_NOT_TRACK, OIDE_TELEMETRY=0, tests). */
  available: z.boolean(),
  reason: TelemetryUnavailableReason.optional(),
  usageAnalytics: z.boolean(),
  errorReports: z.boolean(),
  /** Show the first-run question now (not answered yet, asked fewer than `MAX_CONSENT_PROMPTS` times). */
  showPrompt: z.boolean(),
});
export type TelemetryStatus = z.infer<typeof TelemetryStatus>;

/** `shown`: the question is on screen (counted once per launch); `later`: closed without choosing. */
export const TelemetryConsentInput = z.object({ choice: z.enum(['shown', 'accept', 'decline', 'later']) });
export type TelemetryConsentInput = z.infer<typeof TelemetryConsentInput>;

/** The first-run question is shown on at most this many launches when closed without a choice, then never again. */
export const MAX_CONSENT_PROMPTS = 2;
