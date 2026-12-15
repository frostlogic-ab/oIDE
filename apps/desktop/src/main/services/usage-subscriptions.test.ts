import { describe, expect, it } from 'vitest';
import { Commands, type SubscriptionUsage } from '@oide/protocol';
import { openStore, type Store } from '@oide/store';
import { burnDeltas, buildSubscriptionUsage, defaultWindow, listSubscriptions, selectSubscription, subscriptionBuckets, usageSubscriptions } from './usage-subscriptions';

const HOUR = 3_600_000;
const now = new Date(2026, 11, 15, 15).getTime(); // Tue 15 Dec 2026, 3 PM local

/** Local `hour`:`min` on the day `daysAgo` days before today. */
const at = (daysAgo: number, hour: number, min = 0) => new Date(2026, 11, 15 - daysAgo, hour, min).getTime();
const midnight = (daysAgo: number) => at(daysAgo, 0);

const spec = (projectId: string, extra: Record<string, unknown> = {}) => ({ projectId, title: 'Fix it', goal: 'Make it green', strategy: { kind: 'single' as const, lead: { model: 'opus' } }, ...extra });

function setup(): { s: Store; projectId: string } {
  const s = openStore(':memory:');
  const p = s.projects.open('/code/a', { name: 'alpha' });
  s.agents.insert({ id: 'd', projectId: p.id, spec: spec(p.id), status: 'running' });
  s.agents.insert({ id: 'w', projectId: p.id, spec: spec(p.id, { accountId: 'acc-work01' }), status: 'running' });
  s.agents.insert({ id: 'g', projectId: p.id, spec: spec(p.id, { provider: 'antigravity' }), status: 'running' });
  return { s, projectId: p.id };
}

const valid = (u: SubscriptionUsage) => Commands['usage.subscriptions'].output.parse(u);

describe('usage.subscriptions buckets', () => {
  it('7 days: one bucket per local day, today last; active hours count hour slots with tokens', () => {
    const { s } = setup();
    s.usage.add({ agentId: 'd', ts: at(0, 9, 10), usage: { input: 100, cacheRead: 300 } });
    s.usage.add({ agentId: 'd', ts: at(0, 9, 40), usage: { output: 20 } }); // same slot
    s.usage.add({ agentId: 'd', ts: at(0, 11), usage: { input: 180 } });
    s.usage.add({ agentId: 'd', ts: at(6, 23, 30), usage: { input: 50 } }); // the range's first day
    s.usage.add({ agentId: 'd', ts: at(7, 12), usage: { input: 9999 } }); // before the range
    s.usage.add({ agentId: 'w', ts: at(0, 10), usage: { input: 7 } }); // another account

    const u = valid(usageSubscriptions(s, '7d', { key: 'claude:default' }, now));
    expect(u.buckets).toHaveLength(7);
    expect(u.buckets[0]).toMatchObject({ start: midnight(6), end: midnight(5), label: 'Wed 9', activeHours: 1, tokensPerHour: 50 });
    expect(u.buckets[6]).toMatchObject({ start: midnight(0), label: 'Tue 15', activeHours: 2, tokensPerHour: 300, cacheReadPerHour: 150 });
    expect(u.buckets.slice(1, 6).every((b) => b.activeHours === 0 && b.tokensPerHour === 0 && b.burnPerHour === undefined)).toBe(true);
    expect(u.historyFrom).toBeUndefined();
  });

  it('30 days: thirty local days', () => {
    const { s } = setup();
    s.usage.add({ agentId: 'd', ts: at(29, 8), usage: { input: 10 } });
    s.usage.add({ agentId: 'd', ts: at(29, 9), usage: { input: 30 } });
    const u = valid(usageSubscriptions(s, '30d', {}, now));
    expect(u.buckets).toHaveLength(30);
    expect(u.buckets[0]).toMatchObject({ start: midnight(29), label: 'Mon 16', activeHours: 2, tokensPerHour: 20 });
    expect(u.buckets[29]!.end).toBe(midnight(-1));
  });

  it('1 year: weeks from Monday over the last 90 days only, and says where they start', () => {
    const { s } = setup();
    s.usage.add({ agentId: 'd', ts: at(0, 9), usage: { input: 10 } }); // Tue: this week
    s.usage.add({ agentId: 'd', ts: at(1, 9), usage: { input: 30 } }); // Mon: this week
    s.usage.add({ agentId: 'd', ts: at(2, 9), usage: { input: 70 } }); // Sun: last week
    s.usage.add({ agentId: 'd', ts: at(89, 9), usage: { input: 5 } }); // the first day kept
    s.usage.add({ agentId: 'd', ts: at(120, 9), usage: { input: 9999 } }); // older than the history

    const u = valid(usageSubscriptions(s, '1y', {}, now));
    expect(u.historyFrom).toBe(midnight(89));
    expect(u.buckets[0]!.start).toBe(midnight(89));
    const last = u.buckets[u.buckets.length - 1]!;
    expect(last).toMatchObject({ start: midnight(1), end: midnight(-1), label: '14 Dec', activeHours: 2, tokensPerHour: 20 });
    expect(u.buckets[u.buckets.length - 2]).toMatchObject({ start: midnight(8), end: midnight(1), activeHours: 1, tokensPerHour: 70 });
    // Every bucket but the first starts on a Monday, and they tile the 90 days with no gap.
    for (const [i, b] of u.buckets.entries()) {
      if (i > 0) expect(new Date(b.start).getDay()).toBe(1);
      if (i > 0) expect(b.start).toBe(u.buckets[i - 1]!.end);
    }
    expect(u.buckets[0]!.activeHours).toBe(1);
    expect(u.buckets.reduce((n, b) => n + b.activeHours, 0)).toBe(4);
    expect(u.buckets.length).toBeGreaterThanOrEqual(13);
    expect(u.buckets.length).toBeLessThanOrEqual(14);
  });

  it('lays out buckets in local days for every range', () => {
    expect(subscriptionBuckets('7d', now).buckets.map((b) => b.label)).toEqual(['Wed 9', 'Thu 10', 'Fri 11', 'Sat 12', 'Sun 13', 'Mon 14', 'Tue 15']);
    expect(subscriptionBuckets('30d', now).buckets).toHaveLength(30);
    const y = subscriptionBuckets('1y', now);
    // 90 local days, across the October DST change: every edge a real local midnight.
    expect(y.historyFrom).toBe(midnight(89));
    expect(y.buckets[y.buckets.length - 1]!.end).toBe(midnight(-1));
    for (const b of y.buckets) expect(new Date(b.start).getHours()).toBe(0);
  });
});

