import { describe, expect, it } from 'vitest';
import { tokenSum, type SubscriptionUsage, type UsageRange, type UsageStats } from '@oide/protocol';
import { mockUsageStats } from '../../lib/mock/usage';
import { WEEKDAYS, burnText, change, changeText, dayBars, facts, indexAxisMax, indexed, lineSegments, niceMax, parseDay, percent, planWindowName, resetPositions, subscriptionChart, subscriptionFootnote, tokensPerHourText, windowKind, fitLabels, fitResets } from './model';

const NOW = new Date(2026, 10, 27, 12).getTime();

/** Deterministic stats with every field present; `over` replaces fields. */
function stats(range: UsageRange = '7d', over: Partial<UsageStats> = {}): UsageStats {
  return { ...mockUsageStats(range, NOW), ...over };
}

/** Stats with nothing in them. */
function emptyStats(range: UsageRange = '7d'): UsageStats {
  const base = mockUsageStats(range, NOW);
  const zero = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  return {
    ...base,
    days: base.days.map((d) => ({ ...d, tokens: zero, sessions: 0 })),
    totals: zero,
    previousTotal: 0,
    sessions: { total: 0, merged: 0, discarded: 0, completed: 0, errored: 0, inWorktree: 0, parallel: 0, subagents: 0 },
    projects: [],
    models: [],
    hours: Array<number>(24).fill(0),
    weekdays: Array<number>(7).fill(0),
    activeDays: 0,
    longestStreak: 0,
    currentStreak: 0,
    busiestDay: undefined,
  };
}

const ids = (s: UsageStats) => facts(s).map((f) => f.id);

describe('parseDay', () => {
  it('reads YYYY-MM-DD as a local calendar day', () => {
    const d = parseDay('2026-03-05');
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 2, 5]);
    expect([d.getHours(), d.getMinutes()]).toEqual([0, 0]);
  });
});

describe('dayBars', () => {
  it('7d: one bar per day, each with an x-axis tick', () => {
    const s = stats('7d');
    const bars = dayBars('7d', s.days, (d) => d.sessions);
    expect(bars).toHaveLength(7);
    expect(bars.every((b) => typeof b.tick === 'string' && b.tick.length > 0)).toBe(true);
    expect(bars.map((b) => b.key)).toEqual(s.days.map((d) => d.date));
    expect(bars.map((b) => b.value)).toEqual(s.days.map((d) => d.sessions));
  });

  it('30d: one bar per day, with sparse ticks that include the last day', () => {
    const s = stats('30d');
    const bars = dayBars('30d', s.days, (d) => tokenSum(d.tokens));
    expect(bars).toHaveLength(30);
    expect(bars.map((b) => b.value)).toEqual(s.days.map((d) => tokenSum(d.tokens)));
    const ticked = bars.filter((b) => b.tick);
    expect(ticked.length).toBeGreaterThan(0);
    expect(ticked.length).toBeLessThan(30);
    expect(bars[29]!.tick).toBeTruthy();
  });

  it('1y: groups the days into 52 weekly buckets (the odd day in the first) that sum to the daily total', () => {
    const s = stats('1y');
    expect(s.days).toHaveLength(365);
    const pick = (d: (typeof s.days)[number]) => tokenSum(d.tokens);
    const bars = dayBars('1y', s.days, pick);
    expect(bars).toHaveLength(52);
    expect(bars[0]!.key).toBe(s.days[0]!.date);
    expect(bars.reduce((n, b) => n + b.value, 0)).toBe(s.days.reduce((n, d) => n + pick(d), 0));
    expect(bars.every((b) => b.label.startsWith('Week of '))).toBe(true);
  });

  it('1y: the last bucket ends on the last day and weeks run oldest first', () => {
    const s = stats('1y');
    const bars = dayBars('1y', s.days, (d) => d.sessions);
    // The last bucket is the 7 days ending on the last day: keyed by the first of them.
    expect(bars[bars.length - 1]!.key).toBe(s.days[s.days.length - 7]!.date);
    expect(bars[bars.length - 1]!.value).toBe(s.days.slice(-7).reduce((n, d) => n + d.sessions, 0));
    // The odd day out (365 = 52 weeks + 1) joins the oldest week: 8 days, keyed by the first.
    expect(bars[0]!.key).toBe(s.days[0]!.date);
    expect(bars[0]!.value).toBe(s.days.slice(0, 8).reduce((n, d) => n + d.sessions, 0));
    const keys = bars.map((b) => b.key);
    expect([...keys].sort()).toEqual(keys);
  });

  it('1y: ticks at most the first week of every other month', () => {
    const bars = dayBars('1y', stats('1y').days, (d) => d.sessions);
    const ticked = bars.filter((b) => b.tick);
    expect(ticked.length).toBeGreaterThan(0);
    expect(ticked.length).toBeLessThanOrEqual(7);
  });

  it('1y: handles fewer than a full year and no days', () => {
    const s = stats('7d');
    expect(dayBars('1y', s.days, (d) => d.sessions)).toHaveLength(1);
    expect(dayBars('1y', [], (d) => d.sessions)).toEqual([]);
  });
});

