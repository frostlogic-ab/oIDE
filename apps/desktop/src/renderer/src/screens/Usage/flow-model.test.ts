import { describe, expect, it } from 'vitest';
import { boardFlowLine } from '../../lib/format';
import { chartable, flakyBars, flowDuration, flowTiles, landingRows, leadBars, setupBars, yieldBars } from './model';

const H = 3_600_000;
const none = { outcome: { merged: 0, discarded: 0, closed: 0, open: 0 }, shipped: 0, gated: 0, firstPass: 0, rounds: [0, 0, 0, 0] };

describe('Verified → merged', () => {
  const MIN = 60_000;

  it('says the median, the 90th percentile and what took most, per landing; projects without landings have no row', () => {
    const rows = landingRows({
      ...none,
      weeks: [],
      projects: [
        {
          ...none,
          projectId: 'p1',
          name: 'alpha',
          landings: { totalMs: { median: 18 * MIN, p90: 42 * MIN, n: 2 }, ms: { holding: 6 * MIN, checking: 28 * MIN, merging: 30_000, waiting: 2 * MIN }, holds: { paused: 2 * MIN, main_dirty: 4 * MIN }, checkRuns: 3 },
        },
        { ...none, projectId: 'p2', name: 'beta' },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'alpha',
      time: 'median 18m · 90th percentile 42m · 2 landings',
      mostly: 'Mostly checks: 14m of 18m on average · 1.5 check runs each',
      holds: 'Queue held: main has local changes 2m, paused 1m',
    });
    expect(rows[0]!.parts.map((p) => [p.state, p.value])).toEqual([
      ['waiting', '1m'],
      ['holding', '3m'],
      ['checking', '14m'],
      ['merging', '<1m'],
    ]);
    expect(rows[0]!.parts.reduce((n, p) => n + p.percent, 0)).toBeCloseTo(100);
  });
});

describe('flow', () => {
  it('formats lead and waiting times at a glance', () => {
    expect(flowDuration(45 * 60_000)).toBe('45m');
    expect(flowDuration(5 * H)).toBe('5 h');
    expect(flowDuration(2.25 * H)).toBe('2.3 h');
    expect(flowDuration(30 * H)).toBe('30 h');
    expect(flowDuration(60 * H)).toBe('2.5 d');
    expect(flowDuration(15 * 24 * H)).toBe('15 d');
  });

  it('makes a tile only for numbers with data', () => {
    expect(flowTiles(none)).toEqual([]);
    // Budget per card: the cards that hit their budget in the range.
    const hit = flowTiles({ ...none, budgetHits: 2 }).find((t) => t.id === 'budget');
    expect(hit).toMatchObject({ label: 'Hit their budget', value: '2' });
    expect(hit?.detail).toContain('2 cards');
    expect(flowTiles({ ...none, budgetHits: 1 }).find((t) => t.id === 'budget')?.detail).toContain('1 card ');
    expect(flowTiles({ ...none, gated: 4, firstPass: 3 }).map((t) => [t.id, t.value])).toEqual([['yield', '75%']]);
    const all = flowTiles({
      ...none,
      outcome: { merged: 3, discarded: 1, closed: 1, open: 2 },
      shipped: 3,
      leadMs: { median: 5 * H, p90: 20 * H, n: 3, fromApproval: 3 },
      workingMs: { median: H, p90: 2 * H, n: 3 },
      waitingMs: { median: 3 * H, p90: 9 * H, n: 4 },
      gated: 2,
      firstPass: 1,
      tokensPerMerge: { median: 1_500_000, n: 3 },
    });
    expect(all.map((t) => t.id)).toEqual(['lead', 'working', 'waiting', 'yield', 'tokens', 'outcome']);
    expect(all[0]).toMatchObject({ value: '5 h', detail: 'median, approval to merge · 90th percentile 20 h' });
    expect(all.find((t) => t.id === 'tokens')!.value).toBe('1.5M');
    expect(all.find((t) => t.id === 'outcome')).toMatchObject({ value: '3 merged', detail: '1 discarded · 1 archived · 2 still open, of agents started in this range' });
  });

  it('says where lead time starts: approval, start, or both', () => {
    const lead = (fromApproval: number) => flowTiles({ ...none, shipped: 2, leadMs: { median: H, p90: H, n: 2, fromApproval } })[0]!.detail;
    expect(lead(0)).toMatch(/^median, start to merge/);
    expect(lead(1)).toMatch(/^median, approval or start to merge/);
    expect(lead(2)).toMatch(/^median, approval to merge/);
  });

  it('weekly bars mark weeks without data as missing', () => {
    const weeks = [
      { start: '2026-11-02', merged: 1, leadMs: 2 * H, gated: 4, firstPass: 3 },
      { start: '2026-11-09', merged: 0, gated: 0, firstPass: 0 },
    ];
    expect(leadBars(weeks).map((b) => [b.value, !!b.missing])).toEqual([
      [2 * H, false],
      [0, true],
    ]);
    expect(yieldBars(weeks).map((b) => [b.value, !!b.missing])).toEqual([
      [75, false],
      [0, true],
    ]);
    expect(chartable(leadBars(weeks))).toBe(true);
    expect(chartable(leadBars(weeks.slice(1)))).toBe(false);
    expect(chartable(leadBars([weeks[1]!, weeks[1]!]))).toBe(false);
  });

  it('the board line says what shipped and how long it took, or nothing', () => {
    expect(boardFlowLine({ shipped: 0 })).toBeUndefined();
    expect(boardFlowLine({ shipped: 14, medianLeadMs: 5 * H, leadFrom: 'approval' })).toBe('Last 30 days: 14 shipped · median 5 h from approval to merge');
    expect(boardFlowLine({ shipped: 2, medianLeadMs: 90 * 60_000, leadFrom: 'start' })).toBe('Last 30 days: 2 shipped · median 1.5 h from start to merge');
    expect(boardFlowLine({ shipped: 3, medianLeadMs: 2 * H, leadFrom: 'mixed' })).toBe('Last 30 days: 3 shipped · median 2 h from approval or start to merge');
    expect(boardFlowLine({ shipped: 1 })).toBe('Last 30 days: 1 shipped');
  });
});

describe('flaky checks per week', () => {
  it('counts each week; a week without gate ends or flaky checks has no data', () => {
    const weeks = [
      { start: '2026-11-02', merged: 1, gated: 2, firstPass: 1, flaky: 1 },
      { start: '2026-11-09', merged: 0, gated: 3, firstPass: 3 },
      { start: '2026-11-16', merged: 0, gated: 0, firstPass: 0 },
    ];
    expect(flakyBars(weeks).map((b) => [b.value, !!b.missing])).toEqual([
      [1, false],
      [0, false],
      [0, true],
    ]);
    expect(chartable(flakyBars(weeks))).toBe(true);
  });
});

describe('setup time per week', () => {
  it('sums the setups of each week; a week without one has no data', () => {
    const weeks = [
      { start: '2026-11-02', merged: 1, gated: 2, firstPass: 1, setup: { n: 2, medianMs: 5 * 60_000, totalMs: 10 * 60_000 } },
      { start: '2026-11-09', merged: 0, gated: 3, firstPass: 3 },
    ];
    expect(setupBars(weeks).map((b) => [b.value, !!b.missing])).toEqual([
      [10 * 60_000, false],
      [0, true],
    ]);
    expect(chartable(setupBars(weeks))).toBe(true);
    expect(chartable(setupBars([weeks[1]!, weeks[1]!]))).toBe(false);
  });
});
