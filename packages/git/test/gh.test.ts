import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GhCli, ISSUE_LIST_MAX, MAX_FAILING, parseIssueList, parsePrView, parseRepoUrl, summarizeChecks } from '../src/gh.js';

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

describe('issues through the user gh (kanban-boards.md › Sources)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-fake-gh-'));
  const scenarioFile = join(dir, 'scenario.json');
  const fakeGh = fileURLToPath(new URL('./fixtures/fake-gh.mjs', import.meta.url));
  const gh = (scenario: object) => {
    writeFileSync(scenarioFile, JSON.stringify(scenario));
    rmSync(`${scenarioFile}.log`, { force: true });
    process.env.FAKE_GH_SCENARIO = scenarioFile;
    return new GhCli({ ghBinary: process.execPath, ghArgs: [fakeGh] });
  };
  const calls = () => (existsSync(`${scenarioFile}.log`) ? readFileSync(`${scenarioFile}.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]) : []);
  const issue = (n: number, extra: object = {}) => ({ number: n, title: `Issue ${n}`, body: `Body ${n}`, url: `https://github.com/o/r/issues/${n}`, author: { login: 'octo' }, updatedAt: '2026-11-30T10:00:00Z', ...extra });

  it('issueList asks for open issues with the label (never read as a flag) and parses them', async () => {
    const cli = gh({ open: [issue(1), issue(2, { body: null, author: null })] });
    const r = await cli.issueList(dir, { label: '-x oide', limit: 500 });
    expect(r.issues).toEqual([
      { number: 1, title: 'Issue 1', body: 'Body 1', url: 'https://github.com/o/r/issues/1', author: 'octo', updatedAt: '2026-11-30T10:00:00Z' },
      { number: 2, title: 'Issue 2', body: '', url: 'https://github.com/o/r/issues/2', updatedAt: '2026-11-30T10:00:00Z' },
    ]);
    const list = calls().find((a) => a[0] === 'issue')!;
    expect(list).toEqual(['issue', 'list', '--state', 'open', '--label=-x oide', '--json', 'number,title,body,url,author,updatedAt', '--limit', String(ISSUE_LIST_MAX)]);
  });

  it('issueList asks for closed issues when told, and skips rows it cannot read', async () => {
    const cli = gh({ closed: [issue(3), { number: 'x' }, issue(4, { url: 'javascript:alert(1)' }), issue(5, { url: 'https://github.com/o/r/pull/5' }), issue(6, { author: { login: 'evil<script>' } })] });
    const r = await cli.issueList(dir, { label: 'oide', state: 'closed', limit: 10 });
    expect(r.issues?.map((i) => i.number)).toEqual([3, 6]);
    expect(r.issues?.[1]?.author).toBeUndefined();
    expect(calls().find((a) => a[0] === 'issue')).toEqual(['issue', 'list', '--state', 'closed', '--label=oide', '--json', 'number,title,url,updatedAt', '--limit', '10', '--search', 'sort:updated-desc']);
  });

  it('reports gh errors and a signed-out gh', async () => {
    expect(await gh({ fail: 'HTTP 502: Bad gateway' }).issueList(dir, { label: 'oide' })).toEqual({ error: 'HTTP 502: Bad gateway' });
    expect(await gh({ open: 'not json' }).issueList(dir, { label: 'oide' })).toEqual({ error: expect.stringMatching(/could not read/) });
    expect(await gh({ auth: false }).issueList(dir, { label: 'oide' })).toEqual({ unavailable: true });
  });

  it('issueView reads one issue by its link, with its state', async () => {
    const cli = gh({ view: issue(7, { state: 'CLOSED' }) });
    expect((await cli.issueView(dir, 'https://github.com/o/r/issues/7')).issue).toMatchObject({ number: 7, state: 'closed' });
    expect(await cli.issueView(dir, 'https://evil.example/x')).toEqual({ error: 'Not a GitHub issue link' });
    expect(calls().filter((a) => a[0] === 'issue')).toEqual([['issue', 'view', 'https://github.com/o/r/issues/7', '--json', 'number,title,body,url,author,updatedAt,state']]);
  });

  it('repoView names the repository gh opens pull requests in', async () => {
    expect(await gh({ repo: 'https://github.com/Owner/Repo' }).repoView(dir)).toEqual({ host: 'github.com', owner: 'Owner', repo: 'Repo' });
    expect(await gh({}).repoView(dir)).toBeUndefined();
  });
});

describe('parseIssueList and parseRepoUrl', () => {
  it('returns undefined for something that is not a JSON list', () => {
    expect(parseIssueList('{}')).toBeUndefined();
    expect(parseIssueList('nope')).toBeUndefined();
    expect(parseIssueList('[]')).toEqual([]);
  });
  it('parses repository URLs with or without .git', () => {
    expect(parseRepoUrl('https://ghe.example.com/a/b.git')).toEqual({ host: 'ghe.example.com', owner: 'a', repo: 'b' });
    expect(parseRepoUrl('git@github.com:a/b.git')).toBeUndefined();
  });
});
