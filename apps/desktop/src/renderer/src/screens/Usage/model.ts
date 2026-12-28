import { FLOW_STAGES, LANDING_STATES, LOCAL_LANDING_HOLDS, localLandingHoldText, tokenSum, type FlowGateBatches, type FlowLandings, type FlowNumbers, type FlowStage, type FlowStages, type LandingState, type LocalLandingHold, type UsageFlow, type UsageFlowWeek, type UsageRange, type UsageStats, type UsageStatsDay, type SubscriptionBucket, type SubscriptionUsage } from '@oide/protocol';
import { flowDuration, formatDuration, formatTokens, plural } from '../../lib/format';

export { flowDuration };

/** One bar of a chart: `label` names it in the tooltip and table, `tick` on the x axis (sparse). */
export interface Bar {
  key: string;
  label: string;
  tick?: string;
  value: number;
  /** Nothing to measure in this period (shown as "No data", not as 0). */
  missing?: boolean;
}

/** Local date of a `YYYY-MM-DD` day (not UTC midnight, which is the day before west of Greenwich). */
export function parseDay(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1);
}

const fmt = (date: string, opts: Intl.DateTimeFormatOptions) => parseDay(date).toLocaleDateString(undefined, opts);

/** "Tue 3 Mar". */
export function dayLabel(date: string): string {
  return fmt(date, { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * The bars of a per-day chart. A year is shown per week (52 bars, the last one ending today, the first taking the odd day); 7 and
 * 30 days per day. `pick` reads the value of a day.
 */
export function dayBars(range: UsageRange, days: UsageStatsDay[], pick: (d: UsageStatsDay) => number): Bar[] {
  if (range !== '1y') {
    return days.map((d, i) => ({
      key: d.date,
      label: dayLabel(d.date),
      ...(range === '7d' ? { tick: fmt(d.date, { weekday: 'short' }) } : i % 5 === (days.length - 1) % 5 ? { tick: fmt(d.date, { day: 'numeric', month: 'short' }) } : {}),
      value: pick(d),
    }));
  }
  const weeks: UsageStatsDay[][] = [];
  for (let end = days.length; end > 0; end -= 7) weeks.unshift(days.slice(Math.max(0, end - 7), end));
  // 365 days are 52 weeks and a day: the odd day joins the first week rather than drawing a stub bar.
  if (weeks.length > 1 && weeks[0]!.length < 7) weeks.splice(0, 2, [...weeks[0]!, ...weeks[1]!]);
  let lastMonth = -1;
  return weeks.map((w) => {
    const first = w[0]!;
    const month = parseDay(first.date).getMonth();
    // Tick the first week of every other month.
    const tick = month !== lastMonth && month % 2 === 0 ? fmt(first.date, { month: 'short' }) : undefined;
    lastMonth = month;
    return {
      key: first.date,
      label: `Week of ${fmt(first.date, { day: 'numeric', month: 'short' })}`,
      ...(tick ? { tick } : {}),
      value: w.reduce((n, d) => n + pick(d), 0),
    };
  });
}

/** The smallest 1, 2 or 5 × 10^k at or above `max` (axis top); 1 for an empty chart. */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 5, 10]) if (m * p >= max) return m * p;
  return 10 * p;
}

/** "+24%", "−8%", or undefined when there is nothing to compare with. */
export function change(now: number, before: number): string | undefined {
  if (before <= 0) return undefined;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return '±0%';
  return pct > 0 ? `+${pct}%` : `−${Math.abs(pct)}%`;
}

export const RANGE_LABEL: Record<UsageRange, string> = { '7d': 'Last 7 days', '30d': 'Last 30 days', '1y': 'Last year' };
const PERIOD: Record<UsageRange, string> = { '7d': 'the 7 days before', '30d': 'the 30 days before', '1y': 'the year before' };

export function percent(part: number, whole: number): string {
  if (whole <= 0) return '0%';
  const p = (part / whole) * 100;
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
}

const HOUR = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function hourBars(hours: number[]): Bar[] {
  return hours.map((value, h) => ({ key: String(h), label: `${HOUR(h)} – ${HOUR((h + 1) % 24)}`, ...(h % 6 === 0 ? { tick: HOUR(h) } : {}), value }));
}

