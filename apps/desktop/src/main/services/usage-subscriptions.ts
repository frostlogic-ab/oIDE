import {
  AGENT_PROVIDER_LABELS,
  accountKeys,
  accountLabel,
  SubscriptionKey,
  tokenSum,
  type AccountsSettings,
  type AgentProvider,
  type SubscriptionBucket,
  type SubscriptionUsage,
  type TokenUsage,
  type UsageRange,
  USAGE_RANGE_DAYS,
} from '@oide/protocol';
import { localOffsetMs, type PlanUsageSample, type Store } from '@oide/store';
import { HISTORY_DAYS } from './store-compaction.js';

/**
 * Usage › Per subscription (`usage.subscriptions`): for one subscription (a Claude Code account, Codex or Antigravity)
 * and one plan window, per local day (per week in the year view) its tokens and cache reads per active hour, and how
 * many percentage points of the window it burned per active hour. Built from oIDE's own store: token samples
 * (`UsageRepo.hourlyBySubscription`) and plan-usage readings (`PlanUsageRepo`). Nothing is asked of any vendor.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Two reset times closer than this are the same reset (a CLI may round its reset time differently between events). */
const SAME_RESET_MS = 60_000;

export type SubscriptionInfo = SubscriptionUsage['subscriptions'][number];
export interface HourlyTokens {
  /** Start of a local hour slot, epoch ms. */
  ts: number;
  usage: TokenUsage;
}

/** The subscription key of a `UsageRepo.totalsByAccount` key: `default` / `acc-…` → `claude:…`; `codex`, `antigravity` as they are. */
export function subscriptionKeyOf(account: string): string {
  return account === 'codex' || account === 'antigravity' ? account : `claude:${account}`;
}

export function providerOfKey(key: string): AgentProvider {
  return key === 'codex' || key === 'antigravity' ? key : 'claude';
}

/** How long a plan window is, from its name (`five_hour`, `seven_day…`, Codex's `300m`); 0 when the name says nothing. */
export function windowLengthMs(window: string): number {
  if (window.startsWith('five_hour')) return 5 * HOUR_MS;
  if (window.startsWith('seven_day')) return 7 * DAY_MS;
  const m = /^(\d{1,7})m$/.exec(window);
  return m ? Number(m[1]) * 60_000 : 0;
}

/** Longest first, then by name. */
function sortWindows(windows: Iterable<string>): string[] {
  return [...new Set(windows)].sort((a, b) => windowLengthMs(b) - windowLengthMs(a) || a.localeCompare(b));
}

/** `seven_day` when the subscription has it, else its longest window. */
export function defaultWindow(windows: readonly string[]): string | undefined {
  return windows.includes('seven_day') ? 'seven_day' : sortWindows(windows)[0];
}

/**
 * The subscriptions a person can pick: every configured Claude Code account (default first, Settings order), then any
 * other subscription with tokens or readings in the range (removed Claude accounts, Codex, Antigravity).
 */
export function listSubscriptions(accounts: AccountsSettings, tokens: ReadonlyMap<string, number>, windows: ReadonlyMap<string, Iterable<string>>): SubscriptionInfo[] {
  const configured = accountKeys(accounts).map((a) => `claude:${a}`);
  const seen = new Set<string>([...[...tokens].filter(([, t]) => t > 0).map(([k]) => k), ...windows.keys()]);
  const rank = (k: string) => (k === 'codex' ? 1 : k === 'antigravity' ? 2 : 0);
  const others = [...seen].filter((k) => !configured.includes(k) && SubscriptionKey.safeParse(k).success).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return [...configured, ...others].map((key) => {
    const provider = providerOfKey(key);
    const label = provider === 'claude' ? (accountLabel(accounts, key.slice('claude:'.length)) ?? key.slice('claude:'.length)) : AGENT_PROVIDER_LABELS[provider];
    return { key, label, provider, windows: provider === 'antigravity' ? [] : sortWindows(windows.get(key) ?? []) };
  });
}

/**
 * The subscription and window the series are for. `key` when asked for (known or not: an unknown one gets empty
 * buckets), else the subscription with the most tokens in the range (the first one when none has any). `window`
 * when the subscription has it, else its default.
 */
