import { z } from 'zod';
import { AgentSpec, Id } from './agent.js';

/**
 * Schedules (ADR 0039, amendment "Schedules"): a saved Spawn plus a time rule. While oIDE is open,
 * main starts an ordinary agent from the saved spec at the rule's times, through the same governor as
 * Autopilot. Local to this machine (oIDE's database), never read from a repository; trusted projects
 * only; never Bypass. Missed times (oIDE closed, the computer asleep) are skipped, never caught up.
 */

/** "HH:MM", 24 hours, local time. */
export const ScheduleTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 02:00');
export type ScheduleTime = z.infer<typeof ScheduleTime>;

/** Day numbers as `Date.getDay()` gives them: 0 = Sunday … 6 = Saturday. */
export const Weekday = z.number().int().min(0).max(6);

export const SCHEDULE_HOURS_MAX = 168;

export const ScheduleRule = z.discriminatedUnion('kind', [
  /** Every day at `time`. */
  z.object({ kind: z.literal('daily'), time: ScheduleTime }),
  /** On the chosen weekdays at `time`. */
  z.object({
    kind: z.literal('weekdays'),
    days: z
      .array(Weekday)
      .min(1, 'Pick at least one day')
      .max(7)
      .transform((d) => [...new Set(d)].sort((a, b) => a - b)),
    time: ScheduleTime,
  }),
  /** Every `every` hours, counted from when the schedule was saved or switched on. */
  z.object({
    kind: z.literal('hours'),
    every: z.number().int().min(1, 'At least every hour').max(SCHEDULE_HOURS_MAX),
  }),
]);
export type ScheduleRule = z.infer<typeof ScheduleRule>;
export type ScheduleRuleInput = z.input<typeof ScheduleRule>;
export type ScheduleRuleKind = ScheduleRule['kind'];

/**
 * The part of a Spawn a schedule keeps: what the agent does and how it runs. Every run works in its
 * own new worktree from main, one attempt, no attachments. Never Bypass (refused when saved and again
 * when run).
 */
export const ScheduleSpec = AgentSpec.pick({
  provider: true,
  projectId: true,
  title: true,
  autoTitle: true,
  goal: true,
  context: true,
  mode: true,
  strategy: true,
  customModel: true,
  accountId: true,
  techniques: true,
  extensions: true,
  extensionsOnly: true,
}).refine((s) => s.mode !== 'bypassPermissions', {
  message: 'A schedule never runs in Bypass. Pick another mode.',
  path: ['mode'],
});
export type ScheduleSpec = z.infer<typeof ScheduleSpec>;
export type ScheduleSpecInput = z.input<typeof ScheduleSpec>;

/**
 * How a due time ended:
 * - `started`: an agent started (`agentId`);
 * - `missed`: oIDE was closed or the computer asleep at the time (or the clock jumped past it);
 * - `live`: the previous run's agent was still on the Wall, working or waiting for the person;
 * - `limits`: the governor held it for 30 minutes (`hold` says which line);
 * - `failed`: the start was refused (the project is closed or not trusted, a bad spec; `detail`).
 */
export const SCHEDULE_OUTCOMES = ['started', 'missed', 'live', 'limits', 'failed'] as const;
export const ScheduleOutcome = z.enum(SCHEDULE_OUTCOMES);
export type ScheduleOutcome = z.infer<typeof ScheduleOutcome>;

/** The governor's account lines, shared with Autopilot (services/governor.ts). */
export const GOVERNOR_HOLDS = ['no_slot', 'rate_limited', 'usage_ceiling', 'signed_out'] as const;
export const GovernorHold = z.enum(GOVERNOR_HOLDS);
export type GovernorHold = z.infer<typeof GovernorHold>;

export const ScheduleRun = z.object({
  /** The due time this run was for (or when Run now was pressed). */
  at: z.number(),
  outcome: ScheduleOutcome,
  agentId: Id.optional(),
  /** Run now (the user's click), not the rule. */
  manual: z.boolean().optional(),
  hold: GovernorHold.optional(),
  /** Why a start failed, in oIDE's words (no repository text). */
  detail: z.string().max(500).optional(),
});
export type ScheduleRun = z.infer<typeof ScheduleRun>;