export function weekdayBars(weekdays: number[]): Bar[] {
  return weekdays.map((value, i) => ({ key: WEEKDAYS[i]!, label: WEEKDAYS[i]!, tick: WEEKDAYS[i]!.slice(0, 3), value }));
}

/** Index of the largest value, or -1 when all are 0. */
function peak(values: number[]): number {
  let best = -1;
  values.forEach((v, i) => {
    if (v > 0 && (best < 0 || v > values[best]!)) best = i;
  });
  return best;
}

export interface Fact {
  id: string;
  label: string;
  value: string;
  detail?: string;
}

/** The "How you work" list: only facts the range has data for. */
export function facts(s: UsageStats): Fact[] {
  const out: Fact[] = [];
  const total = tokenSum(s.totals);
  const n = s.sessions.total;
  const h = peak(s.hours);
  if (h >= 0) out.push({ id: 'peak-hour', label: 'Most sessions start', value: `${HOUR(h)} – ${HOUR((h + 1) % 24)}`, detail: plural(s.hours[h]!, 'session') });
  const w = peak(s.weekdays);
  if (w >= 0) out.push({ id: 'peak-weekday', label: 'Busiest weekday', value: WEEKDAYS[w]!, detail: plural(s.weekdays[w]!, 'session') });
  if (s.busiestDay) out.push({ id: 'busiest-day', label: 'Busiest day', value: dayLabel(s.busiestDay.date), detail: `${formatTokens(s.busiestDay.tokens)} tokens` });
  if (s.longestStreak > 1) out.push({ id: 'streak', label: 'Longest streak', value: plural(s.longestStreak, 'day'), detail: s.currentStreak > 0 ? `${plural(s.currentStreak, 'day')} running now` : undefined });
  if (n > 0 && total > 0) out.push({ id: 'per-session', label: 'Tokens per session', value: formatTokens(Math.round(total / n)), detail: 'on average' });
  if (s.sessions.medianMs !== undefined) out.push({ id: 'median', label: 'Typical session', value: formatDuration(s.sessions.medianMs), detail: 'median, start to end' });
  if (total > 0) out.push({ id: 'cache', label: 'Served from cache', value: percent(s.totals.cacheRead, total), detail: 'of all tokens were cache reads' });
  if (n > 0 && s.sessions.inWorktree > 0) out.push({ id: 'worktree', label: 'In their own worktree', value: percent(s.sessions.inWorktree, n), detail: 'of sessions' });
  if (s.sessions.merged + s.sessions.discarded > 0)
    out.push({
      id: 'merged',
      label: 'Merged',
      value: plural(s.sessions.merged, 'session'),
      detail: s.sessions.discarded ? `${s.sessions.discarded} discarded` : undefined,
    });
  if (s.sessions.parallel > 0) out.push({ id: 'parallel', label: 'Parallel attempts', value: plural(s.sessions.parallel, 'session'), detail: 'ran as one of several attempts' });
  if (s.sessions.subagents > 0) out.push({ id: 'subagents', label: 'Subagents', value: String(s.sessions.subagents), detail: n > 0 ? `${(s.sessions.subagents / n).toFixed(1)} per session` : undefined });
  return out;
}

/** "+24% vs the 7 days before". */
export function changeText(s: UsageStats): string | undefined {
  const c = change(tokenSum(s.totals), s.previousTotal);
  return c ? `${c} vs ${PERIOD[s.range]}` : undefined;
}

/* ------------------------------------------------------------------ flow */

