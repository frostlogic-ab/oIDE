import { afterEach, describe, expect, it, vi } from 'vitest';
import { Commands } from '@oide/protocol';
import { agents } from './fixtures';
import { createMockBridge } from './mockBridge';
import { diffsByAgent, worktrees } from './scm';
import { mockSubscriptionUsage } from './usage';

/**
 * The Wall tile, Source control row and Ready to review read `AgentSummary.diff` / `WorktreeInfo.diff`;
 * Review sums the parsed patches. In the app both come from the same git diff, so the mock must
 * agree too, or the dev build shows two totals for one agent (design review R1).
 */
describe('mock diff totals', () => {
  it('a ready-for-review agent has the same totals everywhere', () => {
    for (const agent of agents.filter((a) => a.status === 'ready-for-review')) {
      const files = diffsByAgent[agent.id];
      expect(files, agent.id).toBeDefined();
      const sum = files!.reduce((t, f) => ({ files: t.files + 1, additions: t.additions + f.additions, deletions: t.deletions + f.deletions }), { files: 0, additions: 0, deletions: 0 });
      expect(agent.diff).toEqual(sum);
      const wt = Object.values(worktrees)
        .flat()
        .find((w) => w.agentId === agent.id);
      expect(wt?.diff).toEqual(sum);
    }
  });
});

describe('mock usage.subscriptions', () => {
  it('passes the IPC schema in every range, and jumps in burn after the reset', () => {
    const accounts = { defaultLabel: 'Default', list: [{ id: 'acc-work01', label: 'Work' }] };
    for (const range of ['7d', '30d', '1y'] as const) {
      const u = Commands['usage.subscriptions'].output.parse(mockSubscriptionUsage(accounts, range));
      expect(u.buckets.length).toBeGreaterThan(0);
      const burn = u.buckets.map((b) => b.burnPerHour ?? 0);
      expect(Math.max(...burn.slice(-2))).toBeGreaterThan(Math.max(...burn.slice(0, 2)));
    }
    const ag = mockSubscriptionUsage(accounts, '7d', 'antigravity');
    expect(ag.window).toBeUndefined();
    expect(ag.buckets.every((b) => b.burnPerHour === undefined)).toBe(true);
    expect(mockSubscriptionUsage(accounts, '7d', 'claude:acc-nobody1').buckets).toEqual([]);
  });
});

/** In the app the CLI's own sign-in is the default account's (main's `CliService` starts from it), so the mock has one value too. */
describe("mock Claude Code sign-in (`?clis=`)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const bridge = (clis: string) => {
    vi.stubGlobal('location', { search: `?setup=agents&clis=${clis}` });
    const b = createMockBridge({ live: false, latency: 0 });
    return { b, states: async () => ({ cli: (await b.invoke('cli.detect', undefined)).signedIn, account: (await b.invoke('accounts.usage', undefined))[0]?.signedIn }) };
  };

  it.each([
    ['unchecked', 'unknown'],
    ['signed-out', 'no'],
    ['all', 'yes'],
  ])('%s is the same for the CLI and the default account', async (clis, state) => {
    expect(await bridge(clis).states()).toEqual({ cli: state, account: state });
  });

  it('Check again clears a "signed out" of both', async () => {
    const { b, states } = bridge('signed-out');
    await b.invoke('providers.detect', { provider: 'claude', refresh: true });
    expect(await states()).toEqual({ cli: 'unknown', account: 'unknown' });
  });
});
