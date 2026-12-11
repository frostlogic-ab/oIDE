import { describe, expect, it } from 'vitest';
import type { ChecksRun } from './agent.js';
import { gateBatchCardLine, gateBatchKey, gateBatchResult, gateBatchResultText, gateBatchStatusLine, gateBatchStepText, isGateBatchCardLine } from './gate-batch.js';

const row = (status: ChecksRun['checks'][number]['status']) => ({ id: 't', name: 'Test', status });
const run = (o: Partial<ChecksRun>): ChecksRun => ({ state: 'done', trigger: 'submit', startedAt: 1, checks: [row('passed')], ...o });
const batch = { id: 'b2', size: 2, members: ['a', 'b'], sha: 'abc' };
const failedBatch = { id: 'b1', members: ['a', 'b', 'c'], sha: 'def', culprits: ['c'] };
const titleOf = (id: string) => ({ c: 'Add\nsearch' })[id];

describe('gate batch words (ADR 0050)', () => {
  it('the step: together, waiting for more, finding; nothing for other runs', () => {
    expect(gateBatchStepText(run({ state: 'running', together: ['a', 'b'] }))).toBe('together with 1 other');
    const held = (ms: number) => gateBatchStepText(run({ state: 'queued', waiting: 'batch', waitingUntil: 1000 + ms }), 1000);
    expect([held(100_000), held(30_000), held(0)]).toEqual(['waiting up to 2 min for more submissions', 'waiting up to 30 s for more submissions', 'waiting for more submissions']);
    expect(gateBatchStepText(run({ state: 'queued', waiting: 'machine', failedBatch }))).toBe('finding which change failed');
    // The person has to act first: that wins.
    expect(gateBatchStepText(run({ state: 'queued', waiting: 'accept', failedBatch }))).toBeUndefined();
    for (const r of [undefined, run({ batch }), run({ state: 'queued', waiting: 'machine' }), run({ state: 'running' })]) expect(gateBatchStepText(r)).toBeUndefined();
  });

  it('the result: together, cleared, failed and whose failure it is; a batch run that failed pins nobody', () => {
    const text = (r: ChecksRun) => {
      const o = gateBatchResult(r, 'a');
      return o && [gateBatchResultText(o, titleOf), gateBatchCardLine(o, titleOf)];
    };
    expect(text(run({ batch }))).toEqual(['Passed together with 1 other', 'Checks passed together with 1 other']);
    expect(text(run({ batch, failedBatch }))).toEqual(["Passed with 1 other; the failure was Add search's", "Checks passed with 1 other, after the batch it was in failed; the failure was Add search's"]);
    expect(text(run({ failedBatch: { ...failedBatch, culprits: [] } }))).toEqual(['Passed when checked on its own', 'Checks passed on this work alone, after the batch it was in failed']);
    expect(text(run({ failedBatch: { ...failedBatch, culprits: ['b', 'c'] } }))![0]).toBe("Passed when checked on its own; the failures were another agent's and Add search's");
    const failed = (failure?: 'own' | 'main' | 'unknown') => run({ checks: [row('failed')], failedBatch: { ...failedBatch, ...(failure ? { failure } : {}) } });
    const line = 'Checks failed on this work alone, after the batch it was in failed';
    expect(text(failed('own'))).toEqual(['Failed when checked on its own', `${line}; the failure is its own`]);
    expect(text(failed('main'))).toEqual(['Failed when checked on its own, and main fails too', `${line}; main fails them too, so the failure is main's`]);
    expect(text(failed('unknown'))).toEqual(['Failed when checked on its own', line]);
    // The gate has not compared with main yet: no line for the card.
    expect(text(failed())).toEqual(['Failed when checked on its own', undefined]);
    for (const r of [run({}), run({ checks: [row('failed')] }), run({ checks: [row('failed')], batch, failedBatch }), run({ checks: [row('failed')], failedBatch, environment: 'slow' }), run({ state: 'cancelled', batch })]) expect(text(r)).toBeUndefined();
    for (const r of [run({ batch }), run({ batch, failedBatch }), run({ failedBatch }), failed('own'), failed('main'), failed('unknown')]) expect(isGateBatchCardLine(text(r)![1]!)).toBe(true);
    expect(isGateBatchCardLine('Checks did not run: merge main')).toBe(false);
    expect([gateBatchKey(run({ batch, failedBatch })), gateBatchKey(run({ batch })), gateBatchKey(run({}))]).toEqual(['b1', 'b2', undefined]);
  });

  it('the status bar line counts members and waiting runs, only while a batch runs', () => {
    const on = (...together: string[]) => together.map(() => run({ state: 'running', together }));
    const q = run({ state: 'queued' });
    expect(gateBatchStatusLine([...on('a', 'b', 'c'), q, q, undefined])).toBe('Checks · 3 together · 2 waiting');
    expect(gateBatchStatusLine([...on('a', 'b', 'c'), ...on('d', 'e')])).toBe('Checks · 5 together in 2 batches');
    expect(gateBatchStatusLine([q, run({ state: 'running' }), run({ batch })])).toBeUndefined();
  });
});