/** The Flow tiles: only numbers the range has data for (no empty tiles). */
export function flowTiles(f: FlowNumbers): Fact[] {
  const out: Fact[] = [];
  if (f.leadMs) {
    const from = f.leadMs.fromApproval === f.leadMs.n ? 'approval' : f.leadMs.fromApproval === 0 ? 'start' : 'approval or start';
    out.push({ id: 'lead', label: 'Lead time', value: flowDuration(f.leadMs.median), detail: `median, ${from} to merge · 90th percentile ${flowDuration(f.leadMs.p90)}` });
  }
  if (f.workingMs) out.push({ id: 'working', label: 'Working time', value: flowDuration(f.workingMs.median), detail: `median, start to last submit · 90th ${flowDuration(f.workingMs.p90)}` });
  if (f.waitingMs) out.push({ id: 'waiting', label: 'Waiting for you', value: flowDuration(f.waitingMs.median), detail: `median, ready to your feedback or merge · ${plural(f.waitingMs.n, 'wait')}` });
  if (f.gated > 0) out.push({ id: 'yield', label: 'First-pass yield', value: percent(f.firstPass, f.gated), detail: `${f.firstPass} of ${plural(f.gated, 'gated submission')} Verified in round 1` });
  if (f.budgetHits) out.push({ id: 'budget', label: 'Hit their budget', value: String(f.budgetHits), detail: `${plural(f.budgetHits, 'card')} paused over the budget per card (tokens or working time)` });
  if (f.checkedMs) out.push({ id: 'checked', label: 'Submit to checks done', value: flowDuration(f.checkedMs.median), detail: `median · 90th percentile ${flowDuration(f.checkedMs.p90)} · ${plural(f.checkedMs.n, 'check run')}` });
  const b = f.gateBatches;
  if (b) {
    const per = runsPerSubmission(b);
    out.push({ id: 'batch-runs', label: 'Check runs per submission', value: per === undefined ? '—' : runsText(per), detail: `${plural(b.runs, 'run')} for ${plural(b.submissions, 'submission')} in ${plural(b.batches, 'gate batch', 'gate batches')}` });
    if (b.answered) out.push({ id: 'batch-failed', label: 'Gate batches that failed', value: percent(b.failed, b.answered), detail: `${b.failed} of ${plural(b.answered, 'batch', 'batches')} that answered` });
  }
  if (f.tokensPerMerge) out.push({ id: 'tokens', label: 'Tokens per merged change', value: formatTokens(f.tokensPerMerge.median), detail: `median of ${plural(f.tokensPerMerge.n, 'merge')}` });
  const o = f.outcome;
  if (o.merged + o.discarded + o.closed + o.open > 0) {
    const closed = o.closed ? ` · ${o.closed} archived` : '';
    out.push({ id: 'outcome', label: 'Outcome', value: `${o.merged} merged`, detail: `${o.discarded} discarded${closed} · ${o.open} still open, of agents started in this range` });
  }
  return out;
}

/** The fix-round rows, by send-backs (all four, so a zero reads as zero). Row 0 also holds gates handed over or needing a person at once. */
export const ROUND_LABELS = ['No send-back', '1 send-back', '2 send-backs', '3 or more'];

function weekLabel(start: string): string {
  return `Week of ${fmt(start, { day: 'numeric', month: 'short' })}`;
}

function weekTick(weeks: UsageFlowWeek[], i: number): string | undefined {
  const every = weeks.length > 20 ? 8 : weeks.length > 6 ? 2 : 1;
  return (weeks.length - 1 - i) % every === 0 ? fmt(weeks[i]!.start, { day: 'numeric', month: 'short' }) : undefined;
}

/** Median lead time per week, in ms (a week without merges is "No data"). */
export function leadBars(weeks: UsageFlowWeek[]): Bar[] {
  return weeks.map((w, i) => {
    const tick = weekTick(weeks, i);
    return { key: w.start, label: weekLabel(w.start), ...(tick ? { tick } : {}), value: w.leadMs ?? 0, ...(w.leadMs === undefined ? { missing: true } : {}) };
  });
}

/** First-pass yield per week, in percent (a week without gate ends is "No data"). */
export function yieldBars(weeks: UsageFlowWeek[]): Bar[] {
  return weeks.map((w, i) => {
    const tick = weekTick(weeks, i);
    return { key: w.start, label: weekLabel(w.start), ...(tick ? { tick } : {}), value: w.gated > 0 ? Math.round((w.firstPass / w.gated) * 100) : 0, ...(w.gated === 0 ? { missing: true } : {}) };
  });
}

