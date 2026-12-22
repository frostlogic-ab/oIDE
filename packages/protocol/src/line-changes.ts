/**
 * The Autopilot line's setting changes (wiki screen-autopilot.md › Before and after): each time main saves settings it
 * compares what shapes the line (`lineGraph`'s settings, a project's landing, the number of paths that need a person)
 * before and after, and records each one that changed with both values. Typed values only (numbers, booleans, enum
 * values, counts): never a path, a pattern, a technique's name or other text. Kept in oIDE's own database, the newest
 * `LINE_CHANGES_KEEP`; local only: no telemetry event, MCP tool or extension API reads the values or the names.
 */
import { z } from 'zod';
import { AGENT_PROVIDER_LABELS, AgentProvider, budgetHours, budgetTokens, Id } from './agent.js';
import type { LineNode } from './autopilot-line.js';
import { BUILTIN_PRESET_IDS, LANDING_MODES, ReviewerCli } from './settings.js';

/** How many changes are kept (the newest). */
export const LINE_CHANGES_KEEP = 200;

/**
 * The settings recorded. The first group is global; the second is per project (`projectId` set). `technique_default`
 * and `human_paths` are counts: global techniques on by default, and your own paths that always need a person.
 */
export const LINE_CHANGE_SETTINGS = [
  'max_running',
  'default_provider',
  'technique_default',
  'human_paths',
  'usage_ceiling',
  'starts_per_day',
  'review_wip',
  'gate_reserve',
  'hold_while_main_fails',
  'triage',
  'max_tokens',
  'max_hours',
  'budget_hand_started',
  'checks',
  'rerun_failed_checks',
  'rerun_only_failed',
  'reviewer',
  'review_while_checking',
  'reviewer_cli',
  'max_rounds',
  'keep_current',
  // Per project.
  'builder_models',
  'builder_extensions',
  'gate_batch',
  'landing_mode',
  'landing_push',
  'landing_batch',
  'forge_auto_merge',
  'keep_both',
  'fix_main',
] as const;
export const LineChangeSetting = z.enum(LINE_CHANGE_SETTINGS);
export type LineChangeSetting = z.infer<typeof LineChangeSetting>;

/** The stage of the line each setting shapes (outlined while its change is compared). */
export const LINE_CHANGE_STAGE: Record<LineChangeSetting, LineNode> = {
  max_running: 'dispatch',
  usage_ceiling: 'dispatch',
  starts_per_day: 'dispatch',
  review_wip: 'dispatch',
  gate_reserve: 'dispatch',
  hold_while_main_fails: 'dispatch',
  triage: 'dispatch',
  fix_main: 'dispatch',
  default_provider: 'build',
  technique_default: 'build',
  max_tokens: 'build',
  max_hours: 'build',
  budget_hand_started: 'build',
  builder_models: 'build',
  builder_extensions: 'build',
  checks: 'checks',
  rerun_failed_checks: 'checks',
  rerun_only_failed: 'checks',
  gate_batch: 'checks',
  max_rounds: 'checks',
  reviewer: 'review',
  review_while_checking: 'review',
  reviewer_cli: 'review',
  human_paths: 'needs_you',
  keep_current: 'landing',
  landing_mode: 'landing',
  landing_push: 'landing',
  landing_batch: 'landing',
  forge_auto_merge: 'landing',
  keep_both: 'landing',
};

/**
 * Enum values a recorded setting may take: landing modes, agent CLIs, the reviewer CLI choice, `auto` (gate batch), the
 * builder model (`autopilotModelsValue`: the project's default, a built-in preset, or `own` for anything else), and
 * `all` (builder extensions, `autopilotExtensionsValue`: every one on for the project; a list is its length).
 */
export const LINE_CHANGE_ENUM_VALUES = [...new Set<string>([...LANDING_MODES, ...AgentProvider.options, ...ReviewerCli.options, 'auto', 'project_default', ...BUILTIN_PRESET_IDS, 'own', 'all'])] as [string, ...string[]];

