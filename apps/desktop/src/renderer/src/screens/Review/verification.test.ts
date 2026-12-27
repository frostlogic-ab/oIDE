import { describe, expect, it } from 'vitest';
import type { AgentVerification } from '@oide/protocol';
import { checksMissingLabel, retryIn, verificationBadge, verificationSteps } from './verification';

const v = (patch: Partial<AgentVerification>): AgentVerification => ({ state: 'checking', round: 0, maxRounds: 3, checks: 'running', reviewer: 'off', startedAt: 1, ...patch });
const base: AgentVerification = { state: 'checks-missing', round: 0, maxRounds: 3, checks: 'skipped', reviewer: 'pass', startedAt: 1 };

describe('the gate on an overloaded machine (verification.md)', () => {
  it('the steps say when the checks wait for the machine, and when they retry', () => {
    expect(verificationSteps(v({}), { state: 'queued', waiting: 'machine' })[0]).toEqual({ name: 'Checks', text: 'waiting for the machine', tone: 'muted' });
    expect(verificationSteps(v({}), { state: 'queued', waiting: 'accept' })[0]).toEqual({ name: 'Checks', text: 'changed, accept them', tone: 'warn' });
    expect(verificationSteps(v({}), { state: 'queued', waiting: 'accept', firstAccept: true })[0]).toEqual({ name: 'Checks', text: 'not accepted yet, accept them', tone: 'warn' });
    expect(verificationSteps(v({}), { state: 'queued' })[0]).toMatchObject({ text: 'running' });
    expect(verificationSteps(v({ checks: 'pending', retry: { attempt: 1, at: 120_000 } }), undefined, 0)[0]).toMatchObject({ text: 'retry when the machine is quiet, within 2 min' });
    expect(verificationSteps(v({ checks: 'pending', retry: { attempt: 1, at: 120_000 } }), undefined, 200_000)[0]).toMatchObject({ text: 'retry soon' });
    expect(retryIn(10, 20)).toBe('soon');
    expect(retryIn(30_000, 0)).toBe('in 30 s');
  });

  it('badges: a retry waits, a line alarm is not one more "Gate failed"', () => {
    expect(verificationBadge(v({ retry: { attempt: 1, at: 1 } })).label).toBe('Checks retry later');
    expect(verificationBadge(v({})).label).toBe('Checking');
    expect(verificationBadge(v({ state: 'failed' })).label).toBe('Gate failed');
    expect(verificationBadge(v({ state: 'failed', line: { id: 'L1', agents: 2, files: [] } })).label).toBe('Line problem');
  });
});

describe('verificationBadge: checks-missing (ADR 0036)', () => {
  it('says the checks did not run and what gets them to run, never Verified', () => {
    expect(verificationBadge({ ...base, missing: 'not-run' })).toEqual({ label: 'Checks did not run: merge main', tone: 'warn' });
    expect(verificationBadge({ ...base })).toEqual({ label: 'Checks did not run: merge main', tone: 'warn' });
    expect(verificationBadge({ ...base, missing: 'not-accepted' }).label).toBe('Checks list changed: accept it');
    expect(verificationBadge({ ...base, missing: 'not-accepted', firstAccept: true }).label).toBe('Checks not accepted yet: accept them');
    expect(verificationBadge({ ...base, missing: 'unreadable' }).label).toBe('Checks file unreadable');
    expect(verificationBadge({ ...base, missing: 'off' }).label).toBe('Checks did not run: turned off');
    for (const m of ['not-run', 'not-accepted', 'unreadable', 'off'] as const) expect(checksMissingLabel(m)).not.toMatch(/Verified/);
  });
});