/** Flaky checks per week (failed, then passed on the gate's rerun); a week without gate ends or flaky checks is "No data". */
export function flakyBars(weeks: UsageFlowWeek[]): Bar[] {
  return weeks.map((w, i) => {
    const tick = weekTick(weeks, i);
    return { key: w.start, label: weekLabel(w.start), ...(tick ? { tick } : {}), value: w.flaky ?? 0, ...(w.gated === 0 && !w.flaky ? { missing: true } : {}) };
  });
}

/**
 * Rounds on check failures not caused by the branch per week: main failed them too, or the agent answered
 * with no change. A week without gate ends or such rounds is "No data".
 */
export function notBranchBars(weeks: UsageFlowWeek[]): Bar[] {
  return weeks.map((w, i) => {
    const tick = weekTick(weeks, i);
    return { key: w.start, label: weekLabel(w.start), ...(tick ? { tick } : {}), value: w.notBranch ?? 0, ...(w.gated === 0 && !w.notBranch ? { missing: true } : {}) };
  });
}

/** Time agents spent in their worktree setup per week (the sum; `setup` flow events). A week without one is "No data". */
export function setupBars(weeks: UsageFlowWeek[]): Bar[] {
  return weeks.map((w, i) => {
    const tick = weekTick(weeks, i);
    return { key: w.start, label: weekLabel(w.start), ...(tick ? { tick } : {}), value: w.setup?.totalMs ?? 0, ...(w.setup ? {} : { missing: true }) };
  });
}

/** A weekly chart is worth drawing with two or more weeks and data in at least one. */
/**
 * Check runs per batched submission (gate batches, ADR 0050): every run a batch cost (its hunt for a culprit included) over
 * the submissions it checked. Below 1, batching saved runs. Undefined: no submission.
 */
export function runsPerSubmission(b: FlowGateBatches | undefined): number | undefined {
  return b && b.submissions > 0 ? b.runs / b.submissions : undefined;
}

/** "0.6": one decimal. */
export function runsText(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1);
}

/** Check runs per batched submission per week (a week without gate batches is "No data"). */
export function batchRunBars(weeks: UsageFlowWeek[]): Bar[] {
  return weeks.map((w, i) => {
    const tick = weekTick(weeks, i);
    const per = runsPerSubmission(w.gateBatches);
    return { key: w.start, label: weekLabel(w.start), ...(tick ? { tick } : {}), value: per ?? 0, ...(per === undefined ? { missing: true } : {}) };
  });
}

/** Gate batches that failed per week, in percent of those that answered (a week without one is "No data"). */
export function batchFailedBars(weeks: UsageFlowWeek[]): Bar[] {
  return weeks.map((w, i) => {
    const tick = weekTick(weeks, i);
    const b = w.gateBatches;
    return { key: w.start, label: weekLabel(w.start), ...(tick ? { tick } : {}), value: b?.answered ? Math.round((b.failed / b.answered) * 100) : 0, ...(!b?.answered ? { missing: true } : {}) };
  });
}

export function chartable(bars: Bar[]): boolean {
  return bars.length > 1 && bars.some((b) => !b.missing);
}

const LANDING_LABELS: Record<LandingState, string> = {
  waiting: 'Behind others',
  holding: 'Queue held',
  updating: 'Merging main in',
  checking: 'Checks',
  merging: 'Merging',
  pushing: 'Pushing',
  out: 'Fixes and retries',
};

const landingDuration = (ms: number) => (ms < 60_000 ? '<1m' : flowDuration(ms));

export interface LandingRow {
  key: string;
  name: string;
  /** "median 18m · 90th percentile 42m · 12 landings". */
  time: string;
  /** "Mostly checks: 14m of 18m on average · 1.2 check runs each". */
  mostly: string;
  /** The states it spent time in, in the order a landing goes through them: the mean per landing, and the share of the whole. */
  parts: Array<{ state: LandingState; label: string; value: string; percent: number }>;
  /** "Queue held: an unfinished merge or uncommitted files in the project folder 3m, paused 1m". */
  holds?: string;
  /** "Submit to checks done: median 12m": the project's gate checks, next to its landing time. */
  checked?: string;
}

