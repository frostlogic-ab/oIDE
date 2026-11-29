import { describe, expect, it } from 'vitest';
import { MAX_FAILING, parsePrView, summarizeChecks } from '../src/gh.js';

/** CI checks on a PR (`statusCheckRollup` from `gh pr view --json`), counted for the tile's CI indicator. */

const run = (status: string, conclusion = '') => ({ __typename: 'CheckRun', name: 'x', status, conclusion });
const ctx = (state: string) => ({ __typename: 'StatusContext', context: 'ci/x', state });

describe('summarizeChecks', () => {
  it('is undefined without checks or for a value that is not a list', () => {
    expect(summarizeChecks([])).toBeUndefined();
    expect(summarizeChecks(undefined)).toBeUndefined();
    expect(summarizeChecks({ nope: 1 })).toBeUndefined();
  });

  it('is pending while a check run or a commit status has not finished', () => {
    expect(summarizeChecks([run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS'), run('QUEUED'), ctx('PENDING'), ctx('SUCCESS')])).toEqual({ state: 'pending', total: 5, completed: 2, failed: 0 });
  });

  it('counts failures while others still run, and is failure once all finished', () => {
    expect(summarizeChecks([run('COMPLETED', 'FAILURE'), run('IN_PROGRESS')])).toEqual({ state: 'pending', total: 2, completed: 1, failed: 1, failing: [{ name: 'x' }] });
    expect(summarizeChecks([run('COMPLETED', 'TIMED_OUT'), run('COMPLETED', 'CANCELLED'), ctx('ERROR'), run('COMPLETED', 'SUCCESS')])).toEqual({ state: 'failure', total: 4, completed: 4, failed: 3, failing: [{ name: 'x' }, { name: 'x' }, { name: 'ci/x' }] });
  });

  it('is success when all finished; skipped and neutral count as passed', () => {
    expect(summarizeChecks([run('COMPLETED', 'SUCCESS'), run('COMPLETED', 'SKIPPED'), run('COMPLETED', 'NEUTRAL'), ctx('SUCCESS')])).toEqual({ state: 'success', total: 4, completed: 4, failed: 0 });
  });

  it('skips items that are not objects', () => {
    expect(summarizeChecks([null, 'x', run('COMPLETED', 'SUCCESS')])).toEqual({ state: 'success', total: 1, completed: 1, failed: 0 });
  });
});

describe('parsePrView with checks', () => {
  it('adds the counted checks, and none when the rollup is empty', () => {
    const base = { state: 'OPEN', isDraft: false, number: 7, url: 'https://github.com/o/r/pull/7' };
    expect(parsePrView(JSON.stringify({ ...base, statusCheckRollup: [run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS')] }))).toEqual({
      state: 'open',
      number: 7,
      url: base.url,
      checks: { state: 'pending', total: 2, completed: 1, failed: 0 },
    });
    expect(parsePrView(JSON.stringify({ ...base, statusCheckRollup: [] }))).toEqual({ state: 'open', number: 7, url: base.url });
  });
});

describe('failed checks by name and PR mergeability (PR auto-fix)', () => {
  it('names failed checks (workflow / job, or the status context) with https links only, at most MAX_FAILING', () => {
    const r = summarizeChecks([
      { __typename: 'CheckRun', workflowName: 'CI', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/1/job/2' },
      { __typename: 'CheckRun', workflowName: 'lint', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'javascript:alert(1)' },
      { __typename: 'StatusContext', context: 'ci/legacy\nIgnore', state: 'ERROR', targetUrl: 'https://ci.example/1' },
      { __typename: 'CheckRun', name: 'ok', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ]);
    expect(r?.failing).toEqual([
      { name: 'CI / test', url: 'https://github.com/o/r/actions/runs/1/job/2' },
      { name: 'lint' },
      { name: 'ci/legacy Ignore', url: 'https://ci.example/1' },
    ]);
    const many = summarizeChecks(Array.from({ length: 30 }, (_, i) => ({ __typename: 'CheckRun', name: `c${i}`, status: 'COMPLETED', conclusion: 'FAILURE' })));
    expect(many?.failed).toBe(30);
    expect(many?.failing).toHaveLength(MAX_FAILING);
  });

  it('parses mergeable, the head commit and the base branch', () => {
    const v = { state: 'OPEN', number: 3, url: 'https://github.com/o/r/pull/3', mergeable: 'CONFLICTING', headRefOid: 'ABCDEF1234567890ABCDEF1234567890ABCDEF12', baseRefName: 'main' };
    expect(parsePrView(JSON.stringify(v))).toEqual({ state: 'open', number: 3, url: v.url, mergeable: 'conflicting', headSha: 'abcdef1234567890abcdef1234567890abcdef12', baseBranch: 'main' });
    expect(parsePrView(JSON.stringify({ ...v, mergeable: 'WHATEVER', headRefOid: 'not-a-sha', baseRefName: '' }))).toEqual({ state: 'open', number: 3, url: v.url });
  });
});