describe('niceMax', () => {
  it.each([
    [0, 1],
    [-3, 1],
    [1, 1],
    [7, 10],
    [12, 20],
    [450, 500],
    [500, 500],
    [501, 1000],
    [2_300_000, 5_000_000],
  ])('niceMax(%s) is %s', (input, expected) => {
    expect(niceMax(input)).toBe(expected);
  });
});

describe('change', () => {
  it('is undefined without a previous period', () => {
    expect(change(100, 0)).toBeUndefined();
    expect(change(0, 0)).toBeUndefined();
  });
  it('formats growth with a plus', () => expect(change(124, 100)).toBe('+24%'));
  it('formats a drop with a real minus sign', () => expect(change(92, 100)).toBe('−8%'));
  it('formats no change as ±0%', () => {
    expect(change(100, 100)).toBe('±0%');
    expect(change(100.2, 100)).toBe('±0%');
  });
});

describe('changeText', () => {
  it('names the comparison period', () => {
    const base = stats('7d');
    const total = tokenSum(base.totals);
    expect(changeText({ ...base, previousTotal: Math.round(total / 1.24) })).toMatch(/^\+\d+% vs the 7 days before$/);
    expect(changeText({ ...stats('30d'), previousTotal: 10 ** 12 })).toMatch(/^−\d+% vs the 30 days before$/);
    expect(changeText({ ...stats('1y'), previousTotal: 1 })).toMatch(/ vs the year before$/);
  });
  it('is undefined without a previous period', () => {
    expect(changeText({ ...stats('7d'), previousTotal: 0 })).toBeUndefined();
  });
});

describe('percent', () => {
  it('rounds to whole percents', () => {
    expect(percent(1, 2)).toBe('50%');
    expect(percent(2, 3)).toBe('67%');
    expect(percent(5, 5)).toBe('100%');
  });
  it('shows <1% for a share that would round to nothing', () => {
    expect(percent(1, 1000)).toBe('<1%');
    expect(percent(4, 1000)).toBe('<1%');
  });
  it('shows 0% for no share or no whole', () => {
    expect(percent(0, 100)).toBe('0%');
    expect(percent(5, 0)).toBe('0%');
  });
});

describe('facts', () => {
  it('omits every fact when there is no data', () => {
    expect(facts(emptyStats())).toEqual([]);
  });

  it('includes peak hour, peak weekday and cache share when present', () => {
    const hours = Array<number>(24).fill(0);
    hours[15] = 7;
    hours[9] = 3;
    const weekdays = [0, 0, 4, 1, 0, 0, 0];
    const base = emptyStats();
    const s: UsageStats = { ...base, hours, weekdays, totals: { input: 100, output: 100, cacheRead: 700, cacheCreation: 100 } };
    const list = facts(s);
    const byId = Object.fromEntries(list.map((f) => [f.id, f]));
    expect(byId['peak-hour']?.detail).toBe('7 sessions');
    expect(byId['peak-weekday']?.value).toBe(WEEKDAYS[2]);
    expect(byId['peak-weekday']?.detail).toBe('4 sessions');
    expect(byId.cache?.value).toBe('70%');
    expect(ids(s)).toEqual(['peak-hour', 'peak-weekday', 'cache']);
  });

  it('uses the singular for a single session', () => {
    const hours = Array<number>(24).fill(0);
    hours[8] = 1;
    expect(facts({ ...emptyStats(), hours }).find((f) => f.id === 'peak-hour')?.detail).toBe('1 session');
  });

  it('shows a streak only above one day, with the running streak as detail', () => {
    expect(ids({ ...emptyStats(), longestStreak: 1 })).not.toContain('streak');
    const f = facts({ ...emptyStats(), longestStreak: 5, currentStreak: 2 }).find((x) => x.id === 'streak');
    expect(f?.value).toBe('5 days');
    expect(f?.detail).toBe('2 days running now');
    expect(facts({ ...emptyStats(), longestStreak: 5, currentStreak: 0 }).find((x) => x.id === 'streak')?.detail).toBeUndefined();
  });

  it('shows the merged fact only when something was merged or discarded', () => {
    const none = emptyStats();
    expect(ids(none)).not.toContain('merged');
    const s = { ...none, sessions: { ...none.sessions, merged: 3, discarded: 2 } };
    const f = facts(s).find((x) => x.id === 'merged');
    expect(f?.value).toBe('3 sessions');
    expect(f?.detail).toBe('2 discarded');
  });

  it('computes per-session figures only with sessions and tokens', () => {
    const none = emptyStats();
    expect(ids({ ...none, totals: { input: 10, output: 0, cacheRead: 0, cacheCreation: 0 } })).not.toContain('per-session');
    const s = { ...none, sessions: { ...none.sessions, total: 2, subagents: 3 }, totals: { input: 1000, output: 0, cacheRead: 0, cacheCreation: 0 } };
    const list = facts(s);
    expect(list.find((x) => x.id === 'per-session')?.value).toBe('500');
    expect(list.find((x) => x.id === 'subagents')?.detail).toBe('1.5 per session');
  });

  it('is rich for a full payload', () => {
    expect(ids(stats('30d'))).toEqual(expect.arrayContaining(['peak-hour', 'peak-weekday', 'busiest-day', 'streak', 'per-session', 'median', 'cache', 'worktree', 'merged', 'parallel', 'subagents']));
  });
});

