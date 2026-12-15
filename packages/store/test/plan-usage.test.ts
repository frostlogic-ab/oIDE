import { describe, expect, it } from 'vitest';
import { openStore } from '../src/index.js';

const MIN = 60_000;

describe('PlanUsageRepo', () => {
  it('migration 17 creates plan_usage_samples with its index', () => {
    const s = openStore(':memory:');
    const cols = (s.database.db.prepare('PRAGMA table_info(plan_usage_samples)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(['ts', 'subscription', 'window', 'utilization', 'resets_at']);
    const idx = (s.database.db.prepare('PRAGMA index_list(plan_usage_samples)').all() as Array<{ name: string }>).map((i) => i.name);
    expect(idx).toContain('plan_usage_samples_key');
    const keyCols = (s.database.db.prepare('PRAGMA index_info(plan_usage_samples_key)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(keyCols).toEqual(['subscription', 'window', 'ts']);
  });

  it('adds readings and returns them oldest first, filtered by subscription and window', () => {
    const { planUsage: p } = openStore(':memory:');
    p.add({ ts: 3000, subscription: 'claude:default', window: 'seven_day', utilization: 0.3, resetsAt: 9_000_000 });
    p.add({ ts: 1000, subscription: 'claude:default', window: 'seven_day', utilization: 0.1, resetsAt: 9_000_000 });
    p.add({ ts: 2000, subscription: 'claude:acc-0123456789ab', window: 'five_hour', utilization: 0.2 });
    p.add({ ts: 2500, subscription: 'codex', window: '10080m', utilization: 0.05 });
    expect(p.since(0).map((r) => r.ts)).toEqual([1000, 2000, 2500, 3000]);
    expect(p.since(1500).map((r) => r.ts)).toEqual([2000, 2500, 3000]);
    expect(p.since(0, { subscription: 'claude:default' })).toEqual([
      { ts: 1000, subscription: 'claude:default', window: 'seven_day', utilization: 0.1, resetsAt: 9_000_000 },
      { ts: 3000, subscription: 'claude:default', window: 'seven_day', utilization: 0.3, resetsAt: 9_000_000 },
    ]);
    expect(p.since(0, { window: 'five_hour' })).toEqual([{ ts: 2000, subscription: 'claude:acc-0123456789ab', window: 'five_hour', utilization: 0.2 }]);
    expect(p.since(0, { subscription: 'codex', window: '10080m' }).map((r) => r.utilization)).toEqual([0.05]);
  });

  it('skips a reading equal to the last one of its subscription and window within 10 minutes', () => {
    const { planUsage: p } = openStore(':memory:');
    const r = { subscription: 'claude:default', window: 'five_hour', utilization: 0.4, resetsAt: 5_000_000 };
    expect(p.add({ ts: 0, ...r })).toBe(true);
    expect(p.add({ ts: 9 * MIN, ...r })).toBe(false);
    // Another window, another subscription, another value or another reset are new readings.
    expect(p.add({ ts: 9 * MIN, ...r, window: 'seven_day' })).toBe(true);
    expect(p.add({ ts: 9 * MIN, ...r, subscription: 'codex' })).toBe(true);
    expect(p.add({ ts: 9 * MIN, ...r, resetsAt: 6_000_000 })).toBe(true);
    expect(p.add({ ts: 10 * MIN, ...r, resetsAt: 6_000_000, utilization: 0.41 })).toBe(true);
    expect(p.add({ ts: 11 * MIN, ...r, resetsAt: 6_000_000, utilization: 0.41 })).toBe(false);
    // The same reading more than 10 minutes after the last stored one is written again.
    expect(p.add({ ts: 21 * MIN, ...r, resetsAt: 6_000_000, utilization: 0.41 })).toBe(true);
    // A reading without a reset is not the same as one with it.
    expect(p.add({ ts: 22 * MIN, subscription: 'codex', window: 'five_hour', utilization: 0.4 })).toBe(true);
    expect(p.add({ ts: 23 * MIN, subscription: 'codex', window: 'five_hour', utilization: 0.4 })).toBe(false);
    expect(p.since(0, { subscription: 'claude:default', window: 'five_hour' }).map((x) => x.ts)).toEqual([0, 9 * MIN, 10 * MIN, 21 * MIN]);
  });

  it('refuses keys that are not subscriptions and values out of range', () => {
    const { planUsage: p } = openStore(':memory:');
    expect(() => p.add({ ts: 1, subscription: 'antigravity', window: 'w', utilization: 0.1 })).toThrow();
    expect(() => p.add({ ts: 1, subscription: 'C:\\Users\\x', window: 'w', utilization: 0.1 })).toThrow();
    expect(() => p.add({ ts: 1, subscription: 'codex', window: '', utilization: 0.1 })).toThrow();
    expect(() => p.add({ ts: 1, subscription: 'codex', window: 'w', utilization: Number.NaN })).toThrow();
    expect(p.since(0)).toEqual([]);
  });

  it('deleteOlderThan removes old readings only', () => {
    const { planUsage: p } = openStore(':memory:');
    for (const ts of [100, 200, 300]) p.add({ ts, subscription: 'codex', window: '300m', utilization: ts / 1000 });
    expect(p.deleteOlderThan(250)).toBe(2);
    expect(p.since(0).map((r) => r.ts)).toEqual([300]);
  });
});
