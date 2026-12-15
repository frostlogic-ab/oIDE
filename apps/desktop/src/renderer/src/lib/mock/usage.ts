import { accountKeys, accountLabel, USAGE_RANGE_DAYS, type AccountsSettings, type FlowStages, type SubscriptionUsage, type UsageFlow, type UsageRange, type UsageStats } from '@oide/protocol';
import { projects } from './fixtures';

/** Where a project's lead time went, mean per merged card: a queue project has every stage, the other no approval and no landing. */
function mockStages(n: number, queue: boolean): FlowStages {
  const M = 60_000;
  const meanMs: FlowStages['meanMs'] = queue
    ? { before_start: 52 * M, setup: 3 * M, slot_wait: 11 * M, working: 98 * M, checks: 14 * M, review: 9 * M, waiting_for_you: 47 * M, landing: 26 * M }
    : { setup: 2 * M, working: 71 * M, checks: 9 * M, waiting_for_you: 95 * M };
  return { n, leadMeanMs: Object.values(meanMs).reduce((a, b) => a + b, 0), meanMs };
}

/** Plausible, deterministic `usage.stats` for the browser mock (`pnpm dev:web`). */
export function mockUsageStats(range: UsageRange, now = Date.now(), oideVersion?: string): UsageStats {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const n = USAGE_RANGE_DAYS[range];
  const today = new Date(now);
  const days = Array.from({ length: n }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (n - 1 - i));
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const busy = weekend ? rand() * 0.3 : 0.4 + rand();
    const sessions = Math.round(busy * 9);
    const input = Math.round(busy * 2_400_000);
    const output = Math.round(busy * 900_000);
    return {
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      tokens: { input, output, cacheRead: input * 28, cacheCreation: Math.round(input * 1.6) },
      sessions,
    };
  });
  const totals = days.reduce(
    (t, d) => ({ input: t.input + d.tokens.input, output: t.output + d.tokens.output, cacheRead: t.cacheRead + d.tokens.cacheRead, cacheCreation: t.cacheCreation + d.tokens.cacheCreation }),
    { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
  );
  const sum = totals.input + totals.output + totals.cacheRead + totals.cacheCreation;
  const sessions = days.reduce((x, d) => x + d.sessions, 0);
  const shares = [0.52, 0.31, 0.17];
  const hours = [0, 0, 0, 0, 0, 0, 0, 1, 4, 9, 12, 10, 5, 7, 11, 13, 9, 6, 3, 2, 3, 2, 1, 0].map((h) => Math.round((h * sessions) / 98));
  const weekdays = [0.21, 0.22, 0.2, 0.18, 0.14, 0.03, 0.02].map((w) => Math.round(w * sessions));
  return {
    range,
    days,
    totals,
    previousTotal: Math.round(sum * 0.83),
    sessions: {
      total: sessions,
      merged: Math.round(sessions * 0.55),
      discarded: Math.round(sessions * 0.12),
      completed: Math.round(sessions * 0.1),
      errored: Math.round(sessions * 0.04),
      inWorktree: Math.round(sessions * 0.9),
      parallel: Math.round(sessions * 0.15),
      subagents: Math.round(sessions * 2.3),
      medianMs: 38 * 60_000,
    },
    projects: projects.slice(0, 3).map((p, i) => ({ projectId: p.id, name: p.name, sessions: Math.round(sessions * shares[i]!), tokens: Math.round(sum * shares[i]!) })),
    models: [
      { model: 'claude-opus-5-5', tokens: Math.round(sum * 0.71) },
      { model: 'claude-sonnet-5-5', tokens: Math.round(sum * 0.24) },
      { model: 'claude-haiku-5-5', tokens: Math.round(sum * 0.05) },
    ],
    hours,
    weekdays,
    activeDays: days.filter((d) => d.sessions > 0).length,
    longestStreak: Math.min(n, 12),
    currentStreak: Math.min(n, 4),
    busiestDay: days.reduce((b, d) => {
      const t = d.tokens.input + d.tokens.output + d.tokens.cacheRead + d.tokens.cacheCreation;
      return t > b.tokens ? { date: d.date, tokens: t } : b;
    }, { date: days[0]!.date, tokens: 0 }),
    flow: mockFlow(days.map((d) => d.date), Math.round(sessions * 0.55), rand, oideVersion),
    conflictHotspots: [
      { path: 'docs/wiki/index.md', projectId: 'oide', project: 'oide', count: 9, keptBoth: 8, lastAt: Date.now() - 2 * 3_600_000 },
      { path: 'packages/protocol/src/telemetry.ts', projectId: 'oide', project: 'oide', count: 6, keptBoth: 5, lastAt: Date.now() - 26 * 3_600_000 },
      { path: 'CHANGELOG.md', projectId: 'oide', project: 'oide', count: 4, keptBoth: 4, lastAt: Date.now() - 50 * 3_600_000 },
      { path: 'apps/desktop/src/main/services/git.ts', projectId: 'oide', project: 'oide', count: 3, keptBoth: 0, lastAt: Date.now() - 80 * 3_600_000 },
    ],
  };
}