describe('per subscription', () => {
  const H = 3_600_000;
  const bucket = (i: number, tokensPerHour: number, cacheReadPerHour: number, burnPerHour?: number) => ({
    start: i * 24 * H,
    end: (i + 1) * 24 * H,
    label: `Day ${i}`,
    activeHours: 4,
    tokensPerHour,
    cacheReadPerHour,
    ...(burnPerHour !== undefined ? { burnPerHour } : {}),
  });
  const usage = (over: Partial<SubscriptionUsage> = {}): SubscriptionUsage => ({
    range: '7d',
    subscriptions: [{ key: 'claude:default', label: 'Default', provider: 'claude', windows: ['seven_day'] }],
    key: 'claude:default',
    window: 'seven_day',
    buckets: [bucket(0, 10_000_000, 8_000_000, 0.5), bucket(1, 20_000_000, 16_000_000), bucket(2, 15_000_000, 12_000_000, 1.5), bucket(3, 15_000_000, 15_000_000, 2)],
    averages: { tokensPerHour: 15_000_000, cacheReadPerHour: 12_750_000, burnPerHour: 1 },
    resets: [2 * 24 * H + 6 * H],
    ...over,
  });

  it('indexes a rate to its range average: the average maps to 100', () => {
    expect(indexed(15, 15)).toBe(100);
    expect(indexed(30, 15)).toBe(200);
    expect(indexed(0.5, 1)).toBe(50);
    expect(indexed(4, 0)).toBe(0);
  });

  it('scales both token series by the tokens average and burn by its own', () => {
    const m = subscriptionChart(usage());
    expect(m.columns.map((c) => c.total)).toEqual([(10 / 15) * 100, (20 / 15) * 100, 100, 100]);
    expect(m.columns.map((c) => c.cache)).toEqual([(8 / 15) * 100, (16 / 15) * 100, 80, 100]);
    expect(m.columns.map((c) => c.burn)).toEqual([50, undefined, 150, 200]);
    // Cache reads are part of the total: never taller.
    for (const c of m.columns) expect(c.cache).toBeLessThanOrEqual(c.total);
    // Axis: a round number at or above the highest index (200).
    expect(m.max).toBe(200);
    expect(m.hasTokens).toBe(true);
    expect(m.hasBurn).toBe(true);
  });

  it('tops the axis at a round number just above the highest index, never below 100', () => {
    expect(indexAxisMax(0)).toBe(100);
    expect(indexAxisMax(100)).toBe(100);
    expect(indexAxisMax(101)).toBe(150);
    expect(indexAxisMax(166)).toBe(200);
    expect(indexAxisMax(204)).toBe(250);
    expect(indexAxisMax(364)).toBe(400);
    expect(indexAxisMax(1_100)).toBe(1_500);
  });

  it('keeps the axis at 100 or more so the average line is always on it', () => {
    const flat = usage({ buckets: [bucket(0, 0, 0), bucket(1, 0, 0)], averages: { tokensPerHour: 0, cacheReadPerHour: 0 } });
    const m = subscriptionChart(flat);
    expect(m.max).toBe(100);
    expect(m.hasTokens).toBe(false);
    expect(m.hasBurn).toBe(false);
  });

  it('labels tokens and burn with their actual values', () => {
    expect(tokensPerHourText(14_200_000)).toBe('14.2M tok/h');
    expect(tokensPerHourText(850_400)).toBe('850k tok/h');
    expect(burnText(0.85)).toBe('0.85%/h');
    expect(burnText(2.5)).toBe('2.50%/h');
    const m = subscriptionChart(usage());
    expect(m.columns[0]!.totalText).toBe('10M tok/h');
    expect(m.columns[0]!.cacheText).toBe('8M tok/h');
    expect(m.columns[0]!.burnText).toBe('0.50%/h');
    expect(m.columns[1]!.burnText).toBeUndefined();
    for (const c of m.columns) if (c.burnText) expect(c.burnText).toMatch(/^\d+\.\d{2}%\/h$/);
  });

  it('breaks the burn line at buckets without a reading', () => {
    expect(lineSegments([1, undefined, 2, 3])).toEqual([[0], [2, 3]]);
    expect(lineSegments([undefined, 1, 2, undefined, undefined, 4])).toEqual([[1, 2], [5]]);
    expect(lineSegments([undefined, undefined])).toEqual([]);
    expect(lineSegments([])).toEqual([]);
    expect(subscriptionChart(usage()).segments).toEqual([[0], [2, 3]]);
  });

  it('places resets inside their bucket and drops the ones outside the range', () => {
    const buckets = usage().buckets;
    expect(resetPositions(buckets, [2 * 24 * H + 6 * H])).toEqual([2.25]);
    expect(resetPositions(buckets, [-H, 10 * 24 * H])).toEqual([]);
  });

  it('names plan windows as people say them', () => {
    expect(planWindowName('seven_day')).toBe('Weekly');
    expect(planWindowName('five_hour')).toBe('5-hour');
    expect(planWindowName('seven_day_opus')).toBe('Weekly Opus');
    expect(planWindowName('10080m')).toBe('Weekly');
    expect(planWindowName('300m')).toBe('5-hour');
    expect(planWindowName('43200m')).toBe('30-day');
    expect(planWindowName('plan')).toBe('plan');
  });

  it('buckets windows for telemetry, never by name', () => {
    expect(windowKind(undefined)).toBe('none');
    expect(windowKind('five_hour')).toBe('five_hour');
    expect(windowKind('300m')).toBe('five_hour');
    expect(windowKind('seven_day')).toBe('seven_day');
    expect(windowKind('10080m')).toBe('seven_day');
    expect(windowKind('seven_day_opus')).toBe('other');
  });

  it('writes the averages in the footnote', () => {
    expect(subscriptionFootnote(usage({ averages: { tokensPerHour: 15_300_000, cacheReadPerHour: 1, burnPerHour: 0.69 } }))).toBe('index: range average = 100; tokens 15.3M/h, burn 0.69%/h');
    const noBurn = usage({ window: undefined, buckets: [bucket(0, 1_000_000, 0)], averages: { tokensPerHour: 1_000_000, cacheReadPerHour: 0 } });
    expect(subscriptionFootnote(noBurn)).toBe('index: range average = 100; tokens 1M/h');
  });
});

