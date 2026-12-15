import { describe, expect, it } from 'vitest';
import { openStore } from '@oide/store';
import { compactStoreHistory } from './store-compaction.js';

const DAY = 86_400_000;

describe('compactStoreHistory (start-up housekeeping)', () => {
  it('deletes plan-usage readings older than 90 days and keeps the rest', () => {
    const s = openStore(':memory:');
    const now = 400 * DAY;
    for (const age of [200, 91, 89, 1]) s.planUsage.add({ ts: now - age * DAY, subscription: 'claude:default', window: 'seven_day', utilization: age / 1000 });
    s.planUsage.add({ ts: now - 120 * DAY, subscription: 'codex', window: '10080m', utilization: 0.5 });
    compactStoreHistory(s, now);
    expect(s.planUsage.since(0).map((r) => (now - r.ts) / DAY)).toEqual([89, 1]);
  });

  it('still sums token samples older than 90 days into the daily rollup', () => {
    const s = openStore(':memory:');
    const now = 400 * DAY;
    s.usage.add({ ts: now - 100 * DAY, usage: { input: 5, output: 1, cacheRead: 0, cacheCreation: 0 } });
    s.usage.add({ ts: now - DAY, usage: { input: 2, output: 0, cacheRead: 0, cacheCreation: 0 } });
    compactStoreHistory(s, now);
    expect(s.usage.totals({ since: 0 }).total).toBe(2);
    expect(s.usage.daily({ sinceDay: 0, offsetMs: 0 }).reduce((n, d) => n + d.usage.input, 0)).toBe(7);
  });
});
