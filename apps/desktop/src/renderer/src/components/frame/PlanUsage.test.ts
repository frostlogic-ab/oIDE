import { describe, expect, it } from 'vitest';
import { AgentSummary } from '@oide/protocol';
import { latestPlanUsage } from './PlanUsage';

const agent = (id: string, updatedAt: number, over: Record<string, unknown>) =>
  AgentSummary.parse({ id, projectId: 'p', title: id, status: 'running', mode: 'auto', model: 'opus', createdAt: 1, updatedAt, ...over });

describe('latestPlanUsage', () => {
  it('shows Claude Code’s plan only: a Codex agent’s usage windows are its own plan’s (ADR 0040)', () => {
    const claude = agent('a', 1, { planUsage: { status: 'allowed', window: 'five_hour', utilization: 0.4 } });
    const codex = agent('b', 2, { provider: 'codex', model: 'gpt-6-luna', planUsage: { status: 'allowed', window: '43200m', utilization: 0 } });
    expect(latestPlanUsage([claude, codex])).toEqual({ status: 'allowed', window: 'five_hour', utilization: 0.4 });
    expect(latestPlanUsage([codex])).toBeUndefined();
  });
});
