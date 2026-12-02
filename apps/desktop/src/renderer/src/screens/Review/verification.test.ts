import { describe, expect, it } from 'vitest';
import type { AgentVerification } from '@oide/protocol';
import { retryIn, verificationBadge, verificationSteps } from './verification';

const v = (patch: Partial<AgentVerification>): AgentVerification => ({ state: 'checking', round: 0, maxRounds: 3, checks: 'running', reviewer: 'off', startedAt: 1, ...patch });

describe('the gate on an overloaded machine (verification.md)', () => {
  it('the steps say when the checks wait for the machine, and when they retry', () => {
    expect(verificationSteps(v({}), { state: 'queued', waiting: 'machine' })[0]).toEqual({ name: 'Checks', text: 'waiting for the machine', tone: 'muted' });
    expect(verificationSteps(v({}), { state: 'queued' })[0]).toMatchObject({ text: 'running' });
    expect(verificationSteps(v({ checks: 'pending', retry: { attempt: 1, at: 120_000 } }), undefined, 0)[0]).toMatchObject({ text: 'retry in 2 min' });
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
