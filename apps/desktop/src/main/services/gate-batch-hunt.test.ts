import { describe, expect, it } from 'vitest';
import { BatchHunt, huntBound, rankSuspects } from './gate-batch-hunt.js';

/** Which member of a failed gate batch broke it (ADR 0050 amendment 2026-12-11): the search alone, no checks run. */

const ids = (n: number) => Array.from({ length: n }, (_, i) => `a${i + 1}`);

/** Follow the search to its end; `fails` says whether a tree with these members fails. */
function solve(members: string[], fails: (on: string[]) => boolean, suspect?: string) {
  const h = new BatchHunt(members, suspect);
  const steps: string[][] = [];
  const passed: string[] = [];
  let bisection = 0;
  while (!h.done) {
    if (!h.everyoneAlone) bisection++;
    const step = h.next();
    expect(step.length).toBeGreaterThan(0);
    steps.push(step);
    const bad = fails(step);
    h.answer(step, bad ? 'failed' : 'passed');
    if (!bad) passed.push(...step);
    expect(steps.length).toBeLessThan(50);
  }
  return { steps, passed: passed.sort(), culprits: [...h.culprits].sort(), together: h.together, bisection };
}

describe('BatchHunt', () => {
  it('one culprit, anywhere: found, the others pass, within 2·⌈log2 n⌉ runs', () => {
    for (let n = 2; n <= 10; n++) {
      for (const bad of ids(n)) {
        const r = solve(ids(n), (on) => on.includes(bad));
        expect(r.culprits).toEqual([bad]);
        expect(r.passed).toEqual(ids(n).filter((x) => x !== bad).sort());
        expect(r.together).toEqual([]);
        expect(r.steps.length, `${bad} of ${n}`).toBeLessThanOrEqual(huntBound(n));
      }
    }
    expect(huntBound(4)).toBe(4);
  });

  it('any set of culprits: each one alone fails, everyone is judged once, and only single runs name a culprit', () => {
    const all = ids(6);
    for (let mask = 1; mask < 64; mask++) {
      const bad = all.filter((_, i) => mask & (1 << i));
      const r = solve(all, (on) => on.some((x) => bad.includes(x)));
      expect(r.culprits).toEqual(bad);
      expect(r.passed).toEqual(all.filter((x) => !bad.includes(x)));
      expect(r.bisection).toBeLessThanOrEqual(huntBound(6));
    }
  });

  it('past the bound everyone left runs alone', () => {
    const r = solve(ids(8), () => true);
    expect(r.bisection).toBe(huntBound(8));
    expect(r.steps.slice(huntBound(8)).every((s) => s.length === 1)).toBe(true);
    expect(r.culprits).toEqual(ids(8));
  });

  it('a pair that fails only together: both pass, and the smallest failing group is named', () => {
    const pair = (x: string, y: string) => solve(ids(4), (on) => on.includes(x) && on.includes(y));
    expect(pair('a1', 'a2')).toMatchObject({ culprits: [], together: [['a1', 'a2']], passed: ids(4) });
    // Split over the halves: no smaller group is known to fail.
    expect(pair('a1', 'a3')).toMatchObject({ culprits: [], together: [ids(4)], passed: ids(4) });
    expect(solve(ids(2), (on) => on.length === 2).together).toEqual([['a1', 'a2']]);
  });

  it('a suspect is checked alone first; cleared, the others are split', () => {
    expect(solve(['a4', 'a1', 'a2', 'a3'], (on) => on.includes('a4'), 'a4').steps).toEqual([['a4'], ['a1', 'a2', 'a3']]);
    const r = solve(['a4', 'a1', 'a2', 'a3'], (on) => on.includes('a1'), 'a4');
    expect(r.steps.slice(0, 2)).toEqual([['a4'], ['a1']]);
    expect(r.culprits).toEqual(['a1']);
  });

  it('a member that left or a group with no answer says nothing about the others: they are checked together, never blamed', () => {
    const h = new BatchHunt(ids(4));
    h.answer(['a1', 'a2'], 'unanswered');
    expect(h.next()).toEqual(['a3', 'a4']);
    h.answer(['a3', 'a4'], 'passed');
    expect([h.done, h.culprits, h.together]).toEqual([true, [], []]);

    const g = new BatchHunt(ids(2));
    g.answer(['a1'], 'left');
    // A failure of a group is never pinned on the one member of it that is left.
    g.answer(['a1', 'a2'], 'failed');
    expect([g.culprits, g.next()]).toEqual([[], ['a2']]);
    g.answer(['a2'], 'passed');
    expect(g.done).toBe(true);
  });
});

describe('rankSuspects', () => {
  const m = (agentId: string, ...changed: string[]) => ({ agentId, changed });

  it('ranks by the failing test files a member touches: the test, or the source beside it', () => {
    expect(rankSuspects([m('a1', 'docs/x.md'), m('a2', 'packages/x/src/pay.ts'), m('a3')], ['src/pay.test.ts'])).toEqual({ order: ['a2', 'a1', 'a3'], suspect: 'a2' });
    expect(rankSuspects([m('a1', 'src/a.ts'), m('a2', 'src/a.test.ts', 'src/b.tsx')], ['src/a.test.ts', 'src/b.spec.tsx'])).toEqual({ order: ['a2', 'a1'] });
  });

  it('no suspect when nothing matches or nothing is named', () => {
    expect(rankSuspects([m('a1', 'src/repay.ts'), m('a2', 'a.ts')], ['src/pay.test.ts'])).toEqual({ order: ['a1', 'a2'] });
    expect(rankSuspects([m('a1', 'a.ts'), m('a2')], [])).toEqual({ order: ['a1', 'a2'] });
  });
});
