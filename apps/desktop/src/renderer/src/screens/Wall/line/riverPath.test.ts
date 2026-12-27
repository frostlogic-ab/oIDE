import { describe, expect, it } from 'vitest';
import type { LineStep } from '../../../lib/line';
import { RIVER_HEIGHT, riverBody, riverLayer } from './riverPath';

const counts = (patch: Partial<Record<LineStep, number>> = {}): Record<LineStep, number> => ({ queued: 0, working: 0, checking: 0, ready: 0, landed: 0, ...patch });
const numbers = (d: string) => d.match(/-?\d+(\.\d+)?/g)!.map(Number);
const ys = (d: string) => numbers(d).filter((_, i) => i % 2 === 1);
const commands = (d: string) => d.replace(/[^A-Z]/g, '');
/** How thick the body is at its thickest. */
const thick = (d: string) => Math.max(...ys(d)) - Math.min(...ys(d));

const CASES: Array<[string, Record<LineStep, number>]> = [
  ['0 agents', counts()],
  ['1 agent', counts({ working: 1 })],
  ['36 in one step', counts({ working: 36 })],
  ['more than 36 in one step', counts({ working: 80, queued: 3, landed: 12 })],
];

describe('riverBody', () => {
  it.each(CASES)('%s: a closed path from edge to edge, inside the box, with no NaN', (_, c) => {
    const d = riverBody(c);
    expect(d).not.toMatch(/NaN|Infinity|undefined/);
    expect(d).toMatch(/^M0 .*Z$/);
    expect(numbers(d)).toContain(1000);
    expect(Math.min(...ys(d))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ys(d))).toBeLessThanOrEqual(RIVER_HEIGHT);
  });

  it('grows with the agents, from a thin stream of 3 to 100 at 36 agents', () => {
    const at = (working: number) => thick(riverBody(counts({ working })));
    expect([0, 1, 18, 36, 80].map(at)).toEqual([3, 3, 50, 100, 100]);
  });

  it('keeps the same commands for every shape, so one can ease into another', () => {
    expect(new Set(CASES.map(([, c]) => commands(riverBody(c)))).size).toBe(1);
    expect(new Set([riverLayer(0, 0), riverLayer(0, 9), riverLayer(4, 9), riverLayer(50, 80)].map(commands)).size).toBe(1);
  });
});

describe('riverLayer', () => {
  it.each([
    [0, 0],
    [0, 5],
    [1, 1],
    [3, 14],
    [40, 80],
    [80, 80],
  ])('%i of %i agents: its share of the body, rising from the lower edge, with no NaN', (agents, working) => {
    const d = riverLayer(agents, working);
    const body = thick(riverBody(counts({ working })));
    expect(d).not.toMatch(/NaN|Infinity/);
    expect(thick(d)).toBeCloseTo(working ? (body * agents) / working : 0, 0);
    expect(Math.max(...ys(d))).toBeCloseTo(RIVER_HEIGHT / 2 + body / 2, 1);
  });
});