const H = 3_600_000;

/** Queue landings of the first project (it lands with "Merge into main"; the other one by hand). */
function mockLandings(n: number): NonNullable<UsageFlow['projects'][number]['landings']> {
  const min = (m: number) => Math.round(m * 60_000 * n);
  return {
    totalMs: { median: 18 * 60_000, p90: 52 * 60_000, n },
    ms: { waiting: min(4), holding: min(3), updating: min(0.2), checking: min(13), merging: min(0.1), pushing: min(0.7), out: min(2) },
    holds: { main_dirty: min(2), paused: min(1) },
    checkRuns: Math.round(n * 1.2),
  };
}

/** Flow numbers for the mock: weeks from the days (Monday first), plausible lead times and yield. */
function mockFlow(dates: string[], merged: number, rand: () => number, oideVersion?: string): UsageFlow {
  const weeks: UsageFlow['weeks'] = [];
  dates.forEach((date, i) => {
    const [y, m, d] = date.split('-').map(Number);
    if (i === 0 || new Date(y!, m! - 1, d!).getDay() === 1) {
      const gated = Math.round(3 + rand() * 6);
      weeks.push({ start: date, merged: Math.round(2 + rand() * 6), leadMs: Math.round((3 + rand() * 20) * H), gated, firstPass: Math.round(gated * (0.4 + rand() * 0.5)) });
    }
  });
  // Flaky checks per week (failed, then passed on the gate's rerun): a fixed pattern, so the random numbers above stay as they were.
  weeks.forEach((w, i) => {
    const n = [1, 0, 2, 1, 3][i % 5]!;
    if (n) w.flaky = n;
  });
  // Gate batches per week (ADR 0050): a fixed pattern too; one week in four failed one.
  weeks.forEach((w, i) => {
    const batches = [2, 1, 3, 2][i % 4]!;
    const failed = i % 4 === 2 ? 1 : 0;
    w.gateBatches = { batches, submissions: batches * 3, runs: batches + failed * 3, answered: batches, failed };
  });
  const sum = (k: 'batches' | 'submissions' | 'runs' | 'answered' | 'failed') => weeks.reduce((n, w) => n + (w.gateBatches?.[k] ?? 0), 0);
  const gateBatches = { batches: sum('batches'), submissions: sum('submissions'), runs: sum('runs'), answered: sum('answered'), failed: sum('failed') };
  const flaky = weeks.reduce((n, w) => n + (w.flaky ?? 0), 0);
  const gated = weeks.reduce((n, w) => n + w.gated, 0);
  const firstPass = weeks.reduce((n, w) => n + w.firstPass, 0);
  const rest = gated - firstPass;
  const numbers = {
    outcome: { merged, discarded: Math.round(merged * 0.2), closed: 2, open: 4 },
    shipped: merged,
    leadMs: { median: 5 * H, p90: 26 * H, n: merged, fromApproval: Math.round(merged * 0.6) },
    workingMs: { median: 1.4 * H, p90: 4 * H, n: merged },
    waitingMs: { median: 3.2 * H, p90: 19 * H, n: merged + 6 },
    gated,
    firstPass,
    rounds: [firstPass, Math.round(rest * 0.6), Math.round(rest * 0.3), rest - Math.round(rest * 0.6) - Math.round(rest * 0.3)],
    tokensPerMerge: { median: 1_850_000, n: merged },
    ...(flaky ? { flaky } : {}),
    checkedMs: { median: 14 * 60_000, p90: 41 * 60_000, n: gated },
    gateBatches,
  };
  // Gate ends by the oIDE version that ran them: the newer one took most of the range.
  const newer = Math.round(gated * 0.7);
  const versions = [
    { version: '0.42.1', gated: newer, firstPass: Math.round(firstPass * 0.8) },
    { version: '0.41.0', gated: gated - newer, firstPass: firstPass - Math.round(firstPass * 0.8) },
  ];
  const share = oideVersion ? (versions.find((v) => v.version === oideVersion)?.gated ?? 0) / Math.max(1, gated) : 1;
  const scaled = share === 1 ? numbers : { ...numbers, gated: Math.round(gated * share), firstPass: Math.round(firstPass * share), rounds: numbers.rounds.map((n) => Math.round(n * share)) };
  return {
    ...scaled,
    weeks,
    projects: projects.slice(0, 2).map((p, i) => {
      const shipped = Math.round(merged * (i ? 0.35 : 0.65));
      return { ...scaled, projectId: p.id, name: p.name, shipped, ...(i ? {} : { landings: mockLandings(Math.max(1, Math.round(merged * 0.5))) }), ...(shipped ? { stages: mockStages(shipped, !i) } : {}) };
    }),
    versions,
    checksLists: [
      { list: 'a1b2c3d4e5f6', gated: Math.round(scaled.gated * 0.75), firstPass: Math.round(scaled.firstPass * 0.8) },
      { list: '9f8e7d6c5b4a', gated: scaled.gated - Math.round(scaled.gated * 0.75), firstPass: scaled.firstPass - Math.round(scaled.firstPass * 0.8) },
    ],
    ...(oideVersion ? { oideVersion } : {}),
  };
}