/** Verified → merged per project whose work the landing queue merged in the range. */
export function landingRows(f: UsageFlow): LandingRow[] {
  return f.projects.flatMap((p) => (p.landings ? [{ ...landingRow(p.projectId ?? 'unknown', p.name, p.landings), ...(p.checkedMs ? { checked: `Submit to checks done: median ${landingDuration(p.checkedMs.median)}` } : {}) }] : []));
}

/**
 * A hold in recorded landing times. `main_dirty` there also counts the time one agent waited because git refused to
 * land over uncommitted files (`blocked_uncommitted`), so it must not claim an unfinished merge alone.
 */
const heldFor = (h: LocalLandingHold): string => (h === 'main_dirty' ? 'an unfinished merge or uncommitted files in the project folder' : localLandingHoldText(h));

function landingRow(key: string, name: string, l: FlowLandings): LandingRow {
  const n = l.totalMs.n;
  const sum = LANDING_STATES.reduce((t, s) => t + (l.ms[s] ?? 0), 0);
  const parts = LANDING_STATES.flatMap((state) => {
    const ms = l.ms[state] ?? 0;
    return ms > 0 ? [{ state, ms, label: LANDING_LABELS[state], value: landingDuration(ms / n), percent: (ms / sum) * 100 }] : [];
  });
  const most = [...parts].sort((a, b) => b.ms - a.ms)[0];
  const runs = Math.round((l.checkRuns / n) * 10) / 10;
  const holds = LOCAL_LANDING_HOLDS.flatMap((h) => (l.holds[h] ? [{ h, ms: l.holds[h] }] : [])).sort((a, b) => b.ms - a.ms);
  return {
    key,
    name,
    time: `median ${landingDuration(l.totalMs.median)} · 90th percentile ${landingDuration(l.totalMs.p90)} · ${plural(n, 'landing')}`,
    mostly: `${most ? `Mostly ${most.label.toLowerCase()}: ${most.value} of ${landingDuration(sum / n)} on average · ` : ''}${runs} check ${runs === 1 ? 'run' : 'runs'} each`,
    parts: parts.map(({ ms: _ms, ...part }) => part),
    ...(holds.length ? { holds: `Queue held: ${holds.map(({ h, ms }) => `${heldFor(h)} ${landingDuration(ms / n)}`).join(', ')}` } : {}),
  };
}

const STAGE_LABELS: Record<FlowStage, string> = {
  before_start: 'Before the start',
  setup: 'Setup',
  slot_wait: 'Waiting for a slot',
  working: 'Working',
  checks: 'Checks',
  review: 'Review',
  waiting_for_you: 'Waiting for you',
  landing: 'Landing',
};

export interface StageRow {
  key: string;
  name: string;
  /** "mean 6.5 h · 2 merged cards". */
  time: string;
  /** The stages its cards spent time in, in the order work goes through them: the mean per card, and the share of the whole. */
  parts: Array<{ stage: FlowStage; label: string; value: string; percent: number }>;
  /** The bar's accessible name: "Where the time went in alpha, mean per merged card: Working 3.6 h, …". */
  label: string;
}

/** Where each project's lead time went, stage by stage, for the projects with merges in the range. */
export function stageRows(f: UsageFlow): StageRow[] {
  return f.projects.flatMap((p) => (p.stages ? [stageRow(p.projectId ?? 'unknown', p.name, p.stages)] : []));
}

function stageRow(key: string, name: string, s: FlowStages): StageRow {
  const sum = FLOW_STAGES.reduce((t, st) => t + (s.meanMs[st] ?? 0), 0);
  const parts = FLOW_STAGES.flatMap((stage) => {
    const ms = s.meanMs[stage] ?? 0;
    return ms > 0 ? [{ stage, label: STAGE_LABELS[stage], value: landingDuration(ms), percent: (ms / sum) * 100 }] : [];
  });
  return {
    key,
    name,
    time: `mean ${landingDuration(s.leadMeanMs)} · ${plural(s.n, 'merged card')}`,
    parts,
    label: `Where the time went in ${name}, mean per merged card: ${parts.length ? parts.map((p) => `${p.label} ${p.value}`).join(', ') : 'no time'}`,
  };
}

