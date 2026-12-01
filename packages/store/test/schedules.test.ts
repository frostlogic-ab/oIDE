import { describe, expect, it } from 'vitest';
import { openStore } from '../src/index.js';

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

function setup() {
  const s = openStore(':memory:');
  const p = s.projects.open('/code/oide', { name: 'oide' });
  return { s, p };
}

describe('schedules (migration 7, ADR 0039 Schedules)', () => {
  it('stores a schedule whole, updates it in place and lists it', () => {
    const { s, p } = setup();
    expect(s.database.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schedules'").get()).toBeTruthy();
    const made = s.schedules.put({
      spec: { projectId: p.id, title: 'Bump deps', goal: 'Bump deps', mode: 'auto', strategy, techniques: ['t1'], extensions: [], context: [] },
      rule: { kind: 'weekdays', days: [5, 1], time: '02:00' },
      enabled: true,
      anchorAt: 1,
      nextRunAt: 100,
      createdAt: 1,
      updatedAt: 1,
    });
    expect(made.id).toMatch(/^sch-/);
    expect(made.rule).toEqual({ kind: 'weekdays', days: [1, 5], time: '02:00' });
    s.schedules.put({ ...made, lastRun: { at: 100, outcome: 'started', agentId: 'agt-1' }, nextRunAt: 200, updatedAt: 2 });
    expect(s.schedules.count()).toBe(1);
    expect(s.schedules.get(made.id)).toMatchObject({ nextRunAt: 200, lastRun: { outcome: 'started', agentId: 'agt-1' } });
    expect(s.schedules.list().map((x) => x.id)).toEqual([made.id]);
    expect(s.schedules.remove(made.id)).toBe(true);
    expect(s.schedules.remove(made.id)).toBe(false);
  });

  it('refuses Bypass and bad rules; a row that no longer parses is skipped, not trusted', () => {
    const { s, p } = setup();
    const base = { spec: { projectId: p.id, title: 'x', goal: 'x', mode: 'auto' as const, strategy }, rule: { kind: 'daily' as const, time: '02:00' }, enabled: true, anchorAt: 1, createdAt: 1, updatedAt: 1 };
    expect(() => s.schedules.put({ ...base, spec: { ...base.spec, mode: 'bypassPermissions' } })).toThrow(/Bypass/);
    expect(() => s.schedules.put({ ...base, rule: { kind: 'daily', time: '25:00' } })).toThrow();
    expect(() => s.schedules.put({ ...base, rule: { kind: 'hours', every: 0 } as never })).toThrow();
    const ok = s.schedules.put(base);
    s.database.db.prepare('UPDATE schedules SET data = ? WHERE id = ?').run(JSON.stringify({ ...ok, spec: { ...ok.spec, mode: 'bypassPermissions' } }), ok.id);
    expect(s.schedules.list()).toEqual([]);
    expect(s.schedules.get(ok.id)).toBeUndefined();
  });

  it('a removed project takes its schedules with it', () => {
    const { s, p } = setup();
    s.schedules.put({ spec: { projectId: p.id, title: 'x', goal: 'x', mode: 'auto', strategy }, rule: { kind: 'hours', every: 3 }, enabled: false, anchorAt: 1, createdAt: 1, updatedAt: 1 });
    s.projects.remove(p.id);
    expect(s.schedules.count()).toBe(0);
  });
});