describe('usage.subscriptions rates', () => {
  it('cache reads never exceed total tokens in any bucket', () => {
    const { s } = setup();
    for (let d = 0; d < 30; d++) {
      s.usage.add({ agentId: 'd', ts: at(d, 9 + (d % 5)), usage: { input: 10 * d, output: d, cacheRead: 1000 * d, cacheCreation: 5 } });
      if (d % 3 === 0) s.usage.add({ agentId: 'd', ts: at(d, 20), usage: { cacheRead: 400 } });
    }
    for (const range of ['7d', '30d', '1y'] as const) {
      const u = valid(usageSubscriptions(s, range, {}, now));
      for (const b of u.buckets) expect(b.cacheReadPerHour).toBeLessThanOrEqual(b.tokensPerHour);
      expect(u.averages.cacheReadPerHour).toBeLessThanOrEqual(u.averages.tokensPerHour);
    }
  });

  it('sums burn across readings with a reset in the middle, per active hour of the later reading', () => {
    const { s } = setup();
    const R1 = at(-1, 6);
    const R2 = at(-8, 6);
    for (const h of [9, 10, 14]) s.usage.add({ agentId: 'd', ts: at(2, h), usage: { input: 100 } });
    s.usage.add({ agentId: 'd', ts: at(3, 10), usage: { input: 100 } });
    s.usage.add({ agentId: 'd', ts: at(1, 10), usage: { input: 100 } });
    const add = (ts: number, utilization: number, resetsAt: number) => s.planUsage.add({ ts, subscription: 'claude:default', window: 'seven_day', utilization, resetsAt });
    add(at(7, 12), 0.05, at(4, 0)); // the day before the range: the base of the first reading in it
    add(at(3, 10), 0.1, R1); // reset time moved: a reset, counts 10 from 0
    add(at(3, 11), 0.14, R1); // +4
    add(at(2, 9), 0.2, R1); // +6
    add(at(2, 14), 0.03, R2); // reset: +3 from 0
    add(at(1, 10), 0.05, R2); // +2
    add(at(1, 11), 0.01, R2); // dropped with the same reset time: a reset all the same, +1
    s.planUsage.add({ ts: at(1, 12), subscription: 'claude:default', window: 'five_hour', utilization: 0.9, resetsAt: at(1, 15) });

    const u = valid(usageSubscriptions(s, '7d', {}, now));
    expect(u.window).toBe('seven_day');
    const day = (daysAgo: number) => u.buckets[6 - daysAgo]!;
    expect(day(3).burnPerHour).toBeCloseTo(14, 6); // 10 + 4 over 1 active hour
    expect(day(2).burnPerHour).toBeCloseTo(3, 6); // 6 + 3 over 3 active hours
    expect(day(1).burnPerHour).toBeCloseTo(3, 6); // 2 + 1 over 1 active hour
    expect(u.resets).toEqual([at(4, 0)]); // R1 and R2 fall after the range ends
    expect(u.subscriptions[0]).toMatchObject({ key: 'claude:default', provider: 'claude', windows: ['seven_day', 'five_hour'] });
    // The five-hour window has its own burn.
    const five = valid(usageSubscriptions(s, '7d', { window: 'five_hour' }, now));
    expect(five.window).toBe('five_hour');
    expect(five.buckets.filter((b) => b.burnPerHour !== undefined).map((b) => b.burnPerHour)).toEqual([0]);
    expect(five.resets).toEqual([at(1, 15)]);
  });

  it('leaves burn out (never 0) for a bucket with tokens and no reading, or a reading and no tokens', () => {
    const { s } = setup();
    s.usage.add({ agentId: 'd', ts: at(4, 10), usage: { input: 100 } });
    s.usage.add({ agentId: 'd', ts: at(0, 10), usage: { input: 100 } });
    s.planUsage.add({ ts: at(0, 9), subscription: 'claude:default', window: 'seven_day', utilization: 0.1, resetsAt: at(-3, 0) });
    s.planUsage.add({ ts: at(0, 10), subscription: 'claude:default', window: 'seven_day', utilization: 0.12, resetsAt: at(-3, 0) });
    s.planUsage.add({ ts: at(2, 10), subscription: 'claude:default', window: 'seven_day', utilization: 0.05, resetsAt: at(-3, 0) });
    const u = valid(usageSubscriptions(s, '7d', {}, now));
    expect(u.buckets[2]).toMatchObject({ activeHours: 1, tokensPerHour: 100 });
    expect(u.buckets[2]).not.toHaveProperty('burnPerHour');
    expect(u.buckets[4]).toMatchObject({ activeHours: 0 }); // a reading, no tokens
    expect(u.buckets[4]).not.toHaveProperty('burnPerHour');
    expect(u.buckets[6]!.burnPerHour).toBeCloseTo(7, 6); // 0.05 → 0.10 → 0.12
  });

  it('an Antigravity subscription has tokens and no windows', () => {
    const { s } = setup();
    s.usage.add({ agentId: 'g', ts: at(1, 9), usage: { input: 400, cacheRead: 100 } });
    s.usage.add({ agentId: 'd', ts: at(1, 9), usage: { input: 10 } });
    const u = valid(usageSubscriptions(s, '7d', {}, now));
    expect(u.key).toBe('antigravity'); // most tokens in the range
    expect(u.window).toBeUndefined();
    expect(u.subscriptions.find((x) => x.key === 'antigravity')).toEqual({ key: 'antigravity', label: 'Antigravity', provider: 'antigravity', windows: [] });
    expect(u.buckets[5]).toMatchObject({ activeHours: 1, tokensPerHour: 500, cacheReadPerHour: 100 });
    expect(u.buckets.every((b) => b.burnPerHour === undefined)).toBe(true);
    expect(u.averages).toEqual({ tokensPerHour: 500, cacheReadPerHour: 100 });
  });

  it('averages over the range are summed tokens and burn over summed active hours', () => {
    const { s } = setup();
    s.usage.add({ agentId: 'd', ts: at(3, 9), usage: { input: 100, cacheRead: 50 } });
    s.usage.add({ agentId: 'd', ts: at(3, 10), usage: { input: 100, cacheRead: 50 } });
    s.usage.add({ agentId: 'd', ts: at(0, 9), usage: { input: 400, cacheRead: 200 } });
    s.planUsage.add({ ts: at(3, 8), subscription: 'claude:default', window: 'seven_day', utilization: 0.1, resetsAt: at(-3, 0) });
    s.planUsage.add({ ts: at(3, 10), subscription: 'claude:default', window: 'seven_day', utilization: 0.16, resetsAt: at(-3, 0) });
    const u = valid(usageSubscriptions(s, '7d', {}, now));
    // Tokens: 900 over 3 active hours; burn: 6 points over the 2 active hours of the one day with readings.
    expect(u.averages.tokensPerHour).toBe(300);
    expect(u.averages.cacheReadPerHour).toBe(100);
    expect(u.averages.burnPerHour).toBeCloseTo(3, 6);
    expect(u.buckets[3]!.burnPerHour).toBeCloseTo(3, 6);
  });
});