export const Schedule = z.object({
  id: Id,
  spec: ScheduleSpec,
  rule: ScheduleRule,
  enabled: z.boolean(),
  /** Every-N-hours rules count from here (set by main when saved or switched on). */
  anchorAt: z.number(),
  /** The due time the schedule waits for (unset while off). */
  nextRunAt: z.number().optional(),
  lastRun: ScheduleRun.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Schedule = z.infer<typeof Schedule>;

/** A schedule as the UI shows it: what it is waiting on right now. */
export const ScheduleView = Schedule.extend({
  /** A due run the governor holds back for now (it is skipped 30 minutes after its time). */
  holding: GovernorHold.optional(),
});
export type ScheduleView = z.infer<typeof ScheduleView>;

/** Create (no id) or update a schedule. */
export const ScheduleSaveInput = z.object({
  id: Id.optional(),
  spec: ScheduleSpec,
  rule: ScheduleRule,
  enabled: z.boolean().default(true),
});
export type ScheduleSaveInput = z.input<typeof ScheduleSaveInput>;

/** A due run the governor holds is skipped this long after its time. */
export const SCHEDULE_GRACE_MS = 30 * 60_000;
/** A due time first seen later than this after it (oIDE was closed, asleep, the clock jumped) is missed. */
export const SCHEDULE_LATE_MS = 2 * 60_000;
/** Most schedules on one machine. */
export const SCHEDULES_MAX = 100;

const HOUR = 60 * 60_000;

function hm(time: string): [number, number] {
  const [h, m] = time.split(':');
  return [Number(h), Number(m)];
}

/**
 * The first time the rule is due strictly after `after` (local time). `anchorAt` anchors every-N-hours
 * rules. A local time that does not exist on a day (the spring daylight-saving jump) runs as far past
 * the jump as it was past the skipped hour (02:30 runs at 03:30); one that exists twice (the autumn
 * change) runs once, at its first occurrence.
 */
export function nextRunAfter(rule: ScheduleRule, after: number, anchorAt: number): number {
  if (rule.kind === 'hours') {
    const step = rule.every * HOUR;
    if (after < anchorAt) return anchorAt + step;
    return anchorAt + (Math.floor((after - anchorAt) / step) + 1) * step;
  }
  const [h, m] = hm(rule.time);
  const from = new Date(after);
  // Eight days covers every weekday set (and a day lost to a daylight-saving change).
  for (let i = 0; i <= 8; i++) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i, h, m, 0, 0);
    // The calendar day asked for (a time pushed past midnight by a DST change still belongs to it).
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i).getDay();
    if (rule.kind === 'weekdays' && !rule.days.includes(day)) continue;
    if (d.getTime() > after) return d.getTime();
  }
  // Unreachable for a valid rule; a day later keeps the service safe.
  return after + 24 * HOUR;
}

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The rule in words: "Daily at 02:00", "Weekdays at 02:00", "Mon, Thu at 09:30", "Every 6 hours". */
export function describeRule(rule: ScheduleRule): string {
  if (rule.kind === 'hours') return rule.every === 1 ? 'Every hour' : `Every ${rule.every} hours`;
  if (rule.kind === 'daily') return `Daily at ${rule.time}`;
  const days = [...rule.days].sort((a, b) => a - b);
  const key = days.join(',');
  if (key === '0,1,2,3,4,5,6') return `Daily at ${rule.time}`;
  if (key === '1,2,3,4,5') return `Weekdays at ${rule.time}`;
  if (key === '0,6') return `Weekends at ${rule.time}`;
  // Monday first, as people read a week.
  const ordered = [...days.filter((d) => d !== 0), ...days.filter((d) => d === 0)];
  return `${ordered.map((d) => DAY_SHORT[d]).join(', ')} at ${rule.time}`;
}

/** Why a run did not start, in plain words, for the Schedules list. */
export function scheduleOutcomeText(run: Pick<ScheduleRun, 'outcome' | 'hold' | 'detail'>): string {
  switch (run.outcome) {
    case 'started':
      return 'Started';
    case 'missed':
      return 'Missed: oIDE was closed or the computer asleep';
    case 'live':
      return 'Skipped: the previous run is still on the Agents screen (working, or waiting for you)';
    case 'limits':
      return `Skipped: ${governorHoldText(run.hold ?? 'no_slot')}`;
    case 'failed':
      return `Not started${run.detail ? `: ${run.detail}` : ''}`;
  }
}

export function governorHoldText(hold: GovernorHold): string {
  switch (hold) {
    case 'no_slot':
      return 'no free slot on this computer (Max running) or an agent queued for one';
    case 'rate_limited':
      return 'the plan is rate-limited';
    case 'usage_ceiling':
      return 'plan usage is above the Autopilot ceiling';
    case 'signed_out':
      return 'the CLI is not signed in';
  }
}

/** The goal's first line, shortened, for lists. */
export function scheduleLabel(goal: string, max = 80): string {
  const line = goal.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line || 'Untitled schedule';
}
