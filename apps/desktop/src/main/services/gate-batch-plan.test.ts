import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HOLD_MAX_MS, batchSizeFor, holdBoundMs, memberFailureRate, planGateBatch, type GateBatchPlanInput, type GateCheckOutcome, type WaitingGateRun } from './gate-batch-plan.js';

const T0 = 1_800_000_000_000;
const MIN = 60_000;

const run = (agentId: string, ageMs: number, extra: Partial<WaitingGateRun> = {}): WaitingGateRun => ({ agentId, listHash: 'h1', base: 'main', submittedAt: T0 - ageMs, ...extra });
const passes = (n: number, size = 4): GateCheckOutcome[] => Array.from({ length: n }, () => ({ size, failed: false }));
const outcomes = (failed: number, total: number, size: number): GateCheckOutcome[] => Array.from({ length: total }, (_, i) => ({ size, failed: i < failed }));

const input = (over: Partial<GateBatchPlanInput>): GateBatchPlanInput => ({
  waiting: [],
  buildersWorking: 0,
  cardsEligible: 0,
  agentSlots: 3,
  freeSlots: 1,
  typicalRunMs: 20 * MIN,
  recent: passes(20),
  cap: 6,
  now: T0,
  ...over,
});

describe('planGateBatch (ADR 0050)', () => {
  it('one waiting submission with nothing coming starts alone at once', () => {
    expect(planGateBatch(input({ waiting: [run('a', 0)] }))).toEqual({ alone: 'a' });
  });

  it('four waiting with a 0 % failure rate take all four, oldest first', () => {
    const waiting = [run('c', 1 * MIN), run('a', 3 * MIN), run('d', 0), run('b', 2 * MIN)];
    expect(planGateBatch(input({ waiting, recent: passes(20) }))).toEqual({ take: ['a', 'b', 'c', 'd'] });
    // With no history yet the cap applies too.
    expect(planGateBatch(input({ waiting, recent: [] }))).toEqual({ take: ['a', 'b', 'c', 'd'] });
  });

  it('a higher failure rate shrinks the batch, and a high one turns it off', () => {
    const waiting = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => run(id, (10 - i) * MIN));
    expect(planGateBatch(input({ waiting, recent: passes(20, 6) }))).toEqual({ take: ['a', 'b', 'c', 'd', 'e', 'f'] });
    // 6 of 20 batches of 6 failed: about 6 % per member, batches of 4.
    expect(planGateBatch(input({ waiting, recent: outcomes(6, 20, 6) }))).toEqual({ take: ['a', 'b', 'c', 'd'] });
    // 8 of 20 batches of 4 failed: about 12 % per member, batches of 3.
    expect(planGateBatch(input({ waiting, recent: outcomes(8, 20, 4) }))).toEqual({ take: ['a', 'b', 'c'] });
    // 6 of 20 runs alone failed: 30 % per member, no batches.
    expect(planGateBatch(input({ waiting, recent: outcomes(6, 20, 1) }))).toEqual({ alone: 'a' });
  });

  it('reads the member failure rate from outcomes of any size, the last 20 only', () => {
    expect(memberFailureRate(passes(2))).toBeUndefined();
    expect(memberFailureRate(passes(20))).toBe(0);
    expect(memberFailureRate(outcomes(5, 20, 1))).toBeCloseTo(0.25);
    // A batch of 4 fails 1 - 0.9^4 of the time when each member fails 10 % of the time.
    expect(memberFailureRate(outcomes(7, 20, 4))).toBeCloseTo(1 - Math.pow(13 / 20, 1 / 4));
    // Old failures beyond the last 20 no longer count.
    expect(memberFailureRate([...outcomes(10, 10, 1), ...passes(20)])).toBe(0);
    expect(batchSizeFor(undefined, 6)).toBe(6);
    expect([0, 0.029, 0.03, 0.099, 0.1, 0.199, 0.2, 0.9].map((r) => batchSizeFor(r, 6))).toEqual([6, 6, 4, 4, 3, 3, 1, 1]);
  });

  it('different list hashes never go together', () => {
    const waiting = [run('a', 5 * MIN), run('b', 4 * MIN, { listHash: 'h2' }), run('c', 3 * MIN), run('d', 2 * MIN, { listHash: 'h2' })];
    expect(planGateBatch(input({ waiting }))).toEqual({ take: ['a', 'c'] });
    // The oldest run picks the group.
    expect(planGateBatch(input({ waiting: waiting.filter((w) => w.agentId !== 'a') }))).toEqual({ take: ['b', 'd'] });
    // Alone in its hash, with nothing coming: it starts alone.
    expect(planGateBatch(input({ waiting: [run('a', 5 * MIN), run('b', 4 * MIN, { listHash: 'h2' })] }))).toEqual({ alone: 'a' });
  });

  it('different bases never go together', () => {
    const waiting = [run('a', 5 * MIN), run('b', 4 * MIN, { base: 'release' }), run('c', 3 * MIN), run('d', 2 * MIN, { base: 'release' })];
    expect(planGateBatch(input({ waiting }))).toEqual({ take: ['a', 'c'] });
  });

  it('holds a free slot only while builders work or cards are eligible', () => {
    const waiting = [run('a', 1 * MIN), run('b', 0)];
    expect(planGateBatch(input({ waiting }))).toEqual({ take: ['a', 'b'] });
    const bound = holdBoundMs(20 * MIN);
    expect(planGateBatch(input({ waiting, buildersWorking: 1 }))).toEqual({ waitUntil: T0 - 1 * MIN + bound, more: 1 });
    expect(planGateBatch(input({ waiting, cardsEligible: 2 }))).toEqual({ waitUntil: T0 - 1 * MIN + bound, more: 2 });
    expect(planGateBatch(input({ waiting: [run('a', 0)], buildersWorking: 1 }))).toEqual({ waitUntil: T0 + bound, more: 1 });
    // It waits for no more than the batch has room for.
    expect(planGateBatch(input({ waiting, buildersWorking: 9, cap: 4 }))).toMatchObject({ more: 2 });
  });

  it('counts a card only while an agent slot is left for it', () => {
    const waiting = [run('a', 0), run('b', 0)];
    expect(planGateBatch(input({ waiting, cardsEligible: 3, agentSlots: 0 }))).toEqual({ take: ['a', 'b'] });
    expect(planGateBatch(input({ waiting, cardsEligible: 3, agentSlots: 1 }))).toMatchObject({ more: 1 });
    expect(planGateBatch(input({ waiting, cardsEligible: 3, agentSlots: 0, buildersWorking: 2 }))).toMatchObject({ more: 2 });
  });

  it('never holds longer than min(typical run / 4, 3 min) after the oldest submission', () => {
    expect(holdBoundMs(4 * MIN)).toBe(1 * MIN);
    expect(holdBoundMs(60 * MIN)).toBe(HOLD_MAX_MS);
    expect(holdBoundMs(undefined)).toBe(HOLD_MAX_MS);
    // Typical run of 8 min: the bound is 2 min.
    const waiting = [run('a', 2 * MIN - 1), run('b', 0)];
    expect(planGateBatch(input({ waiting, buildersWorking: 3, typicalRunMs: 8 * MIN }))).toEqual({ waitUntil: T0 + 1, more: 3 });
    // The oldest waited the whole bound: no more holding.
    expect(planGateBatch(input({ waiting, buildersWorking: 3, typicalRunMs: 8 * MIN, now: T0 + 1 }))).toEqual({ take: ['a', 'b'] });
    expect(planGateBatch(input({ waiting: [run('a', 3 * MIN)], cardsEligible: 5, typicalRunMs: 60 * MIN }))).toEqual({ alone: 'a' });
    // Long runs still hold at most 3 min.
    expect(planGateBatch(input({ waiting: [run('a', 0)], cardsEligible: 1, typicalRunMs: 60 * MIN }))).toEqual({ waitUntil: T0 + HOLD_MAX_MS, more: 1 });
  });

  it('respects the cap, and 1 turns batching off', () => {
    const waiting = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id, i) => run(id, (10 - i) * MIN));
    expect(planGateBatch(input({ waiting, cap: 6 }))).toEqual({ take: ['a', 'b', 'c', 'd', 'e', 'f'] });
    expect(planGateBatch(input({ waiting, cap: 2 }))).toEqual({ take: ['a', 'b'] });
    expect(planGateBatch(input({ waiting, cap: 1, buildersWorking: 4 }))).toEqual({ alone: 'a' });
    // A cap under the failure rate's size wins.
    expect(planGateBatch(input({ waiting, cap: 3, recent: passes(20) }))).toEqual({ take: ['a', 'b', 'c'] });
  });

  it('never batches fixers of main, work that needs a person, or work that conflicted', () => {
    const fixer = run('fix', 0, { neverBatch: 'fixes-main' });
    expect(planGateBatch(input({ waiting: [run('a', 5 * MIN), run('b', 4 * MIN), fixer] }))).toEqual({ alone: 'fix' });
    const person = run('p', 9 * MIN, { neverBatch: 'needs-person' });
    expect(planGateBatch(input({ waiting: [person, run('a', 5 * MIN), run('b', 4 * MIN)] }))).toEqual({ alone: 'p' });
    const conflicted = run('c', 4 * MIN, { neverBatch: 'conflicts' });
    expect(planGateBatch(input({ waiting: [run('a', 5 * MIN), conflicted, run('b', 3 * MIN)] }))).toEqual({ take: ['a', 'b'] });
  });

  it('is idle with nothing waiting or no free slot', () => {
    expect(planGateBatch(input({ waiting: [] }))).toEqual({ idle: true });
    expect(planGateBatch(input({ waiting: [run('a', 0), run('b', 0)], freeSlots: 0 }))).toEqual({ idle: true });
  });

  it('does no I/O: no fs, git, child processes, timers or clock', () => {
    const src = readFileSync(new URL('./gate-batch-plan.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/^import /m);
    expect(src).not.toMatch(/setTimeout|setInterval|Date\.now|new Date|performance\.now|process\./);
  });
});