/** The per-project rows, when more than one project has flow. */
export function flowProjects(f: UsageFlow): UsageFlow['projects'] {
  return f.projects.length > 1 ? f.projects : [];
}

/* ------------------------------------------------------- per subscription */

/** A rate against its range average, ×100: the average reads 100. 0 when the average is 0 (nothing to compare with). */
export function indexed(value: number, average: number): number {
  return average > 0 ? (value / average) * 100 : 0;
}

/** "14.2M tok/h". */
export function tokensPerHourText(n: number): string {
  return `${formatTokens(Math.round(n))} tok/h`;
}

/** "0.85%/h": percentage points of the plan window per active hour. */
export function burnText(pointsPerHour: number): string {
  return `${pointsPerHour.toFixed(2)}%/h`;
}

/** Length in minutes of a Codex window (`300m`), or undefined for a named one. */
const windowMinutes = (w: string): number | undefined => (/^\d+m$/.test(w) ? Number(w.slice(0, -1)) : undefined);

/**
 * A plan window as the picker and legend name it: `seven_day` "Weekly", `five_hour` "5-hour", `seven_day_opus`
 * "Weekly Opus", Codex's `10080m` "Weekly" and `300m` "5-hour"; anything else as the CLI gave it.
 */
export function planWindowName(window: string): string {
  const minutes = windowMinutes(window);
  if (minutes !== undefined) {
    if (minutes === 10_080) return 'Weekly';
    if (minutes > 0 && minutes % 1440 === 0) return `${minutes / 1440}-day`;
    if (minutes > 0 && minutes % 60 === 0) return `${minutes / 60}-hour`;
    return `${minutes}-minute`;
  }
  if (window === 'five_hour') return '5-hour';
  if (window === 'seven_day') return 'Weekly';
  const variant = /^seven_day_(.+)$/.exec(window)?.[1];
  if (variant) return `Weekly ${variant.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}`;
  return window.replace(/_/g, ' ');
}

/** The window's kind for telemetry: never its name. */
export function windowKind(window: string | undefined): 'five_hour' | 'seven_day' | 'other' | 'none' {
  if (!window) return 'none';
  const minutes = windowMinutes(window);
  if (window === 'five_hour' || minutes === 300) return 'five_hour';
  if (window === 'seven_day' || minutes === 10_080) return 'seven_day';
  return 'other';
}

/**
 * The runs of consecutive buckets that have a value: the burn line is drawn through each run and broken between
 * them, so a bucket without a reading shows as a gap, never as 0. A run of one is a lone dot.
 */
export function lineSegments(values: ReadonlyArray<number | undefined>): number[][] {
  const out: number[][] = [];
  let run: number[] = [];
  values.forEach((v, i) => {
    if (v === undefined) {
      if (run.length) out.push(run);
      run = [];
    } else run.push(i);
  });
  if (run.length) out.push(run);
  return out;
}

/** Where each reset falls, in bucket units from the left edge (2.5: half-way through the third bucket). Resets outside the buckets are left out. */
export function resetPositions(buckets: ReadonlyArray<Pick<SubscriptionBucket, 'start' | 'end'>>, resets: readonly number[]): number[] {
  const out: number[] = [];
  for (const t of resets) {
    const i = buckets.findIndex((b) => t >= b.start && t < b.end);
    if (i < 0) continue;
    const b = buckets[i]!;
    out.push(i + (b.end > b.start ? (t - b.start) / (b.end - b.start) : 0));
  }
  return out;
}

/**
 * Top of the indexed axis: like `niceMax` with finer round steps (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10^k), so a peak
 * of 204 tops out at 250, not 500, and the bars keep their height. Never below 100 (the dashed average line).
 */
export function indexAxisMax(top: number): number {
  const max = Math.max(100, top);
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= max - 1e-9) return m * p;
  return 10 * p;
}

/** Text size of the labels in a chart drawn for a phone (px). */
export const PHONE_LABEL = 11;
/** Width of one character of such a label, on the wide side, and the least room between two labels (px). */
const LABEL_CHAR = 6.8;
const LABEL_GAP = 5;

