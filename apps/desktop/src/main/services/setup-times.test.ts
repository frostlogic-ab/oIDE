import { describe, expect, it } from 'vitest';
import { TELEMETRY_EVENTS } from '@oide/protocol';
import { SETUP_TYPICAL_KEY, median, noteAgentSetup, recordSetup, typicalSetup, type NoteSetupDeps } from './setup-times.js';

const MIN = 60_000;

function memoryKv() {
  const m = new Map<string, unknown>();
  return { m, kv: { get: (k: string) => m.get(k), set: (k: string, v: unknown) => void m.set(k, JSON.parse(JSON.stringify(v))) } };
}

describe('setup times (setup:typical:<projectId>)', () => {
  it('median: odd and even counts, empty', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(3);
    expect(median([])).toBe(0);
  });

  it('keeps the last 5 setups per project and their median', () => {
    const { kv, m } = memoryKv();
    expect(typicalSetup(kv, 'p1')).toBeUndefined();
    for (const [i, ms] of [1, 2, 3].entries()) recordSetup(kv, 'p1', { ms: ms * MIN, how: 'fresh', at: i });
    expect(typicalSetup(kv, 'p1')).toEqual({ ms: 2 * MIN, n: 3 });
    for (const [i, ms] of [10, 10, 10].entries()) recordSetup(kv, 'p1', { ms: ms * MIN, how: 'reused', at: 10 + i });
    // [2, 3, 10, 10, 10]: the first one fell out.
    expect(typicalSetup(kv, 'p1')).toEqual({ ms: 10 * MIN, n: 5 });
    expect((m.get(SETUP_TYPICAL_KEY('p1')) as { recent: unknown[] }).recent).toHaveLength(5);
    expect(typicalSetup(kv, 'p2')).toBeUndefined();
  });

  it('an unreadable stored value reads as none and is replaced', () => {
    const { kv, m } = memoryKv();
    m.set(SETUP_TYPICAL_KEY('p1'), { recent: 'nope' });
    expect(typicalSetup(kv, 'p1')).toBeUndefined();
    recordSetup(kv, 'p1', { ms: MIN, how: 'fresh', at: 1 });
    expect(typicalSetup(kv, 'p1')).toEqual({ ms: MIN, n: 1 });
  });
});

describe('noteAgentSetup', () => {
  function deps() {
    const { kv } = memoryKv();
    const flow: Array<[string, number]> = [];
    const sent: Array<{ event: string; props: Record<string, unknown> }> = [];
    const d: NoteSetupDeps = { kv, flow: (id, ms) => flow.push([id, ms]), track: (event, props) => sent.push({ event, props }) };
    return { d, kv, flow, sent };
  }

  it('sends agent_setup once per setup, with a bucket and enums only (no free text), valid against the catalogue', () => {
    const { d, sent } = deps();
    noteAgentSetup(d, { agentId: 'a1', projectId: 'p1', ok: true, ms: 6 * MIN, how: 'fresh', at: 1 });
    noteAgentSetup(d, { agentId: 'a2', projectId: 'p1', ok: false, ms: 20_000, how: 'prewarmed', at: 2 });
    expect(sent).toEqual([
      { event: 'agent_setup', props: { ms: '5-15m', how: 'fresh', outcome: 'ok' } },
      { event: 'agent_setup', props: { ms: '10s-1m', how: 'prewarmed', outcome: 'failed' } },
    ]);
    const schema = TELEMETRY_EVENTS.agent_setup.props.strict();
    for (const s of sent) {
      expect(schema.safeParse(s.props).success).toBe(true);
      // Every value is one of the catalogue's enum values: nothing else could carry text.
      for (const v of Object.values(s.props)) expect(typeof v).toBe('string');
    }
    // A value outside the catalogue is refused (main drops such an event).
    expect(schema.safeParse({ ms: '6 min', how: 'fresh', outcome: 'ok' }).success).toBe(false);
    expect(schema.safeParse({ ms: '1-5m', how: 'fresh', outcome: 'ok', command: 'pnpm install' }).success).toBe(false);
  });

  it('a successful setup joins the typical setup; a failed one does not, but both reach the flow', () => {
    const { d, kv, flow } = deps();
    noteAgentSetup(d, { agentId: 'a1', projectId: 'p1', ok: true, ms: 6 * MIN, how: 'fresh', at: 1 });
    noteAgentSetup(d, { agentId: 'a2', projectId: 'p1', ok: false, ms: 30 * MIN, how: 'fresh', at: 2 });
    expect(typicalSetup(kv, 'p1')).toEqual({ ms: 6 * MIN, n: 1 });
    expect(flow).toEqual([
      ['a1', 6 * MIN],
      ['a2', 30 * MIN],
    ]);
  });

  it('never throws when local state cannot be written', () => {
    const { d } = deps();
    const broken: NoteSetupDeps = { ...d, kv: { get: () => undefined, set: () => { throw new Error('disk'); } } };
    expect(() => noteAgentSetup(broken, { agentId: 'a1', projectId: 'p1', ok: true, ms: 1, how: 'fresh', at: 1 })).not.toThrow();
  });
});
