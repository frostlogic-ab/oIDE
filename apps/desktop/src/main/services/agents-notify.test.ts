import { describe, expect, it } from 'vitest';
import { quietGateEnd } from './agents.js';

describe('quietGateEnd (the "ready for review" notice after the gate)', () => {
  it('a merge-only re-verify, on a submit or on its own, says nothing; a failure or a feature change speaks', () => {
    expect(quietGateEnd({ outcome: 'verified', mergeOnly: true })).toBe(true);
    expect(quietGateEnd({ outcome: 'verified', again: true })).toBe(true);
    expect(quietGateEnd({ outcome: 'skipped', again: true })).toBe(true);
    expect(quietGateEnd({ outcome: 'verified' })).toBe(false);
    expect(quietGateEnd({ outcome: 'failed', mergeOnly: true })).toBe(false);
    expect(quietGateEnd({ outcome: 'failed', again: true })).toBe(false);
    expect(quietGateEnd({ outcome: 'needs-person', again: true })).toBe(false);
  });
});
