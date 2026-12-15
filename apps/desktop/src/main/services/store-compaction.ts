import type { Store } from '@oide/store';

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long token samples stay itemised and plan-usage readings are kept. */
export const HISTORY_DAYS = 90;

/**
 * Start-up housekeeping of the store (core.ts): agent events older than 30 days are compacted, token samples older
 * than 90 days are summed per day into usage_daily (the Usage screen's year view), and plan-usage readings older than
 * 90 days are deleted.
 */
export function compactStoreHistory(store: Pick<Store, 'events' | 'usage' | 'planUsage'>, now = Date.now()): void {
  store.events.compactOlderThan(30);
  const cutoff = now - HISTORY_DAYS * DAY_MS;
  store.usage.compactOlderThan(cutoff);
  store.planUsage.deleteOlderThan(cutoff);
}