describe('usage.subscriptions subscriptions', () => {
  it('lists every configured Claude account (labels from Settings), then others with tokens or readings', () => {
    const { s } = setup();
    s.settings.update({ accounts: { defaultLabel: 'Personal', list: [{ id: 'acc-work01', label: 'Work' }, { id: 'acc-spare01', label: 'Spare' }] } });
    s.agents.insert({ id: 'gone', projectId: s.projects.list()[0]!.id, spec: spec(s.projects.list()[0]!.id, { accountId: 'acc-removed1' }), status: 'done' });
    s.usage.add({ agentId: 'gone', ts: at(1, 9), usage: { input: 5 } });
    s.usage.add({ agentId: 'w', ts: at(1, 9), usage: { input: 50 } });
    s.planUsage.add({ ts: at(1, 9), subscription: 'codex', window: '10080m', utilization: 0.2 });
    s.planUsage.add({ ts: at(1, 9), subscription: 'codex', window: '300m', utilization: 0.2 });
    const u = valid(usageSubscriptions(s, '7d', {}, now));
    expect(u.subscriptions.map((x) => [x.key, x.label])).toEqual([
      ['claude:default', 'Personal'],
      ['claude:acc-work01', 'Work'],
      ['claude:acc-spare01', 'Spare'],
      ['claude:acc-removed1', 'acc-removed1'],
      ['codex', 'Codex'],
    ]);
    expect(u.key).toBe('claude:acc-work01');
    expect(selectSubscription(u.subscriptions, new Map(), 'codex')).toEqual({ key: 'codex', window: '10080m' }); // its longest
  });

  it('an unknown key gets empty buckets, not an error', () => {
    const { s } = setup();
    s.usage.add({ agentId: 'd', ts: at(1, 9), usage: { input: 5 } });
    const u = valid(usageSubscriptions(s, '30d', { key: 'claude:acc-nobody1', window: 'seven_day' }, now));
    expect(u).toMatchObject({ key: 'claude:acc-nobody1', buckets: [], resets: [], averages: { tokensPerHour: 0, cacheReadPerHour: 0 } });
    expect(u.window).toBeUndefined();
    expect(u.subscriptions.map((x) => x.key)).toEqual(['claude:default']);
  });

  it('picks seven_day, else the longest window', () => {
    expect(defaultWindow(['five_hour', 'seven_day_opus', 'seven_day'])).toBe('seven_day');
    expect(defaultWindow(['five_hour', 'seven_day_opus'])).toBe('seven_day_opus');
    expect(defaultWindow(['300m', '10080m'])).toBe('10080m');
    expect(defaultWindow([])).toBeUndefined();
    expect(listSubscriptions({ defaultLabel: 'Default', list: [] }, new Map([['antigravity', 3]]), new Map())).toEqual([
      { key: 'claude:default', label: 'Default', provider: 'claude', windows: [] },
      { key: 'antigravity', label: 'Antigravity', provider: 'antigravity', windows: [] },
    ]);
  });

  it('burn deltas count a reset from 0 and never go below 0', () => {
    const r = (ts: number, utilization: number, resetsAt?: number) => ({ ts, subscription: 'codex', window: '300m', utilization, ...(resetsAt !== undefined ? { resetsAt } : {}) });
    expect(burnDeltas([r(1, 0.2, 100 * HOUR), r(2, 0.25, 100 * HOUR + 30_000), r(3, 0.05, 105 * HOUR), r(4, 0.1)]).map((d) => Math.round(d.points))).toEqual([0, 5, 5, 5]);
    // A pure build with no selection is empty, and still valid.
    expect(valid(buildSubscriptionUsage({ range: '7d', now, subscriptions: [], hourly: [], readings: [] })).buckets).toEqual([]);
  });
});
