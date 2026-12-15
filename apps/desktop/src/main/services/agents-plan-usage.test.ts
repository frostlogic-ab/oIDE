import { describe, expect, it } from 'vitest';
import { openStore } from '@oide/store';
import type { AgentEvent } from '@oide/protocol';
import { recordProviderPlanUsage } from './agents.js';

type PlanUsage = Extract<AgentEvent, { type: 'plan-usage' }>;
/** The plan-usage event `codexPlanUsage` makes of the recorded `account/rateLimits/updated` (tools/codex-fixtures, translate.test.ts). */
const recorded: PlanUsage = { agentId: 'a1', seq: 3, ts: 1_765_000_000_000, type: 'plan-usage', status: 'allowed', window: '43200m', utilization: 0, resetsAt: 1798749469000 };

describe('recordProviderPlanUsage (AgentsService onEvent, plan-usage of a Codex or Antigravity agent)', () => {
  it('a Codex reading is kept as a codex row, window as the event names it, and nothing else', () => {
    const { planUsage } = openStore(':memory:');
    recordProviderPlanUsage(planUsage, 'codex', recorded);
    recordProviderPlanUsage(planUsage, 'codex', { ...recorded, ts: recorded.ts + 1000, window: '300m', utilization: 0.06, resetsAt: 1798700000000 });
    expect(planUsage.since(0)).toEqual([
      { ts: recorded.ts, subscription: 'codex', window: '43200m', utilization: 0, resetsAt: 1798749469000 },
      { ts: recorded.ts + 1000, subscription: 'codex', window: '300m', utilization: 0.06, resetsAt: 1798700000000 },
    ]);
  });

  it('an Antigravity agent, a Claude Code agent (AccountsService records those) or a reading without utilization writes none', () => {
    const { planUsage } = openStore(':memory:');
    recordProviderPlanUsage(planUsage, 'antigravity', recorded);
    recordProviderPlanUsage(planUsage, 'claude', recorded);
    const { utilization: _u, ...noUtilization } = recorded;
    recordProviderPlanUsage(planUsage, 'codex', noUtilization);
    expect(planUsage.since(0)).toEqual([]);
  });
});
