import { describe, expect, it } from 'vitest';
import { AgentSummary, AgentVerification, ChecksRun, repairAgentSummary } from './agent.js';
import { Commands } from './ipc.js';
import { PROJECT_CHECK_LIMITS, ProjectCheck, ProjectChecks, Settings } from './settings.js';

const settingsBase = { claude: {}, models: {}, agents: { notifications: {} }, permissions: {}, ui: {} };

describe('Settings › agents.verification.checks (oIDE runs the project checks)', () => {
  it('is on by default, also for settings saved before it existed', () => {
    expect(Settings.parse(settingsBase).agents.verification).toEqual({ checks: true, reviewer: false, maxRounds: 3, reviewerCli: 'other', rerunFailedChecks: true, rerunOnlyFailed: true, gateBatch: {}, reviewWhileChecking: false });
    expect(Settings.parse({ ...settingsBase, agents: { notifications: {}, verification: {} } }).agents.verification.checks).toBe(true);
    // Cross-vendor review is the default, also for settings saved before the Reviewer choice existed.
    expect(Settings.parse({ ...settingsBase, agents: { notifications: {}, verification: { checks: false, reviewerModel: 'opus' } } }).agents.verification).toEqual({ checks: false, reviewer: false, maxRounds: 3, reviewerModel: 'opus', reviewerCli: 'other', rerunFailedChecks: true, rerunOnlyFailed: true, gateBatch: {}, reviewWhileChecking: false });
  });

  it('keeps the switch turned off', () => {
    expect(Settings.parse({ ...settingsBase, agents: { notifications: {}, verification: { checks: false } } }).agents.verification.checks).toBe(false);
  });
});

describe('Settings › agents.verification.reviewer and maxRounds (the verification gate, ADR 0036)', () => {
  const parse = (verification: unknown) => Settings.safeParse({ ...settingsBase, agents: { notifications: {}, verification } });

  it('the reviewer is off and the bound is 3 by default, also for settings saved with only `checks`', () => {
    expect(parse({ checks: false }).data?.agents.verification).toEqual({ checks: false, reviewer: false, maxRounds: 3, reviewerCli: 'other', rerunFailedChecks: true, rerunOnlyFailed: true, gateBatch: {}, reviewWhileChecking: false });
  });

  it('keeps the reviewer on and a bound between 1 and 5', () => {
    expect(parse({ reviewer: true, maxRounds: 1 }).data?.agents.verification).toMatchObject({ reviewer: true, maxRounds: 1 });
    expect(parse({ maxRounds: 5 }).data?.agents.verification.maxRounds).toBe(5);
    for (const maxRounds of [0, 6, 2.5, '3']) expect(parse({ maxRounds }).success, String(maxRounds)).toBe(false);
  });
});

describe('ProjectCheck', () => {
  const ok = { id: 'test', name: 'Unit tests', command: 'pnpm test' };

  it('defaults the timeout to 15 minutes', () => {
    expect(ProjectCheck.parse(ok)).toEqual({ ...ok, timeoutSec: PROJECT_CHECK_LIMITS.defaultTimeoutSec });
    expect(PROJECT_CHECK_LIMITS.defaultTimeoutSec).toBe(900);
  });

  it('accepts plain-word ids only', () => {
    for (const id of ['a', 'test', 'Lint_2', 'type-check', 'x'.repeat(40)]) expect(ProjectCheck.safeParse({ ...ok, id }).success, id).toBe(true);
    for (const id of ['', '-lint', '_lint', 'has space', 'a/b', '..', 'a.b', 'x'.repeat(41), 'tëst']) expect(ProjectCheck.safeParse({ ...ok, id }).success, id).toBe(false);
  });

  it('trims the name and keeps it between 1 and 100 characters', () => {
    expect(ProjectCheck.parse({ ...ok, name: '  Lint  ' }).name).toBe('Lint');
    expect(ProjectCheck.safeParse({ ...ok, name: '   ' }).success).toBe(false);
    expect(ProjectCheck.safeParse({ ...ok, name: '' }).success).toBe(false);
    expect(ProjectCheck.safeParse({ ...ok, name: 'n'.repeat(100) }).success).toBe(true);
    expect(ProjectCheck.safeParse({ ...ok, name: 'n'.repeat(101) }).success).toBe(false);
  });

  it('wants a one-line, non-empty command of at most 2000 characters', () => {
    expect(ProjectCheck.safeParse({ ...ok, command: '' }).success).toBe(false);
    expect(ProjectCheck.safeParse({ ...ok, command: '   ' }).success).toBe(false);
    expect(ProjectCheck.safeParse({ ...ok, command: 'a\nb' }).success).toBe(false);
    expect(ProjectCheck.safeParse({ ...ok, command: 'a\r\nb' }).success).toBe(false);
    expect(ProjectCheck.safeParse({ ...ok, command: 'a\0b' }).success).toBe(false);
    expect(ProjectCheck.safeParse({ ...ok, command: 'a && b' }).success).toBe(true);
    expect(ProjectCheck.safeParse({ ...ok, command: 'c'.repeat(2000) }).success).toBe(true);
    expect(ProjectCheck.safeParse({ ...ok, command: 'c'.repeat(2001) }).success).toBe(false);
  });

  it('bounds the timeout to whole seconds between 1 and 3600', () => {
    expect(ProjectCheck.parse({ ...ok, timeoutSec: 1 }).timeoutSec).toBe(1);
    expect(ProjectCheck.parse({ ...ok, timeoutSec: 3600 }).timeoutSec).toBe(3600);
    for (const timeoutSec of [0, -5, 3601, 1.5, '60']) expect(ProjectCheck.safeParse({ ...ok, timeoutSec }).success, String(timeoutSec)).toBe(false);
  });
});

