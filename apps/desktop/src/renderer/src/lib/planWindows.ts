import { liveWindows, tightestWindow, type CliInfo, type PlanWindowUsage } from '@oide/protocol';

/** Names of the CLI's plan windows (`rate_limit_event`), shared by the status bar and Spawn. */

/** "five_hour" → "Session", "seven_day" → "Week", "seven_day_opus" → "Week (Opus)". */
export function windowLabel(window: string | undefined): { short: string; long: string } {
  if (!window || window === 'plan') return { short: 'Plan', long: 'Plan limit' };
  if (/five_hour|session/i.test(window)) return { short: 'Session', long: 'Session limit' };
  if (/seven_day|week/i.test(window)) {
    // `seven_day_opus` → "Opus", `seven_day_overage_included` → "overage included".
    const rest = window.replace(/^.*?(seven_day|weekly|week)_?/i, '').replace(/_/g, ' ').trim();
    const variant = /^(opus|sonnet|haiku)$/i.test(rest) ? rest[0]!.toUpperCase() + rest.slice(1).toLowerCase() : rest;
    return variant ? { short: `Week (${variant})`, long: `Weekly limit (${variant})` } : { short: 'Week', long: 'Weekly limit' };
  }
  return { short: window.replace(/_/g, ' '), long: `${window.replace(/_/g, ' ')} limit` };
}

const isSession = (w: string) => w === 'five_hour';
const isWeek = (w: string) => w === 'seven_day';

/** Session first, then the week, then its variants, then anything else (stable otherwise). */
function rank(window: string): number {
  if (isSession(window)) return 0;
  if (isWeek(window)) return 1;
  if (/seven_day|week/i.test(window)) return 2;
  return 3;
}

/** Live windows in reading order: session, week, the rest. */
export function orderedWindows(windows: readonly PlanWindowUsage[], now: number): PlanWindowUsage[] {
  return liveWindows(windows, now)
    .map((w, i) => ({ w, i }))
    .sort((a, b) => rank(a.w.window) - rank(b.w.window) || a.i - b.i)
    .map((x) => x.w);
}

/**
 * The windows that get a meter in a compact spot (status bar, Spawn): the session and the week
 * when the CLI reported a percentage for them, plus any other window (a per-model or overage week)
 * that is closer to its limit than both, so the tightest limit is never hidden. Without session and
 * week, the window closest to its limit. Every window is listed in the tooltip.
 */
export function meterWindows(windows: readonly PlanWindowUsage[], now: number): PlanWindowUsage[] {
  const live = orderedWindows(windows, now).filter((w) => typeof w.utilization === 'number');
  const main = live.filter((w) => isSession(w.window) || isWeek(w.window));
  const tightest = tightestWindow(windows, now);
  if (!main.length) return tightest ? [tightest] : [];
  const top = Math.max(...main.map((w) => w.utilization ?? 0));
  return tightest && !main.includes(tightest) && (tightest.utilization ?? 0) > top ? [...main, tightest] : main;
}

/** 0..100, from the CLI's 0..1 utilization. */
export const pctOf = (w: Pick<PlanWindowUsage, 'utilization'>): number => Math.round(Math.min(1, Math.max(0, w.utilization ?? 0)) * 100);

/** A Codex usage window (`CliInfo.usage`, its length in minutes) as people say it: "5 hours", "7 days", "30 days". */
export function codexWindowLabel(minutes: number | undefined): string {
  if (minutes === undefined || minutes <= 0) return 'Usage';
  if (minutes % 1440 === 0) return `${minutes / 1440} ${minutes === 1440 ? 'day' : 'days'}`;
  if (minutes % 60 === 0) return `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`;
  return `${minutes} minutes`;
}

/** The same, for a meter: "5h", "7d", "30d", "90m"; empty without a length. */
export function codexWindowShort(minutes: number | undefined): string {
  if (minutes === undefined || minutes <= 0) return '';
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** The Codex windows still current (one whose reset time passed no longer says anything), shortest first. */
export function liveCodexWindows(usage: CliInfo['usage'], now: number): NonNullable<CliInfo['usage']> {
  return (usage ?? []).filter((u) => u.resetsAt === undefined || u.resetsAt > now).sort((a, b) => (a.windowMinutes ?? 0) - (b.windowMinutes ?? 0));
}
