import { z } from 'zod';
import { AgentProvider } from '../../agent.js';
import { UpdateChannel, UpdateInstallTrigger, WhatsNewClose } from '../../updates.js';
import { WindowOpenTrigger } from '../../windows.js';
import { AppMenuItem } from '../../menu.js';
import { CountBucket, MemoryBucket, ShellPathOutcome, CliVersionBucket, AppVersion, AppVersionValue } from '../buckets.js';
import { TELEMETRY_SETTING_KEYS, BuiltinExtensionId, MarketplaceExtensionId, CliEventType } from '../values.js';
import { ExtensionStatusState } from '../../extensions.js';
import { Ms, SmallCount, def } from '../define.js';

/** App lifecycle, updates, windows, menus, settings, extensions and performance. */
export const APP_EVENTS = {
  app_started: def({
    from: 'main',
    question:
      'Which oIDE versions are people running, how fast does it start, on which CLI versions, and how big are real workspaces? Does oIDE find the CLI and the tools on the shell PATH by itself, or do people have to set the CLI path?',
    props: z.object({
      app_version: AppVersionValue,
      cold_start_ms: Ms,
      /** Time spent in createServices: services built, projects, worktrees, extensions and agents restored (reliability.md › Startup phases). */
      services_ms: Ms.optional(),
      /** Time from services ready to the first window's did-finish-load. */
      window_ms: Ms.optional(),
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
  extension_installed: def({
    from: 'main',
    question:
      'Which marketplace extensions do people install? (Official index only; custom and local extensions are never named.)',
    props: z.object({ extension: MarketplaceExtensionId, source: z.enum(['marketplace', 'builtin']) }),
  }),
  builtin_extension_toggled: def({
    from: 'main',
    question:
      'Do people turn built-in extensions on or off, especially the ones that ship off (spannercg), and for every project or one? (Built-ins only.)',
    props: z.object({ extension: MarketplaceExtensionId, enabled: z.boolean(), scope: z.enum(['global', 'project']) }),
  }),
  builtin_extension_status: def({
    from: 'main',
    question:
      'Does the background work of built-in extensions succeed, or does it end in an error or wait for the person, and is that for one project or the whole extension? (Built-ins only; never the text.)',
    props: z.object({ extension: BuiltinExtensionId, state: ExtensionStatusState, scope: z.enum(['global', 'project']) }),
  }),
  extension_project_command_run: def({
    from: 'main',
    question:
      'Do people use extension commands on the project right-click menu (contributes.menus), and do they work? (Never which extension or command.)',
    props: z.object({ builtin: z.boolean(), outcome: z.enum(['ok', 'error']) }),
  }),
  setting_changed: def({
    from: 'main',
    question: 'Which settings do people change? (The key only, never the value.)',
    props: z.object({ key: z.enum(TELEMETRY_SETTING_KEYS) }),
  }),
  cli_install_help_used: def({
    from: 'renderer',
    question: "When an agent CLI is missing, do people use the install help in Settings, in setup or in the notice on Spawn and Agents (copy the command, open the vendor's page), and for which CLI?",
    props: z.object({ provider: AgentProvider, action: z.enum(['copy_command', 'open_page']) }),
  }),
  cli_notice_used: def({
    from: 'renderer',
    question: 'When the chosen CLI is missing or signed out, does the notice on Spawn or the empty Agents screen lead people to the fix, and how often does it stop a Spawn?',
    props: z.object({ provider: AgentProvider, problem: z.enum(['missing', 'signed_out']), where: z.enum(['spawn', 'agents']), action: z.enum(['sign_in', 'set_path', 'check_again', 'spawn_stopped']) }),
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
  perf_summary: def({
    from: 'renderer',
    question:
      'Is the UI fast: IPC round trips, long tasks, memory, and render time of the Line or the tiles at a given number of agents?',
    props: z.object({
      window_min: z.number().int().min(1).max(1440),
      ipc_samples: SmallCount,
      ipc_p50_ms: Ms.optional(),
      ipc_p95_ms: Ms.optional(),
      long_tasks: SmallCount,
      memory: MemoryBucket.optional(),
      wall_render_ms: Ms.optional(),
      wall_agents: CountBucket.optional(),
      wall_view: z.enum(['line', 'tiles']).optional(),
    }),
  }),
} as const;