/**
 * Plausible, deterministic `usage.subscriptions` for the browser mock: steady tokens per active hour, burn that runs
 * low until the plan window resets a third of the way from the end, then jumps (a new week of quota spent faster).
 * Every configured Claude account, then Codex and Antigravity (no windows: its CLI reports no plan usage).
 */
export function mockSubscriptionUsage(accounts: AccountsSettings, range: UsageRange, key?: string, window?: string, now = Date.now()): SubscriptionUsage {
  const subscriptions: SubscriptionUsage['subscriptions'] = [
    ...accountKeys(accounts).map((a) => ({ key: `claude:${a}`, label: accountLabel(accounts, a) ?? a, provider: 'claude' as const, windows: ['seven_day', 'five_hour'] })),
    { key: 'codex', label: 'Codex', provider: 'codex', windows: ['10080m', '300m'] },
    { key: 'antigravity', label: 'Antigravity', provider: 'antigravity', windows: [] },
  ];
  const k = key ?? 'claude:default';
  const sub = subscriptions.find((s) => s.key === k);
  const w = sub && window && sub.windows.includes(window) ? window : sub?.windows.includes('seven_day') ? 'seven_day' : sub?.windows[0];
  const head = { range, subscriptions, key: k, ...(w ? { window: w } : {}), ...(range === '1y' ? { historyFrom: 0 } : {}) };
  const today = new Date(now);
  const day = (n: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n).getTime();
  const days = range === '1y' ? 90 : USAGE_RANGE_DAYS[range];
  if (range === '1y') head.historyFrom = day(1 - days);
  if (!sub) return { ...head, buckets: [], averages: { tokensPerHour: 0, cacheReadPerHour: 0 }, resets: [] };

  let seed = 11 + k.length;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const resetIndex = Math.floor((days * 2) / 3);
  const buckets: SubscriptionUsage['buckets'] = [];
  for (let i = 0; i < days; ) {
    let n = 1;
    if (range === '1y') while (i + n < days && new Date(day(1 - days + i + n)).getDay() !== 1) n++;
    const start = day(1 - days + i);
    const d = new Date(start);
    const activeHours = Math.round(n * (2 + rand() * 6));
    const tokensPerHour = Math.round(1_400_000 * (0.85 + rand() * 0.3));
    const afterReset = i + n > resetIndex;
    const hasBurn = !!w && activeHours > 0;
    buckets.push({
      start,
      end: day(1 - days + i + n),
      label: range === '1y' ? `${d.getDate()} ${MO[d.getMonth()]}` : `${WD[d.getDay()]} ${d.getDate()}`,
      activeHours,
      tokensPerHour,
      cacheReadPerHour: Math.round(tokensPerHour * (0.82 + rand() * 0.08)),
      ...(hasBurn ? { burnPerHour: Math.round((afterReset ? 1.9 : 0.7) * (0.8 + rand() * 0.4) * 100) / 100 } : {}),
    });
    i += n;
  }
  const hours = buckets.reduce((n, b) => n + b.activeHours, 0);
  const avg = (f: (b: SubscriptionUsage['buckets'][number]) => number | undefined) => buckets.reduce((n, b) => n + (f(b) ?? 0) * b.activeHours, 0) / Math.max(1, hours);
  return {
    ...head,
    buckets,
    averages: { tokensPerHour: avg((b) => b.tokensPerHour), cacheReadPerHour: avg((b) => b.cacheReadPerHour), ...(w ? { burnPerHour: avg((b) => b.burnPerHour) } : {}) },
    resets: w ? [day(1 - days + resetIndex) + 9 * 3_600_000] : [],
  };
}
