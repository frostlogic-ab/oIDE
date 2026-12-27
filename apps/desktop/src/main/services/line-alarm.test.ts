import { describe, expect, it } from 'vitest';
import { LINE_WINDOW_MS, LineAlarms, sameFailures } from './line-alarm.js';

describe('LineAlarms', () => {
  it('raises one alarm when a second agent of the project fails in a file the first failed in', () => {
    const l = new LineAlarms();
    expect(l.note('a1', 'p1', ['x.test.ts', 'y.test.ts'], 0)).toBeUndefined();
    const a = l.note('a2', 'p1', ['y.test.ts'], 1000)!;
    expect(a).toMatchObject({ agents: ['a1', 'a2'], files: ['y.test.ts'], raised: true });
    const b = l.note('a3', 'p1', ['y.test.ts', 'z.test.ts'], 2000)!;
    expect(b).toMatchObject({ id: a.id, raised: false, files: ['y.test.ts'] });
    expect([...b.agents].sort()).toEqual(['a1', 'a2', 'a3']);
  });

  it('ignores other projects, other files, empty lists and failures older than an hour', () => {
    const l = new LineAlarms();
    l.note('a1', 'p1', ['x.test.ts'], 0);
    expect(l.note('a2', 'p2', ['x.test.ts'], 1)).toBeUndefined();
    expect(l.note('a3', 'p1', ['q.test.ts'], 2)).toBeUndefined();
    expect(l.note('a4', 'p1', [], 3)).toBeUndefined();
    expect(l.note('a5', 'p1', ['x.test.ts'], LINE_WINDOW_MS + 1)).toBeUndefined();
  });

  it('"the same failures": the shared files are at least half of each failing set, not one file among many', () => {
    expect(sameFailures(['a'], ['a'])).toBe(true);
    expect(sameFailures(['a', 'b'], ['b', 'c'])).toBe(true);
    expect(sameFailures(['a'], ['a', 'b', 'c', 'd', 'e'])).toBe(false);
    expect(sameFailures(['a', 'b', 'c'], ['x'])).toBe(false);
    const l = new LineAlarms();
    l.note('a1', 'p1', ['shared.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'], 0);
    expect(l.note('a2', 'p1', ['shared.test.ts', 'x.test.ts', 'y.test.ts', 'z.test.ts'], 1)).toBeUndefined();
  });

  it('the same agent failing again does not count twice, and a forgotten agent no longer counts', () => {
    const l = new LineAlarms();
    l.note('a1', 'p1', ['x.test.ts'], 0);
    expect(l.note('a1', 'p1', ['x.test.ts'], 1)).toBeUndefined();
    l.forget('a1');
    expect(l.note('a2', 'p1', ['x.test.ts'], 2)).toBeUndefined();
  });

  it('renew: held work that runs again after the hour (or a restart) keeps its alarm until it passes', () => {
    const l = new LineAlarms();
    const late = LINE_WINDOW_MS * 2;
    l.renew('L1', 'p1', [{ agentId: 'a1', files: ['x.test.ts'] }, { agentId: 'a2', files: ['x.test.ts'] }], late);
    expect(l.note('a1', 'p1', ['x.test.ts'], late + 1)).toMatchObject({ id: 'L1', raised: false, agents: expect.arrayContaining(['a1', 'a2']) });
    l.forget('a1');
    expect(l.note('a2', 'p1', ['x.test.ts'], late + 2)).toBeUndefined();
  });
});
