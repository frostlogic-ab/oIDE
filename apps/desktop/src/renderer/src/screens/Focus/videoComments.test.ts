import { beforeEach, describe, expect, it } from 'vitest';
import { useAgents } from '../../stores/agents';
import { useVideoComments } from './videoComments';

const A = 'agt-aaaaaaaa-1111-4222-8333-444455556666';
const B = 'agt-bbbbbbbb-1111-4222-8333-444455556666';
const s = () => useVideoComments.getState();
const bodies = (agentId: string) => (s().byAgent[agentId] ?? []).map((c) => `${c.take}@${c.atSec}:${c.body}`);

beforeEach(() => {
  s().reset();
});

describe('videoComments store', () => {
  it('add keeps time order: by take, then by moment; same moment keeps the order written', () => {
    s().add(A, { take: 2, atSec: 21, body: 'late' });
    s().add(A, { take: 2, atSec: 6, body: 'early' });
    s().add(A, { take: 1, atSec: 30, body: 'older take' });
    s().add(A, { take: 2, atSec: 6, body: 'early, second' });
    expect(bodies(A)).toEqual(['1@30:older take', '2@6:early', '2@6:early, second', '2@21:late']);
  });

  it('update changes the body (and re-sorts on a new moment); remove and clear forget', () => {
    const one = s().add(A, { take: 1, atSec: 4, body: 'one' });
    const two = s().add(A, { take: 1, atSec: 9, body: 'two' });
    s().update(A, one.id, { body: 'one, edited' });
    expect(bodies(A)).toEqual(['1@4:one, edited', '1@9:two']);
    s().update(A, one.id, { atSec: 12 });
    expect(bodies(A)).toEqual(['1@9:two', '1@12:one, edited']);
    s().remove(A, two.id);
    expect(bodies(A)).toEqual(['1@12:one, edited']);
    s().remove(A, one.id);
    expect(s().byAgent[A]).toBeUndefined();

    s().add(A, { take: 1, atSec: 1, body: 'take 1' });
    s().add(A, { take: 2, atSec: 1, body: 'take 2' });
    s().setNote(A, 'Overall');
    s().clear(A, 2);
    expect(bodies(A)).toEqual(['1@1:take 1']);
    expect(s().notes[A]).toBeUndefined();
    s().setNote(A, 'Again');
    s().clear(A);
    expect(s().byAgent[A]).toBeUndefined();
    expect(s().notes[A]).toBeUndefined();
  });

  it('keeps each agent apart', () => {
    s().add(A, { take: 1, atSec: 2, body: 'for A' });
    const b = s().add(B, { take: 1, atSec: 1, body: 'for B' });
    s().setNote(B, 'B note');
    s().update(A, b.id, { body: 'not A’s' });
    s().remove(A, b.id);
    expect(bodies(A)).toEqual(['1@2:for A']);
    expect(bodies(B)).toEqual(['1@1:for B']);
    s().clear(A);
    expect(bodies(B)).toEqual(['1@1:for B']);
    expect(s().notes[B]).toBe('B note');
  });

  it('drops the comments of an agent that leaves the Wall', () => {
    useAgents.setState({ byId: {} });
    s().add(A, { take: 1, atSec: 2, body: 'gone soon' });
    useAgents.setState({ byId: {} });
    expect(s().byAgent[A]).toBeUndefined();
  });
});