describe('ProjectChecks (.oide/checks.json)', () => {
  const check = (id: string) => ({ id, name: id, command: 'true' });

  it('is empty at version 1 by default', () => {
    expect(ProjectChecks.parse({})).toEqual({ version: 1, checks: [] });
  });

  it('allows 20 checks and refuses 21', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => check('c' + i));
    expect(ProjectChecks.safeParse({ checks: many(20) }).success).toBe(true);
    expect(ProjectChecks.safeParse({ checks: many(21) }).success).toBe(false);
  });

  it('refuses duplicate ids', () => {
    const r = ProjectChecks.safeParse({ checks: [check('a'), check('b'), check('a')] });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message).join()).toMatch(/unique/);
  });

  it('refuses other versions', () => {
    expect(ProjectChecks.safeParse({ version: 2, checks: [] }).success).toBe(false);
  });
});

describe('AgentSummary.checksRun', () => {
  const base = { id: 'a1', projectId: 'p1', title: 'T', status: 'running', mode: 'auto', model: 'opus', createdAt: 1, updatedAt: 2 };
  const run = {
    state: 'done',
    trigger: 'submit',
    fingerprint: 'a'.repeat(40),
    startedAt: 1,
    finishedAt: 5,
    checks: [
      { id: 'lint', name: 'Lint', status: 'passed', exitCode: 0, durationMs: 1200 },
      { id: 'test', name: 'Tests', status: 'timed-out', durationMs: 900_000 },
      { id: 'build', name: 'Build', status: 'pending' },
    ],
  };

  it('is optional and round-trips on a summary', () => {
    expect(AgentSummary.parse(base).checksRun).toBeUndefined();
    expect(AgentSummary.parse({ ...base, checksRun: run }).checksRun).toEqual(run);
    expect(repairAgentSummary({ ...base, checksRun: run })).toMatchObject({ dropped: [], issues: [] });
  });

  it('knows the states, triggers and per-check statuses', () => {
    for (const state of ['queued', 'running', 'done', 'cancelled']) expect(ChecksRun.safeParse({ ...run, state }).success, state).toBe(true);
    expect(ChecksRun.safeParse({ ...run, state: 'paused' }).success).toBe(false);
    expect(ChecksRun.safeParse({ ...run, trigger: 'auto' }).success).toBe(false);
    for (const status of ['pending', 'running', 'passed', 'failed', 'timed-out', 'cancelled']) {
      expect(ChecksRun.safeParse({ ...run, checks: [{ id: 'x', name: 'X', status }] }).success, status).toBe(true);
    }
    expect(ChecksRun.safeParse({ ...run, checks: [{ id: 'x', name: 'X', status: 'timed_out' }] }).success).toBe(false);
  });

  it('says when a run waits for the machine and when its failures look like the machine', () => {
    expect(ChecksRun.safeParse({ ...run, state: 'queued', waiting: 'machine', waitedMs: 1200 }).success).toBe(true);
    expect(ChecksRun.safeParse({ ...run, state: 'queued', waiting: 'accept' }).success).toBe(true);
    expect(ChecksRun.safeParse({ ...run, waiting: 'slot' }).success).toBe(false);
    for (const environment of ['timeout', 'slow', 'load-errors']) expect(ChecksRun.safeParse({ ...run, environment }).success, environment).toBe(true);
    expect(ChecksRun.safeParse({ ...run, environment: 'cpu' }).success).toBe(false);
    expect(ChecksRun.safeParse({ ...run, waitedMs: -1 }).success).toBe(false);
  });

  it('allows at most 20 checks and no negative durations', () => {
    const c = (i: number) => ({ id: 'c' + i, name: 'C', status: 'passed' });
    expect(ChecksRun.safeParse({ ...run, checks: Array.from({ length: 20 }, (_, i) => c(i)) }).success).toBe(true);
    expect(ChecksRun.safeParse({ ...run, checks: Array.from({ length: 21 }, (_, i) => c(i)) }).success).toBe(false);
    expect(ChecksRun.safeParse({ ...run, checks: [{ ...c(0), durationMs: -1 }] }).success).toBe(false);
  });

  it('drops a malformed checksRun but keeps the rest of the summary', () => {
    const r = repairAgentSummary({ ...base, checksRun: { state: 'bogus' } });
    expect(r.summary?.id).toBe('a1');
    expect(r.summary?.checksRun).toBeUndefined();
    expect(r.dropped).toContain('checksRun');
  });
});

