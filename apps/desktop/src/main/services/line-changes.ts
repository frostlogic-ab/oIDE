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

/** One setting's value, global or for a project. */
interface Value {
  setting: LineChangeSetting;
  projectId?: string;
  value: LineChangeValue;
}

/** The global settings the line reads, as typed values. */
function globalValues(s: Settings): Value[] {
  const a = s.agents.autopilot;
  const v = s.agents.verification;
  const g = (setting: LineChangeSetting, value: LineChangeValue): Value => ({ setting, value });
  return [
    g('max_running', s.agents.maxRunning),
    g('default_provider', s.spawn.defaultProvider),
    g('technique_default', s.techniques.filter((t) => t.enabledByDefault && !t.extension).length),
    g('human_paths', s.permissions.humanPaths.length),
    g('usage_ceiling', a.usageCeiling),
    g('starts_per_day', a.startsPerDay),
    g('review_wip', a.reviewWip),
    g('gate_reserve', a.gateReserve),
    g('hold_while_main_fails', a.holdWhileMainFails),
    g('triage', a.triage),
    g('max_tokens', a.maxTokens),
    g('max_hours', a.maxHours),
    g('budget_hand_started', a.budgetHandStarted),
    g('checks', v.checks),
    g('rerun_failed_checks', v.rerunFailedChecks),
    g('rerun_only_failed', v.rerunOnlyFailed),
    g('reviewer', v.reviewer),
    g('review_while_checking', v.reviewWhileChecking),
    g('reviewer_cli', v.reviewerCli),
    g('max_rounds', v.maxRounds),
    g('keep_current', s.agents.landing.keepCurrent),
  ];
}

/** The projects either side names in a per-project setting. */
function projectIds(...list: Settings[]): string[] {
  const ids = new Set<string>();
  for (const s of list) {
    const l = s.agents.landing;
    for (const rec of [l.mode, l.localMerge, l.batch, l.autoMerge, l.keepBoth, s.agents.verification.gateBatch, s.agents.autopilot.fixMain, s.agents.autopilot.models, s.agents.autopilot.extensions]) {
      for (const id of Object.keys(rec ?? {})) ids.add(id);
    }
  }
  return [...ids].sort();
}

/** A project's own settings the line reads, as they apply (defaults for a project not listed). */
function projectValues(s: Settings, projectId: string): Value[] {
  const l = s.agents.landing;
  const p = (setting: LineChangeSetting, value: LineChangeValue): Value => ({ setting, projectId, value });
  return [
    p('builder_models', autopilotModelsValue(s, projectId)),
    p('builder_extensions', autopilotExtensionsValue(s, projectId)),
    p('gate_batch', gateBatchOf(s, projectId)),
    p('landing_mode', landingModeOf(s, projectId)),
    p('landing_push', l.localMerge[projectId]?.push === true),
    p('landing_batch', landingBatchOf(s, projectId)),
    p('forge_auto_merge', l.autoMerge[projectId]?.on === true),
    p('keep_both', l.keepBoth[projectId] !== false),
    p('fix_main', fixMainOn(s, projectId)),
  ];
}

/** What changed on the line between two saved settings, at `at`: one entry per setting (and project) whose value differs. */
export function lineChangesBetween(before: Settings, after: Settings, at: number): LineChange[] {
  const pairs: Array<[Value[], Value[]]> = [[globalValues(before), globalValues(after)]];
  for (const id of projectIds(before, after)) pairs.push([projectValues(before, id), projectValues(after, id)]);
  const out: LineChange[] = [];
  for (const [b, a] of pairs) {
    for (let i = 0; i < a.length; i++) {
      const from = b[i]!.value;
      const to = a[i]!.value;
      if (from === to) continue;
      const parsed = LineChange.safeParse({ at, setting: a[i]!.setting, from, to, ...(a[i]!.projectId ? { projectId: a[i]!.projectId } : {}) });
      if (parsed.success) out.push(parsed.data);
    }
  }
  return out;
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
