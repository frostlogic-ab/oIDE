import { describe, expect, it } from 'vitest';
import { CliInfo, Settings, takesRunningSlot, type AccountUsage, type AgentSummary } from '@oide/protocol';
import { AccountGovernor, codexUtilization, type GovernorDeps } from './governor.js';

const NOW = 1_000_000;
const settings = Settings.parse({ claude: {}, models: {}, agents: { notifications: {}, autopilot: { usageCeiling: 0.8 } }, permissions: {}, ui: {} });

function governor(over: Partial<GovernorDeps> = {}): AccountGovernor {
  return new AccountGovernor({
    settings: () => settings,
    agents: () => [],
    spec: () => undefined,
    runningCount: () => 0,
    accounts: () => [] as AccountUsage[],
    rateLimitedUntil: () => undefined,
    ...over,
  });
}

const codex = (p: Partial<CliInfo>) => CliInfo.parse({ provider: 'codex', found: true, signedIn: 'yes', ...p });

describe('AccountGovernor: Codex lines (ADR 0039, ADR 0040)', () => {
  it('holds Codex starts at the usage ceiling, from the tightest window Codex reported that has not reset', () => {
    const g = governor({ providerCli: () => codex({ usage: [{ usedPercent: 40, windowMinutes: 300, resetsAt: NOW + 1 }, { usedPercent: 85, windowMinutes: 10_080, resetsAt: NOW + 1 }] }) });
    expect(g.check('codex', 'codex', NOW)).toEqual({ hold: 'usage_ceiling', usage: 0.85 });
  });

  it('a window that has reset, or usage under the ceiling, does not hold', () => {
    expect(governor({ providerCli: () => codex({ usage: [{ usedPercent: 95, windowMinutes: 300, resetsAt: NOW - 1 }] }) }).check('codex', 'codex', NOW)).toEqual({});
    expect(governor({ providerCli: () => codex({ usage: [{ usedPercent: 79, windowMinutes: 300 }] }) }).check('codex', 'codex', NOW)).toEqual({});
  });

  it('without usage from Codex only the other lines apply, as for Antigravity', () => {
    expect(governor({ providerCli: () => codex({}) }).check('codex', 'codex', NOW)).toEqual({});
    expect(governor().check('codex', 'codex', NOW)).toEqual({});
    expect(governor({ runningCount: () => 3 }).check('codex', 'codex', NOW)).toEqual({ hold: 'no_slot' });
    expect(governor({ rateLimitedUntil: () => NOW + 60_000 }).check('codex', 'codex', NOW)).toMatchObject({ hold: 'rate_limited' });
  });

  it('a signed-out Codex holds its starts', () => {
    expect(governor({ providerCli: () => codex({ signedIn: 'no' }) }).check('codex', 'codex', NOW)).toEqual({ hold: 'signed_out' });
  });

  it('Codex usage never holds a Claude Code or an Antigravity start', () => {
    const g = governor({ providerCli: () => codex({ signedIn: 'no', usage: [{ usedPercent: 100, windowMinutes: 300 }] }) });
    expect(g.check('default', 'claude', NOW)).toEqual({});
    expect(g.check('antigravity', 'antigravity', NOW)).toEqual({});
  });

  it('codexUtilization: the highest percent used of the live windows, as a share', () => {
    expect(codexUtilization(undefined, NOW)).toBeUndefined();
    expect(codexUtilization({ usage: [] }, NOW)).toBeUndefined();
    expect(codexUtilization({ usage: [{ usedPercent: 12.5, windowMinutes: 300 }, { usedPercent: 60 }] }, NOW)).toBe(0.6);
  });
});

describe('AccountGovernor: artifact agents take no slot (ADR 0017 §1)', () => {
  const one = Settings.parse({ claude: {}, models: {}, agents: { maxRunning: 1, notifications: {}, autopilot: {} }, permissions: {}, ui: {} });
  const agent = (id: string, status: AgentSummary['status'], workIn: AgentSummary['workIn']) => ({ id, status, workIn }) as AgentSummary;
  // As supervisor.runningCount counts: live agents that take a slot.
  const counting = (live: AgentSummary[]) => () => live.filter((a) => takesRunningSlot(a) && ['starting', 'running', 'needs-permission'].includes(a.status)).length;

  it('with Max running 1, an artifact agent mid-turn (or one that waits to start) does not hold Autopilot back', () => {
    const live = [agent('chat', 'running', 'artifact-folder'), agent('doc', 'queued', 'artifact-folder')];
    const g = governor({ settings: () => one, agents: () => live, runningCount: counting(live) });
    expect(g.check('default', 'claude', NOW)).toEqual({});
  });

  it('a builder still holds the slot, and a queued builder still holds the next start', () => {
    const running = [agent('chat', 'running', 'artifact-folder'), agent('builder', 'running', 'worktree-from-main')];
    expect(governor({ settings: () => one, agents: () => running, runningCount: counting(running) }).check('default', 'claude', NOW)).toEqual({ hold: 'no_slot' });
    const queued = [agent('next', 'queued', 'worktree-from-main')];
    const g = governor({ agents: () => queued, runningCount: counting(queued) });
    expect(g.check('default', 'claude', NOW)).toEqual({ hold: 'no_slot' });
  });

  it('a rate-limited artifact agent still holds the account', () => {
    const live = [agent('chat', 'rate-limited', 'artifact-folder')];
    expect(governor({ agents: () => live, runningCount: counting(live) }).check('default', 'claude', NOW)).toEqual({ hold: 'rate_limited' });
  });
});