describe('AgentVerification on an overloaded machine', () => {
  const v = { state: 'checking', round: 0, maxRounds: 3, checks: 'pending', reviewer: 'off', startedAt: 1 };
  it('carries a retry of the checks and the line alarm the work is held for', () => {
    expect(AgentVerification.safeParse({ ...v, retry: { attempt: 1, at: 2 } }).success).toBe(true);
    expect(AgentVerification.safeParse({ ...v, retry: { attempt: 0, at: 2 } }).success).toBe(false);
    const line = { id: 'line-1', agents: 2, files: ['src/a.test.ts'] };
    expect(AgentVerification.safeParse({ ...v, state: 'failed', line }).success).toBe(true);
    expect(AgentVerification.safeParse({ ...v, state: 'failed', line: { ...line, agents: 1 } }).success).toBe(false);
    expect(AgentVerification.safeParse({ ...v, state: 'failed', line: { ...line, files: Array.from({ length: 21 }, (_, i) => `f${i}.test.ts`) } }).success).toBe(false);
  });
});

describe('checks.* IPC commands', () => {
  const hash = 'a'.repeat(64);
  const check = { id: 'test', name: 'Tests', command: 'pnpm test' };

  it('checks.forProject answers with the list, trust, acceptance and hash', () => {
    expect(Commands['checks.forProject'].input.safeParse({ projectId: 'p1' }).success).toBe(true);
    const out = Commands['checks.forProject'].output.parse({ checks: [check], trusted: true, accepted: false, hash, exists: true });
    expect(out.errors).toEqual([]);
    expect(out.checks[0]?.timeoutSec).toBe(900);
    expect(out.typicalMs).toBeUndefined();
  });

  it("checks.forProject may answer each check's typical duration in whole, non-negative ms", () => {
    const base = { checks: [check], trusted: true, accepted: true, hash, exists: true };
    expect(Commands['checks.forProject'].output.parse({ ...base, typicalMs: { test: 300_000 } }).typicalMs).toEqual({ test: 300_000 });
    for (const typicalMs of [{ test: -1 }, { test: 1.5 }, { test: '300000' }, { ['x'.repeat(41)]: 1 }]) expect(Commands['checks.forProject'].output.safeParse({ ...base, typicalMs }).success, JSON.stringify(typicalMs)).toBe(false);
  });

  it('checks.accept wants a full lower-case sha-256 hex hash', () => {
    expect(Commands['checks.accept'].input.safeParse({ projectId: 'p1', hash }).success).toBe(true);
    expect(Commands['checks.accept'].input.safeParse({ projectId: 'p1', hash: 'abc' }).success).toBe(false);
    expect(Commands['checks.accept'].input.safeParse({ projectId: 'p1', hash: 'A'.repeat(64) }).success).toBe(false);
  });

  it('checks.save validates each check and caps the list at 20', () => {
    expect(Commands['checks.save'].input.safeParse({ projectId: 'p1', checks: [check] }).success).toBe(true);
    expect(Commands['checks.save'].input.safeParse({ projectId: 'p1', checks: [{ ...check, command: 'a\nb' }] }).success).toBe(false);
    const many = Array.from({ length: 21 }, (_, i) => ({ ...check, id: 'c' + i }));
    expect(Commands['checks.save'].input.safeParse({ projectId: 'p1', checks: many }).success).toBe(false);
  });

  it('verification.rerunLine takes an alarm id only', () => {
    const { input, output } = Commands['verification.rerunLine'];
    expect(input.safeParse({ lineId: 'line-abc-1' }).success).toBe(true);
    for (const bad of [{}, { lineId: '' }, { lineId: 'x'.repeat(61) }]) expect(input.safeParse(bad).success).toBe(false);
    expect(output.safeParse({ started: ['a1'], skipped: [{ agentId: 'a2', reason: 'limit' }] }).success).toBe(true);
    expect(output.safeParse({ started: [], skipped: [{ agentId: 'a2', reason: 'other' }] }).success).toBe(false);
  });

  it('checks.run, cancel and changed take an agent id; checks.output also a plain-word check id', () => {
    for (const name of ['checks.run', 'checks.cancel', 'checks.changed'] as const) {
      expect(Commands[name].input.safeParse({ agentId: 'agt-1' }).success, name).toBe(true);
      expect(Commands[name].input.safeParse({}).success, name).toBe(false);
    }
    expect(Commands['checks.output'].input.safeParse({ agentId: 'agt-1', checkId: 'lint-2' }).success).toBe(true);
    for (const checkId of ['../x', 'a b', '', '-x']) expect(Commands['checks.output'].input.safeParse({ agentId: 'agt-1', checkId }).success, checkId).toBe(false);
  });
});
