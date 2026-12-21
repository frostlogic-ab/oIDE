import { describe, expect, it } from 'vitest';
import { AgentEvent, permissionExpiredText } from './events.js';

describe('permission-resolved', () => {
  const saved = { agentId: 'a', seq: 1, ts: 1, type: 'permission-resolved', requestId: 'r', behavior: 'deny' };

  it('events saved before `expired` existed (no reason, or quit) still parse, as does expired', () => {
    expect(AgentEvent.parse(saved)).toEqual(saved);
    expect(AgentEvent.parse({ ...saved, reason: 'quit' })).toMatchObject({ reason: 'quit' });
    expect(AgentEvent.parse({ ...saved, reason: 'expired' })).toMatchObject({ reason: 'expired' });
    expect(AgentEvent.safeParse({ ...saved, reason: 'other' }).success).toBe(false);
  });

  it('names what was asked', () => {
    expect(permissionExpiredText('Run npm test')).toBe('The permission request expired before it was answered: Run npm test');
    expect(permissionExpiredText()).toBe('The permission request expired before it was answered.');
  });
});