export function selectSubscription(subscriptions: readonly SubscriptionInfo[], tokens: ReadonlyMap<string, number>, key?: string, window?: string): { key?: string; window?: string } {
  let k = key;
  if (k === undefined) {
    let best = -1;
    for (const s of subscriptions) {
      const t = tokens.get(s.key) ?? 0;
      if (t > best) [best, k] = [t, s.key];
    }
  }
  const windows = subscriptions.find((s) => s.key === k)?.windows ?? [];
  const w = window !== undefined && windows.includes(window) ? window : defaultWindow(windows);
  return { ...(k !== undefined ? { key: k } : {}), ...(w !== undefined ? { window: w } : {}) };
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Local midnight `days` days after the local day of `ts` (real local midnights, so a DST change moves no bucket edge). */
function localDay(ts: number, days = 0): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

/**
 * The buckets of a range: local days for 7 and 30 days (today last); for the year, weeks starting Monday over the
 * last `HISTORY_DAYS` days only (the first one from that day, the last one ending tonight), with `historyFrom`.
 */
export function subscriptionBuckets(range: UsageRange, now: number): { buckets: Array<Pick<SubscriptionBucket, 'start' | 'end' | 'label'>>; historyFrom?: number } {
  const days = range === '1y' ? HISTORY_DAYS : USAGE_RANGE_DAYS[range];
  const first = localDay(now, 1 - days);
  const buckets: Array<Pick<SubscriptionBucket, 'start' | 'end' | 'label'>> = [];
  for (let i = 0; i < days; ) {
    const start = localDay(first, i);
    const d = new Date(start);
    let n = 1;
    if (range === '1y') while (i + n < days && new Date(localDay(first, i + n)).getDay() !== 1) n++;
    buckets.push({
      start,
      end: localDay(first, i + n),
      label: range === '1y' ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : `${WEEKDAYS[d.getDay()]} ${d.getDate()}`,
    });
    i += n;
  }
  return { buckets, ...(range === '1y' ? { historyFrom: first } : {}) };
}

/**
 * Burn of a plan window, in percentage points, attributed to the reading that showed it. Readings oldest first: each
 * adds `max(0, uᵢ − uᵢ₋₁)`; when its reset time moved or its utilization dropped, the window was reset and it adds its
 * whole `uᵢ` (counted from 0). The first reading has nothing to compare with and adds 0.
 */
export function burnDeltas(readings: readonly PlanUsageSample[]): Array<{ ts: number; points: number }> {
  const out: Array<{ ts: number; points: number }> = [];
  let prev: PlanUsageSample | undefined;
  for (const r of [...readings].sort((a, b) => a.ts - b.ts)) {
    let delta = 0;
    if (prev) {
      const moved = prev.resetsAt !== undefined && r.resetsAt !== undefined && Math.abs(r.resetsAt - prev.resetsAt) > SAME_RESET_MS;
      delta = moved || r.utilization < prev.utilization ? r.utilization : r.utilization - prev.utilization;
    }
    out.push({ ts: r.ts, points: Math.max(0, delta) * 100 });
    prev = r;
  }
  return out;
}

export interface SubscriptionUsageInput {
  range: UsageRange;
  now: number;
  subscriptions: SubscriptionInfo[];
  /** The selected subscription and window (`selectSubscription`). */
  key?: string;
  window?: string;
  /** Token sums per hour slot of the selected subscription (`UsageRepo.hourlyBySubscription`). */
  hourly: readonly HourlyTokens[];
  /** Readings of the selected window, oldest first; one from before the range gives the first delta its base. */
  readings: readonly PlanUsageSample[];
}

const rate = (sum: number, hours: number) => (hours > 0 ? sum / hours : 0);

export function buildSubscriptionUsage(input: SubscriptionUsageInput): SubscriptionUsage {
  const { range, subscriptions, key, window } = input;
  const known = key !== undefined && subscriptions.some((s) => s.key === key);
  const layout = subscriptionBuckets(range, input.now);
  const head = {
    range,
    subscriptions,
    ...(key !== undefined ? { key } : {}),
    ...(known && window !== undefined ? { window } : {}),
    ...(layout.historyFrom !== undefined ? { historyFrom: layout.historyFrom } : {}),
  };
  if (!known || !layout.buckets.length) return { ...head, buckets: [], averages: { tokensPerHour: 0, cacheReadPerHour: 0 }, resets: [] };

  const from = layout.buckets[0]!.start;
  const to = layout.buckets[layout.buckets.length - 1]!.end;
  const indexOf = (ts: number) => (ts < from || ts >= to ? -1 : layout.buckets.findIndex((b) => ts >= b.start && ts < b.end));
  const sums = layout.buckets.map(() => ({ tokens: 0, cacheRead: 0, hours: 0, burn: undefined as number | undefined }));
  for (const h of input.hourly) {
    const i = indexOf(h.ts);
    const t = tokenSum(h.usage);
    if (i < 0 || t <= 0) continue;
    sums[i]!.tokens += t;
    sums[i]!.cacheRead += h.usage.cacheRead;
    sums[i]!.hours++;
  }
  const readings = window !== undefined ? input.readings.filter((r) => r.window === window) : [];
  for (const d of burnDeltas(readings)) {
    const i = indexOf(d.ts);
    if (i >= 0) sums[i]!.burn = (sums[i]!.burn ?? 0) + d.points;
  }

  const total = { tokens: 0, cacheRead: 0, hours: 0, burn: 0, burnHours: 0 };
  const buckets: SubscriptionBucket[] = layout.buckets.map((b, i) => {
    const s = sums[i]!;
    total.tokens += s.tokens;
    total.cacheRead += s.cacheRead;
    total.hours += s.hours;
    // Burn per hour needs both a reading and an hour oIDE used the subscription in; else it is left out, never 0.
    const hasBurn = s.burn !== undefined && s.hours > 0;
    if (hasBurn) {
      total.burn += s.burn!;
      total.burnHours += s.hours;
    }
    return {
      ...b,
      activeHours: s.hours,
      tokensPerHour: rate(s.tokens, s.hours),
      cacheReadPerHour: rate(s.cacheRead, s.hours),
      ...(hasBurn ? { burnPerHour: rate(s.burn!, s.hours) } : {}),
    };
  });

  const resets: number[] = [];
  for (const r of readings) {
    const at = r.resetsAt;
    if (at === undefined || at < from || at >= to || resets.some((x) => Math.abs(x - at) <= SAME_RESET_MS)) continue;
    resets.push(at);
  }
  resets.sort((a, b) => a - b);

  return {
    ...head,
    buckets,
    averages: {
      tokensPerHour: rate(total.tokens, total.hours),
      cacheReadPerHour: rate(total.cacheRead, total.hours),
      ...(total.burnHours > 0 ? { burnPerHour: rate(total.burn, total.burnHours) } : {}),
    },
    resets,
  };
}

/** `usage.subscriptions`: read the store and build one subscription's series for `range`. */
export function usageSubscriptions(store: Store, range: UsageRange, opts: { key?: string; window?: string } = {}, now = Date.now()): SubscriptionUsage {
  const offsetMs = localOffsetMs(now);
  const layout = subscriptionBuckets(range, now);
  const sinceTs = layout.buckets[0]?.start ?? now;
  const tokens = new Map([...store.usage.totalsByAccount(sinceTs)].map(([acc, t]) => [subscriptionKeyOf(acc), t]));
  const windows = new Map<string, Set<string>>();
  for (const r of store.planUsage.since(sinceTs)) {
    let set = windows.get(r.subscription);
    if (!set) windows.set(r.subscription, (set = new Set()));
    set.add(r.window);
  }
  const subscriptions = listSubscriptions(store.settings.get().accounts, tokens, windows);
  const { key, window } = selectSubscription(subscriptions, tokens, opts.key, opts.window);
  const known = key !== undefined && subscriptions.some((s) => s.key === key);
  return buildSubscriptionUsage({
    range,
    now,
    subscriptions,
    ...(key !== undefined ? { key } : {}),
    ...(window !== undefined ? { window } : {}),
    hourly: known ? store.usage.hourlyBySubscription(sinceTs, key, offsetMs) : [],
    // A day before the range, so its first reading has a base to burn from.
    readings: known && window !== undefined ? store.planUsage.since(sinceTs - DAY_MS, { subscription: key, window }) : [],
  });
}