describe('labels on a phone', () => {
  const width = (text: string) => text.length * 6.8;

  it('keeps every label that fits, else every 2nd, 3rd, … counted from the last', () => {
    const days = Array.from({ length: 7 }, () => 'Mon');
    expect(fitLabels(days, 260).map((l) => l.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const month = Array.from({ length: 30 }, (_, i) => `Tue ${i + 1}`);
    const shown = fitLabels(month, 270);
    expect(shown.at(-1)!.index).toBe(29);
    expect(shown.length).toBeGreaterThan(2);
    expect(new Set(shown.slice(1).map((l, i) => l.index - shown[i]!.index)).size).toBe(1);
    shown.slice(1).forEach((l, i) => expect(l.center - width(month[l.index]!) / 2).toBeGreaterThan(shown[i]!.center + width(month[shown[i]!.index]!) / 2));
  });

  it('keeps the first and last label inside the chart, and copes with none', () => {
    const [first, last] = fitLabels(['12 December', ...Array<undefined>(50).fill(undefined), '20 December'], 300);
    expect(first!.center - width('12 December') / 2).toBeGreaterThanOrEqual(0);
    expect(last!.center + width('20 December') / 2).toBeLessThanOrEqual(300);
    expect(fitLabels([undefined, undefined], 300)).toEqual([]);
    expect(fitLabels([], 300)).toEqual([]);
  });

  it('names a reset only where the name fits, on the left of the last one', () => {
    // Not over the line at 60 or the one at 110, but beside them.
    expect(fitResets([50, 60, 110, 200], 300)).toEqual([12, 64, 114, 204]);
    // Resets every 5px: no word anywhere between the lines.
    const dense = fitResets(Array.from({ length: 50 }, (_, i) => 40 + i * 5), 300);
    expect(dense.slice(1, -1).every((at) => at === undefined)).toBe(true);
    const [at] = fitResets([290], 300);
    expect(at! + width('Reset')).toBeLessThan(290);
  });
});
