import { z } from 'zod';
import {
  LINE_CHANGES_KEEP,
  LineChange,
  autopilotExtensionsValue,
  autopilotModelsValue,
  fixMainOn,
  gateBatchOf,
  landingBatchOf,
  landingModeOf,
  type LineChangeSetting,
  type LineChangeValue,
  type Settings,
} from '@oide/protocol';
import type { KvRepo } from '@oide/store';

/**
 * The Autopilot line's setting changes (wiki screen-autopilot.md › Before and after). Main calls `record` around each
 * save of the settings in the person's path (`settings.update` from any screen, and a global technique saved or
 * deleted): what shapes the line is compared before and after, and each setting that changed is appended with both
 * values. Kept in `ui_state` (`line-changes`, oldest first), the newest `LINE_CHANGES_KEEP`. Typed values only, never
 * text; local only: read by `autopilot.lineChanges`, never by telemetry, an MCP tool or an extension.
 */

export const LINE_CHANGES_KEY = 'line-changes';

/** Values by setting (`LineChangeSetting`). Read back from the store they may be another build's, so each is checked when compared. */
const Values = z.record(z.string(), z.unknown());
type Values = z.infer<typeof Values>;

/** Every value the line reads from the settings, small enough to keep: what two saves are compared by. */
export const LineValues = z.object({
  global: Values,
  /** Per project a per-project setting names. */
  projects: z.record(z.string(), Values),
  /** The values of a project no setting names. */
  unlisted: Values,
});
export type LineValues = z.infer<typeof LineValues>;

/** The global settings the line reads, as typed values. */
function globalValues(s: Settings): Partial<Record<LineChangeSetting, LineChangeValue>> {
  const a = s.agents.autopilot;
  const v = s.agents.verification;
  return {
    max_running: s.agents.maxRunning,
    default_provider: s.spawn.defaultProvider,
    technique_default: s.techniques.filter((t) => t.enabledByDefault && !t.extension).length,
    human_paths: s.permissions.humanPaths.length,
    usage_ceiling: a.usageCeiling,
    starts_per_day: a.startsPerDay,
    review_wip: a.reviewWip,
    gate_reserve: a.gateReserve,
    hold_while_main_fails: a.holdWhileMainFails,
    triage: a.triage,
    max_tokens: a.maxTokens,
    max_hours: a.maxHours,
    budget_hand_started: a.budgetHandStarted,
    checks: v.checks,
    rerun_failed_checks: v.rerunFailedChecks,
    rerun_only_failed: v.rerunOnlyFailed,
    reviewer: v.reviewer,
    review_while_checking: v.reviewWhileChecking,
    reviewer_cli: v.reviewerCli,
    max_rounds: v.maxRounds,
    keep_current: s.agents.landing.keepCurrent,
  };
}

/** The projects a per-project setting names. */
function projectIds(s: Settings): string[] {
  const ids = new Set<string>();
  const l = s.agents.landing;
  for (const rec of [l.mode, l.localMerge, l.batch, l.autoMerge, l.keepBoth, s.agents.verification.gateBatch, s.agents.autopilot.fixMain, s.agents.autopilot.models, s.agents.autopilot.extensions]) {
    for (const id of Object.keys(rec ?? {})) ids.add(id);
  }
  return [...ids];
}

/** A project's own settings the line reads, as they apply (defaults for a project not listed). */
function projectValues(s: Settings, projectId: string): Partial<Record<LineChangeSetting, LineChangeValue>> {
  const l = s.agents.landing;
  return {
    builder_models: autopilotModelsValue(s, projectId),
    builder_extensions: autopilotExtensionsValue(s, projectId),
    gate_batch: gateBatchOf(s, projectId),
    landing_mode: landingModeOf(s, projectId),
    landing_push: l.localMerge[projectId]?.push === true,
    landing_batch: landingBatchOf(s, projectId),
    forge_auto_merge: l.autoMerge[projectId]?.on === true,
    keep_both: l.keepBoth[projectId] !== false,
    fix_main: fixMainOn(s, projectId),
  };
}

/** The typed values the line reads from the settings. */
export function lineValuesOf(s: Settings): LineValues {
  return {
    global: globalValues(s),
    projects: Object.fromEntries(projectIds(s).map((id) => [id, projectValues(s, id)])),
    // No project has an empty id.
    unlisted: projectValues(s, ''),
  };
}

/**
 * What changed between two sets of values, at `at`: one entry per setting (and project) whose value differs. A
 * setting `before` does not have (another build stored it) is not a change.
 */
export function lineChangesOf(before: LineValues, after: LineValues, at: number): LineChange[] {
  const out: LineChange[] = [];
  const compare = (b: Values, a: Values, projectId?: string) => {
    for (const [setting, to] of Object.entries(a)) {
      const from = b[setting];
      if (from === undefined || from === to) continue;
      const parsed = LineChange.safeParse({ at, setting, from, to, ...(projectId ? { projectId } : {}) });
      if (parsed.success) out.push(parsed.data);
    }
  };
  compare(before.global, after.global);
  const ids = new Set([...Object.keys(before.projects), ...Object.keys(after.projects)]);
  for (const id of [...ids].sort()) compare(before.projects[id] ?? before.unlisted, after.projects[id] ?? after.unlisted, id);
  return out;
}

/** What changed on the line between two saved settings, at `at`: one entry per setting (and project) whose value differs. */
export function lineChangesBetween(before: Settings, after: Settings, at: number): LineChange[] {
  return lineChangesOf(lineValuesOf(before), lineValuesOf(after), at);
}

const Stored = z.array(z.unknown());

export class LineChanges {
  constructor(
    private readonly kv: KvRepo,
    private readonly now: () => number = Date.now,
  ) {}

  /** Every kept change, oldest first; an entry this build cannot read is left out. */
  private all(): LineChange[] {
    return (this.kv.get(LINE_CHANGES_KEY, Stored) ?? []).flatMap((x) => {
      const p = LineChange.safeParse(x);
      return p.success ? [p.data] : [];
    });
  }

  /** Compare two saved settings and append what changed on the line; returns the new entries. */
  record(before: Settings, after: Settings): LineChange[] {
    const added = lineChangesBetween(before, after, this.now());
    if (added.length === 0) return added;
    this.kv.set(LINE_CHANGES_KEY, [...this.all(), ...added].slice(-LINE_CHANGES_KEEP));
    return added;
  }

  /**
   * Newest first: the global changes and, with `projectId`, that project's own; without it, every project's too.
   * Entries saved together keep their order (the first setting first).
   */
  list(projectId?: string): LineChange[] {
    const all = this.all().filter((c) => projectId === undefined || c.projectId === undefined || c.projectId === projectId);
    return all.map((c, i) => ({ c, i })).sort((x, y) => y.c.at - x.c.at || x.i - y.i).map(({ c }) => c);
  }
}
