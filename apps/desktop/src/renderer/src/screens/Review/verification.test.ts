import { describe, expect, it } from 'vitest';
import type { AgentVerification } from '@oide/protocol';
import { checksMissingLabel, verificationBadge } from './verification';

const base: AgentVerification = { state: 'checks-missing', round: 0, maxRounds: 3, checks: 'skipped', reviewer: 'pass', startedAt: 1 };

describe('verificationBadge: checks-missing (ADR 0036)', () => {
  it('says the checks did not run and what gets them to run, never Verified', () => {
    expect(verificationBadge({ ...base, missing: 'not-run' })).toEqual({ label: 'Checks did not run: merge main', tone: 'warn' });
    expect(verificationBadge({ ...base })).toEqual({ label: 'Checks did not run: merge main', tone: 'warn' });
    expect(verificationBadge({ ...base, missing: 'not-accepted' }).label).toBe('Checks did not run: accept them');
    expect(verificationBadge({ ...base, missing: 'off' }).label).toBe('Checks did not run: turned off');
    for (const m of ['not-run', 'not-accepted', 'off'] as const) expect(checksMissingLabel(m)).not.toMatch(/Verified/);
  });
});
