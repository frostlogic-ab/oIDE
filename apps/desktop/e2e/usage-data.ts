import type { Page } from '@playwright/test';
import type { AccountsSettings, SubscriptionUsage, UsageRange, UsageStats } from '@oide/protocol';
import { mockSubscriptionUsage, mockUsageStats } from '../src/renderer/src/lib/mock/usage';

/**
 * Usage numbers for the Usage specs: a fresh profile has none. The browser mock's, always from the same moment, with
 * what makes the screen hardest to fit: long names, and every optional column of Flow's By project.
 */

const NOW = new Date(2026, 11, 20, 12).getTime();
const ACCOUNTS = { defaultLabel: 'Personal', list: [{ id: 'acc-work01', label: 'Work, the team subscription of the storefront group' }] } as AccountsSettings;
export const LONG_PROJECT = 'storefront-checkout-and-payments-service-for-every-region';
export const LONG_FILE = 'apps/desktop/src/renderer/src/screens/Artifacts/Board/a-file-everyone-appends-to.ts';

export function usageStats(range: UsageRange, oideVersion?: string): UsageStats {
  const s = mockUsageStats(range, NOW, oideVersion);
  const named = <T extends { name: string }>(list: T[]): T[] => list.map((p, i) => (i === 0 ? { ...p, name: LONG_PROJECT } : p));
  const flow = s.flow!;
  return {
    ...s,
    projects: named(s.projects),
    flow: { ...flow, notBranch: 3, projects: named(flow.projects).map((p, i) => (i === 0 ? { ...p, notBranch: 3 } : p)) },
    conflictHotspots: s.conflictHotspots?.map((h, i) => (i === 0 ? { ...h, path: LONG_FILE } : h)),
  };
}

/** The 5-hour window resets twice a day here, as for somebody who works all day: more resets than their names have room for. */
export function subscriptionUsage(range: UsageRange, key?: string, window?: string): SubscriptionUsage {
  const u = mockSubscriptionUsage(ACCOUNTS, range, key, window, NOW);
  return window === 'five_hour' ? { ...u, resets: u.buckets.flatMap((b) => [b.start + 11 * 3_600_000, b.start + 16 * 3_600_000]) } : u;
}

/** Answers the Usage screen's two questions with these numbers. */
export async function answerUsage(page: Page): Promise<void> {
  await page.route('**/_oide/invoke', async (route) => {
    const { command, input } = route.request().postDataJSON() as { command: string; input: { range: UsageRange; key?: string; window?: string; oideVersion?: string } };
    if (command === 'usage.stats') return route.fulfill({ json: { ok: true, value: usageStats(input.range, input.oideVersion) } });
    if (command === 'usage.subscriptions') return route.fulfill({ json: { ok: true, value: subscriptionUsage(input.range, input.key, input.window) } });
    return route.fallback();
  });
}