export const LineChangeValue = z.union([z.number().finite(), z.boolean(), z.enum(LINE_CHANGE_ENUM_VALUES)]);
export type LineChangeValue = z.infer<typeof LineChangeValue>;

export const LineChange = z.object({
  /** When the settings were saved. */
  at: z.number().int().nonnegative(),
  setting: LineChangeSetting,
  from: LineChangeValue,
  to: LineChangeValue,
  /** Set for a project's own setting (builder model and extensions, landing, gate batch, fix main). */
  projectId: Id.optional(),
});
export type LineChange = z.infer<typeof LineChange>;

/** What a setting is called in a change: "Send back at most 3 → 2". */
export const LINE_CHANGE_LABELS: Record<LineChangeSetting, string> = {
  max_running: 'Max running',
  default_provider: 'Builder CLI',
  technique_default: 'Techniques on by default',
  human_paths: 'Your paths that need a person',
  usage_ceiling: 'Usage ceiling',
  starts_per_day: 'Starts per day',
  review_wip: 'Review limit',
  gate_reserve: 'Gate reserve',
  hold_while_main_fails: 'Hold while main fails',
  triage: 'Triage',
  max_tokens: 'Tokens per card',
  max_hours: 'Working time per card',
  budget_hand_started: 'Budget for agents started by hand',
  checks: 'Run checks',
  rerun_failed_checks: 'Re-run failed checks',
  rerun_only_failed: 'Re-run only the failed checks',
  reviewer: 'Reviewer',
  review_while_checking: 'Review while checking',
  reviewer_cli: 'Reviewer CLI',
  max_rounds: 'Send back at most',
  keep_current: 'Keep branches current',
  builder_models: 'Builder model',
  builder_extensions: 'Builder extensions',
  gate_batch: 'Gate batch',
  landing_mode: 'How work lands',
  landing_push: 'Push after merging',
  landing_batch: 'Land together',
  forge_auto_merge: 'Ask the forge to merge',
  keep_both: 'Keep both sides',
  fix_main: 'Fix main on its own',
};

const ENUM_TEXT: Record<string, string> = {
  manual: 'Manual',
  pull_request: 'Pull request',
  merge_main: 'Merge into main',
  other: 'Another CLI',
  same: 'The same CLI',
  auto: 'Auto',
  project_default: 'Project’s default',
  cheap: 'Cheap',
  balanced: 'Balanced',
  quality: 'Quality',
  own: 'Own choice',
  all: 'All',
};

/** A recorded value as the setting shows it: "80%", "2M", "3 h", "on", "Codex", "Merge into main". */
export function changeValueText(setting: LineChangeSetting, v: LineChangeValue): string {
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v === 'string') return (AGENT_PROVIDER_LABELS as Record<string, string | undefined>)[v] ?? ENUM_TEXT[v] ?? v;
  switch (setting) {
    case 'usage_ceiling':
      return `${Math.round(v * 100)}%`;
    case 'max_tokens':
      return budgetTokens(v);
    case 'max_hours':
      return budgetHours(v * 3_600_000);
    case 'builder_extensions':
      return v > 0 ? String(v) : 'none';
    case 'gate_reserve':
      return v > 0 ? String(v) : 'off';
    default:
      return String(v);
  }
}

/** The longest span compared on each side of a change. */
export const LINE_COMPARE_MAX_MS = 30 * 24 * 60 * 60 * 1000;
/** Runs needed on each side before the line compares them. */
export const LINE_COMPARE_MIN_RUNS = 5;

/**
 * The equal spans before and after a change: each `min(30 days, now - at)` long, so the after span is cut at now.
 * `before` ends at the change and `after` starts there; a run counts on the side it began in (`[from, to)`).
 */
export function compareWindows(at: number, now: number): { before: { from: number; to: number }; after: { from: number; to: number }; spanMs: number } {
  const spanMs = Math.max(0, Math.min(LINE_COMPARE_MAX_MS, now - at));
  return { before: { from: Math.max(0, at - spanMs), to: at }, after: { from: at, to: at + spanMs }, spanMs };
}