/**
 * The x labels that fit under a chart `width` px wide with one column per entry (undefined: a column without a label):
 * every one, or every 2nd, 3rd, … counted from the last, so that none touch. `center` keeps a label inside the chart.
 */
export function fitLabels(labels: ReadonlyArray<string | undefined>, width: number): Array<{ index: number; center: number }> {
  const all = labels.flatMap((text, index) => {
    if (!text) return [];
    const half = (text.length * LABEL_CHAR) / 2;
    return [{ index, half, center: Math.max(half, Math.min(width - half, (width / labels.length) * (index + 0.5))) }];
  });
  for (let every = 1; every <= all.length; every++) {
    const shown = all.filter((_, i) => (all.length - 1 - i) % every === 0);
    if (shown.every((l, i) => i === 0 || l.center - l.half - (shown[i - 1]!.center + shown[i - 1]!.half) >= LABEL_GAP)) return shown.map(({ index, center }) => ({ index, center }));
  }
  return [];
}

/**
 * Where "Reset" starts beside each reset line at `xs` (ascending): on its right, else on its left, or undefined where it
 * would run into another line or word, or past the chart (0 to `right`).
 */
export function fitResets(xs: readonly number[], right: number): Array<number | undefined> {
  const width = 'Reset'.length * LABEL_CHAR;
  let end = 0;
  return xs.map((x, i) => {
    const after = x + 4 + width <= Math.min(right, xs[i + 1] ?? right);
    const start = after ? x + 4 : x - 4 - width;
    if (start < Math.max(end, after ? 0 : (xs[i - 1] ?? 0))) return undefined;
    end = start + width + LABEL_GAP;
    return start;
  });
}

export interface SubscriptionColumn {
  key: string;
  label: string;
  activeHours: number;
  /** Indexed to the range's tokens per hour (both token series share it, so cache reads never stand above the total). */
  total: number;
  cache: number;
  /** Indexed to the range's burn per hour; absent without a reading. */
  burn?: number;
  totalText: string;
  cacheText: string;
  burnText?: string;
}

export interface SubscriptionChartModel {
  columns: SubscriptionColumn[];
  /** Top of the y axis: `indexAxisMax` of the highest index. */
  max: number;
  /** Runs of columns with burn (`lineSegments`). */
  segments: number[][];
  /** Window resets, in column units (`resetPositions`). */
  resets: number[];
  hasTokens: boolean;
  hasBurn: boolean;
}

/** The Per subscription chart: every series on one scale, each divided by its range average ×100. */
export function subscriptionChart(u: SubscriptionUsage): SubscriptionChartModel {
  const avg = u.averages;
  const columns = u.buckets.map((b): SubscriptionColumn => ({
    key: String(b.start),
    label: b.label,
    activeHours: b.activeHours,
    total: indexed(b.tokensPerHour, avg.tokensPerHour),
    cache: indexed(Math.min(b.cacheReadPerHour, b.tokensPerHour), avg.tokensPerHour),
    totalText: tokensPerHourText(b.tokensPerHour),
    cacheText: tokensPerHourText(b.cacheReadPerHour),
    ...(b.burnPerHour !== undefined ? { burn: indexed(b.burnPerHour, avg.burnPerHour ?? 0), burnText: burnText(b.burnPerHour) } : {}),
  }));
  const top = Math.max(0, ...columns.map((c) => Math.max(c.total, c.burn ?? 0)));
  return {
    columns,
    max: indexAxisMax(top),
    segments: lineSegments(columns.map((c) => c.burn)),
    resets: resetPositions(u.buckets, u.resets),
    hasTokens: u.buckets.some((b) => b.tokensPerHour > 0),
    hasBurn: columns.some((c) => c.burn !== undefined),
  };
}

/** "index: range average = 100; tokens 15.3M/h, burn 0.69%/h" (no burn part without readings). */
export function subscriptionFootnote(u: SubscriptionUsage): string {
  const burn = u.averages.burnPerHour !== undefined && u.buckets.some((b) => b.burnPerHour !== undefined) ? `, burn ${burnText(u.averages.burnPerHour)}` : '';
  return `index: range average = 100; tokens ${formatTokens(Math.round(u.averages.tokensPerHour))}/h${burn}`;
}
