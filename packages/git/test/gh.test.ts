import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GH_UNAVAILABLE_TTL_MS, GhCli, ISSUE_LIST_MAX, RUN_LOG_MAX, cleanLog, MAX_FAILING, MERGE_METHODS, actionsJobIds, parseAutoMerge, parseBranchRulesets, parseIssueList, parsePrView, parseProtection, parseRepoUrl, parseRunJobs, sortCiFailures, summarizeChecks, type RunJob } from '../src/gh.js';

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

describe('available', () => {
  function signIn(signedIn: boolean) {
    const s = { signedIn, now: 1000, asked: 0 };
    const gh = new GhCli({
      now: () => s.now,
      run: async (args) => {
        if (args[0] === 'auth') s.asked++;
        return { stdout: '', stderr: '', code: args[0] === 'auth' && !s.signedIn ? 1 : 0 };
      },
    });
    return { s, gh };
  }

  it('asks again after a while when signed out, so a sign-in is noticed without a restart', async () => {
    const { s, gh } = signIn(false);
    expect(await gh.available()).toBe(false);
    s.signedIn = true;
    s.now += GH_UNAVAILABLE_TTL_MS - 1;
    expect(await gh.available()).toBe(false);
    expect(s.asked).toBe(1);
    s.now += 1;
    expect(await gh.available()).toBe(true);
    expect(s.asked).toBe(2);
  });

  it('keeps a yes, and shares one question between callers', async () => {
    const { s, gh } = signIn(true);
    expect(await Promise.all([gh.available(), gh.available()])).toEqual([true, true]);
    s.now += GH_UNAVAILABLE_TTL_MS * 100;
    expect(await gh.available()).toBe(true);
    expect(s.asked).toBe(1);
  });

  it('refresh() asks again at once', async () => {
    const { s, gh } = signIn(false);
    expect(await gh.available()).toBe(false);
    s.signedIn = true;
    gh.refresh();
    expect(await gh.available()).toBe(true);
  });

  it('refresh() keeps a yes: gh auth status also fails when offline', async () => {
    const { s, gh } = signIn(true);
    expect(await gh.available()).toBe(true);
    s.signedIn = false;
    gh.refresh();
    expect(await gh.available()).toBe(true);
    expect(s.asked).toBe(1);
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

describe('auto-merge through the forge (gh pr merge --auto)', () => {
  /** A GhCli over a fake gh: records each call, answers from `answer`. */
  function fake(answer: (args: string[]) => { stdout?: string; stderr?: string; code?: number } = () => ({})) {
    const calls: string[][] = [];
    const gh = new GhCli({
      run: async (args) => {
        calls.push(args);
        if (args[0] === '--version' || args[0] === 'auth') return { stdout: '', stderr: '', code: 0 };
        const a = answer(args);
        return { stdout: a.stdout ?? '', stderr: a.stderr ?? '', code: a.code ?? 0 };
      },
    });
    const own = () => calls.filter((c) => c[0] !== '--version' && c[0] !== 'auth');
    return { gh, own };
  }

  it('prMerge always passes --auto, the method and the head it was checked on; prAutoMergeOff passes --disable-auto', async () => {
    const t = fake();
    const headSha = 'a'.repeat(40);
    for (const method of MERGE_METHODS) expect(await t.gh.prMerge('/r', 12, { method, headSha })).toBe(true);
    expect(await t.gh.prAutoMergeOff('/r', 12)).toBe(true);
    expect(t.own()).toEqual([
      ['pr', 'merge', '12', '--auto', '--squash', '--match-head-commit', headSha],
      ['pr', 'merge', '12', '--auto', '--merge', '--match-head-commit', headSha],
      ['pr', 'merge', '12', '--auto', '--rebase', '--match-head-commit', headSha],
      ['pr', 'merge', '12', '--disable-auto'],
    ]);
  });

  it("refuses a bad number or method before running gh, and throws with gh's message on failure", async () => {
    const t = fake(() => ({ code: 1, stderr: 'GraphQL: Auto merge is not allowed for this repository' }));
    const headSha = 'a'.repeat(40);
    await expect(t.gh.prMerge('/r', 0, { method: 'squash', headSha })).rejects.toThrow(/not a pull request number/);
    await expect(t.gh.prMerge('/r', 3, { method: 'fast-forward' as never, headSha })).rejects.toThrow(/unknown merge method/);
    await expect(t.gh.prMerge('/r', 3, { method: 'squash', headSha: '--admin' })).rejects.toThrow(/not a head commit/);
    expect(t.own()).toEqual([]);
    await expect(t.gh.prMerge('/r', 3, { method: 'squash', headSha })).rejects.toThrow(/Auto merge is not allowed/);
    await expect(t.gh.prAutoMergeOff('/r', 3)).rejects.toThrow(/disable-auto failed/);
  });

  it('prLookup asks for autoMergeRequest and parses it; null means off', async () => {
    const base = { state: 'OPEN', number: 4, url: 'https://github.com/o/r/pull/4' };
    const on = fake(() => ({ stdout: JSON.stringify({ ...base, autoMergeRequest: { mergeMethod: 'SQUASH', enabledAt: '2026-12-01T00:00:00Z' } }) }));
    expect((await on.gh.prLookup('/r', 'b')).pr?.autoMerge).toEqual({ on: true, method: 'squash' });
    expect(on.own()[0]?.at(-1)).toContain('autoMergeRequest');
    const off = fake(() => ({ stdout: JSON.stringify({ ...base, autoMergeRequest: null }) }));
    expect((await off.gh.prLookup('/r', 'b')).pr?.autoMerge).toEqual({ on: false });
  });

  it('an older gh that rejects autoMergeRequest keeps the other fields; auto-merge is then unknown', async () => {
    const base = { state: 'OPEN', number: 4, url: 'https://github.com/o/r/pull/4', headRefOid: 'a'.repeat(40) };
    const t = fake((args) => (args.at(-1)!.includes('autoMergeRequest') ? { code: 1, stderr: 'Unknown JSON field: "autoMergeRequest"' } : { stdout: JSON.stringify(base) }));
    const pr = (await t.gh.prLookup('/r', 'b')).pr;
    expect(pr).toMatchObject({ headSha: 'a'.repeat(40) });
    expect(pr?.autoMerge).toBeUndefined();
    expect(t.own().at(-1)?.at(-1)).toContain('headRefOid');
    // Remembered: the next lookup does not ask for it again.
    await t.gh.prLookup('/r', 'b');
    expect(t.own()).toHaveLength(3);
  });

  it('a gh too old for the CI fields still reports the head commit (it tells a reused branch name apart)', async () => {
    const base = { state: 'MERGED', number: 4, url: 'https://github.com/o/r/pull/4', headRefOid: 'b'.repeat(40) };
    const t = fake((args) => (/statusCheckRollup/.test(args.at(-1)!) ? { code: 1, stderr: 'Unknown JSON field: "statusCheckRollup"' } : { stdout: JSON.stringify(base) }));
    expect((await t.gh.prLookup('/r', 'b')).pr).toMatchObject({ state: 'merged', headSha: 'b'.repeat(40) });
    expect(t.own().at(-1)?.at(-1)).toBe('state,number,url,isDraft,mergeCommit,headRefOid');
    // Older still: no headRefOid either, so the basics only (no head commit: finished PRs found by name are not trusted).
    const old = fake((args) => (/statusCheckRollup|headRefOid/.test(args.at(-1)!) ? { code: 1, stderr: 'Unknown JSON field: "headRefOid"' } : { stdout: JSON.stringify({ ...base, headRefOid: undefined }) }));
    const pr = (await old.gh.prLookup('/r', 'b')).pr;
    expect(pr).toMatchObject({ state: 'merged' });
    expect(pr?.headSha).toBeUndefined();
    expect(old.own().at(-1)?.at(-1)).toBe('state,number,url,isDraft,mergeCommit');
    await old.gh.prLookup('/r', 'b');
    expect(old.own().at(-1)?.at(-1)).toBe('state,number,url,isDraft,mergeCommit');
  });

  it('parseAutoMerge: unknown methods are dropped, anything but an object is off', () => {
    expect(parseAutoMerge({ mergeMethod: 'REBASE' })).toEqual({ on: true, method: 'rebase' });
    expect(parseAutoMerge({ mergeMethod: 'OCTOPUS' })).toEqual({ on: true });
    expect(parseAutoMerge(null)).toEqual({ on: false });
    expect(parseAutoMerge('yes')).toEqual({ on: false });
  });
});

describe('branchRules (the guard for unprotected branches)', () => {
  type Answer = { stdout?: string; stderr?: string; code?: number };
  function rules(protection: Answer, rulesets: Answer, branch: Answer = { code: 1, stderr: 'HTTP 404' }) {
    const calls: string[][] = [];
    const gh = new GhCli({
      run: async (args) => {
        calls.push(args);
        if (args[0] !== 'api') return { stdout: '', stderr: '', code: 0 };
        const path = args.at(-1)!;
        const a = path.includes('/protection') ? protection : path.includes('/rules/') ? rulesets : branch;
        return { stdout: a.stdout ?? '', stderr: a.stderr ?? '', code: a.code ?? 0 };
      },
    });
    return { gh, calls };
  }
  const NOT_PROTECTED = { code: 1, stderr: 'gh: Branch not protected (HTTP 404)' };
  const NO_RIGHTS = { code: 1, stderr: 'gh: Not Found (HTTP 404)' };

  it('classic protection with required checks or reviews: protected', async () => {
    const t = rules({ stdout: JSON.stringify({ required_status_checks: { contexts: ['ci'], checks: [{ context: 'ci' }, { context: 'lint' }] } }) }, { stdout: '[]' });
    expect(await t.gh.branchRules('/r', 'main')).toEqual({ state: 'protected', requiredChecks: 2, requiredReviews: 0 });
    const reviews = rules({ stdout: JSON.stringify({ required_pull_request_reviews: { required_approving_review_count: 1 } }) }, { stdout: '[]' });
    expect(await reviews.gh.branchRules('/r', 'main')).toEqual({ state: 'protected', requiredChecks: 0, requiredReviews: 1 });
  });

  it('a ruleset is enough even when classic protection cannot be read (no admin rights)', async () => {
    const t = rules(NO_RIGHTS, { stdout: JSON.stringify([{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'build' }] } }, { type: 'deletion' }]) });
    expect(await t.gh.branchRules('/r', 'release/1.x')).toEqual({ state: 'protected', requiredChecks: 1, requiredReviews: 0 });
    expect(t.calls.filter((c) => c[0] === 'api').map((c) => c.at(-1))).toEqual([
      'repos/{owner}/{repo}/branches/release/1.x/protection',
      'repos/{owner}/{repo}/branches/release/1.x',
      'repos/{owner}/{repo}/rules/branches/release/1.x?per_page=100',
    ]);
  });

  it('without admin rights, the branch itself tells whether it is protected and its required checks', async () => {
    const withChecks = rules(NO_RIGHTS, { stdout: '[]' }, { stdout: JSON.stringify({ name: 'main', protected: true, protection: { enabled: true, required_status_checks: { contexts: ['ci'], checks: [{ context: 'ci' }] } } }) });
    expect(await withChecks.gh.branchRules('/r', 'main')).toEqual({ state: 'protected', requiredChecks: 1, requiredReviews: 0 });
    const open = rules(NO_RIGHTS, { stdout: '[]' }, { stdout: JSON.stringify({ name: 'main', protected: false }) });
    expect(await open.gh.branchRules('/r', 'main')).toEqual({ state: 'unprotected', requiredChecks: 0, requiredReviews: 0 });
    // Protected without required checks: its review rules cannot be read, so it stays unknown.
    const reviewsOnly = rules(NO_RIGHTS, { stdout: '[]' }, { stdout: JSON.stringify({ name: 'main', protected: true, protection: { enabled: true, required_status_checks: { contexts: [], checks: [] } } }) });
    expect((await reviewsOnly.gh.branchRules('/r', 'main')).state).toBe('unknown');
  });

  it('nothing required on either side: unprotected (GitHub would merge at once)', async () => {
    const t = rules(NOT_PROTECTED, { stdout: '[]' });
    expect(await t.gh.branchRules('/r', 'main')).toEqual({ state: 'unprotected', requiredChecks: 0, requiredReviews: 0 });
    // A review rule that asks for zero approvals requires nothing either.
    const zero = rules(
      { stdout: JSON.stringify({ required_pull_request_reviews: { required_approving_review_count: 0 }, required_status_checks: null }) },
      { stdout: JSON.stringify([{ type: 'pull_request', parameters: { required_approving_review_count: 0 } }]) },
    );
    expect((await zero.gh.branchRules('/r', 'main')).state).toBe('unprotected');
  });

  it('rules that cannot be read, and nothing found: unknown, with the reason', async () => {
    const t = rules(NO_RIGHTS, { stdout: '[]' });
    expect(await t.gh.branchRules('/r', 'main')).toMatchObject({ state: 'unknown', error: expect.stringContaining('Not Found') });
    const rulesFail = rules(NOT_PROTECTED, { code: 1, stderr: 'HTTP 403' });
    expect((await rulesFail.gh.branchRules('/r', 'main')).state).toBe('unknown');
    const garbage = rules({ stdout: 'not json' }, { stdout: '{}' });
    expect((await garbage.gh.branchRules('/r', 'main')).state).toBe('unknown');
  });

  it('a branch name that is not plain never reaches gh', async () => {
    for (const b of ['', '-x', 'a..b', 'a b', 'a?b', '/abs']) {
      const t = rules({ stdout: '{}' }, { stdout: '[]' });
      expect((await t.gh.branchRules('/r', b)).state).toBe('unknown');
      expect(t.calls.filter((c) => c[0] === 'api')).toEqual([]);
    }
  });

  it('parsers ignore junk', () => {
    expect(parseProtection('[]')).toBeUndefined();
    expect(parseProtection(JSON.stringify({ required_status_checks: { contexts: [1, '', 'ci'] } }))).toEqual({ checks: 1, reviews: 0 });
    expect(parseBranchRulesets('{}')).toBeUndefined();
    expect(parseBranchRulesets(JSON.stringify([[{ type: 'pull_request', parameters: { required_approving_review_count: 2 } }], [null]]))).toEqual({ checks: 0, reviews: 2 });
  });
});

describe('workflow runs on a branch (main stays green)', () => {
  const row = (id: number, over: Record<string, unknown> = {}) => ({ databaseId: id, workflowName: 'CI', status: 'completed', conclusion: 'success', url: `https://github.com/o/r/actions/runs/${id}`, headSha: 'a'.repeat(40), event: 'push', createdAt: '2026-12-01T10:00:00Z', ...over });
  const fake = (out: (args: string[]) => { stdout?: string; stderr?: string; code?: number }) => {
    const calls: string[][] = [];
    const cli = new GhCli({
      run: async (args) => {
        calls.push(args);
        if (args[0] === '--version' || args[0] === 'auth') return { stdout: '', stderr: '', code: 0 };
        const o = out(args);
        return { stdout: o.stdout ?? '', stderr: o.stderr ?? '', code: o.code ?? 0 };
      },
    });
    return { cli, calls };
  };

  it('runList asks gh for the branch (never read as a flag) and parses the runs', async () => {
    const { cli, calls } = fake(() => ({ stdout: JSON.stringify([row(2, { status: 'IN_PROGRESS', conclusion: '' }), row(1, { conclusion: 'FAILURE', workflowName: 'CI\nbuild' }), { databaseId: 'x' }]) }));
    const r = await cli.runList('/repo', 'main', 500);
    expect(calls.at(-1)).toEqual(['run', 'list', '--branch=main', '--limit', '100', '--json', 'databaseId,workflowName,status,conclusion,url,headSha,event,createdAt']);
    expect(r.runs).toEqual([
      { id: 2, workflow: 'CI', status: 'in_progress', conclusion: '', url: 'https://github.com/o/r/actions/runs/2', headSha: 'a'.repeat(40), event: 'push', createdAt: '2026-12-01T10:00:00Z' },
      { id: 1, workflow: 'CI build', status: 'completed', conclusion: 'failure', url: 'https://github.com/o/r/actions/runs/1', headSha: 'a'.repeat(40), event: 'push', createdAt: '2026-12-01T10:00:00Z' },
    ]);
  });

  it('runList refuses a branch that is not one, says gh failures and an unavailable gh', async () => {
    expect(await fake(() => ({})).cli.runList('/repo', '-x')).toEqual({ error: 'not a branch name' });
    expect(await fake(() => ({ code: 1, stderr: 'HTTP 502' })).cli.runList('/repo', 'main')).toEqual({ error: 'HTTP 502' });
    expect(await fake(() => ({ stdout: '{' })).cli.runList('/repo', 'main')).toEqual({ error: expect.stringMatching(/could not read/) });
    const off = new GhCli({ run: async () => ({ stdout: '', stderr: '', code: 1 }) });
    expect(await off.runList('/repo', 'main')).toEqual({ unavailable: true });
  });

  it('runFailedJobs keeps the failed jobs only (not cancelled ones)', async () => {
    const jobs = [
      { name: 'test (ubuntu)', conclusion: 'failure', url: 'https://github.com/o/r/actions/runs/1/job/9' },
      { name: 'lint', conclusion: 'success' },
      { name: 'e2e', conclusion: 'cancelled' },
      { name: 'build', conclusion: 'timed_out', url: 'javascript:alert(1)' },
    ];
    const { cli, calls } = fake(() => ({ stdout: JSON.stringify({ jobs }) }));
    expect(await cli.runFailedJobs('/repo', 7)).toEqual({ jobs: [{ name: 'test (ubuntu)', url: 'https://github.com/o/r/actions/runs/1/job/9' }, { name: 'build' }] });
    expect(calls.at(-1)).toEqual(['run', 'view', '7', '--json', 'jobs']);
    expect(await cli.runFailedJobs('/repo', -1)).toEqual({ error: 'not a run id' });
  });

  it('runFailedLog: the first 4 KB of `gh run view --log-failed`, without colour codes or control characters', async () => {
    const log = `build\tRun tests\t\x1b[31mFAIL\x1b[0m src/a.test.ts\r\nbuild\tRun tests\tAssertionError\x07: expected 1\n${'x'.repeat(RUN_LOG_MAX * 2)}`;
    const { cli, calls } = fake(() => ({ stdout: log }));
    const out = (await cli.runFailedLog('/repo', 7))!;
    expect(calls.at(-1)).toEqual(['run', 'view', '7', '--log-failed']);
    expect(out.startsWith('build\tRun tests\tFAIL src/a.test.ts\nbuild\tRun tests\tAssertionError: expected 1\n')).toBe(true);
    expect(Buffer.byteLength(out)).toBe(RUN_LOG_MAX);
    expect(await cli.runFailedLog('/repo', -1)).toBeUndefined();
    expect(await fake(() => ({ code: 1, stderr: 'HTTP 404' })).cli.runFailedLog('/repo', 7)).toBeUndefined();
    expect(await fake(() => ({ stdout: '  \n' })).cli.runFailedLog('/repo', 7)).toBeUndefined();
  });

  it('cleanLog never cuts a character in half', () => {
    expect(cleanLog('abé', 3)).toBe('ab');
    expect(cleanLog('abé', 4)).toBe('abé');
  });
});

describe('sorting failed PR checks: jobs that never ran do not wake the builder', () => {
  const job = (id: number, name: string, conclusion: string, steps = 3) => ({ databaseId: id, name, conclusion, url: `https://github.com/o/r/actions/runs/5/job/${id}`, steps: Array.from({ length: steps }, (_, i) => ({ name: `s${i}` })) });
  const check = (id: number, name: string) => ({ name, url: `https://github.com/o/r/actions/runs/5/job/${id}` });

  it('parseRunJobs reads every job with its id, conclusion and step count', () => {
    const json = JSON.stringify({ jobs: [job(1, 'a', 'FAILURE', 0), { name: 'b\nx', conclusion: 'success', url: 'https://github.com/o/r/actions/runs/5/job/2' }, 'junk'] });
    expect(parseRunJobs(json)).toEqual([
      { id: 1, name: 'a', conclusion: 'failure', steps: 0 },
      { id: 2, name: 'b x', conclusion: 'success', steps: 0 },
    ]);
    expect(parseRunJobs('{')).toBeUndefined();
    expect(parseRunJobs('{}')).toBeUndefined();
  });

  it('actionsJobIds reads the run and job of a GitHub Actions job page only', () => {
    expect(actionsJobIds('https://github.com/o/r/actions/runs/12/job/34')).toEqual({ run: 12, job: 34 });
    expect(actionsJobIds('https://github.com/o/r/actions/runs/12/job/34?pr=7')).toEqual({ run: 12, job: 34 });
    expect(actionsJobIds('https://github.com/o/r/actions/runs/12')).toBeUndefined();
    expect(actionsJobIds('https://ci.example.com/build/34')).toBeUndefined();
    expect(actionsJobIds(undefined)).toBeUndefined();
  });

  it('a job no runner acquired (no steps) is infrastructure; a job that ran and failed is code', () => {
    const runs = new Map([[5, parseRunJobs(JSON.stringify({ jobs: [job(1, 'Unit tests (macos-latest)', 'failure', 0), job(2, 'Unit tests (ubuntu-latest)', 'success')] }))]]);
    expect(sortCiFailures({ failed: 1, failing: [check(1, 'CI / Unit tests (macos-latest)')] }, runs)).toEqual([{ name: 'CI / Unit tests (macos-latest)', reason: 'no-runner' }]);
    const ran = new Map([[5, parseRunJobs(JSON.stringify({ jobs: [job(1, 'test', 'failure', 4)] }))]]);
    expect(sortCiFailures({ failed: 1, failing: [check(1, 'CI / test')] }, ran)).toEqual([]);
  });

  it('a job cancelled because another failed is a knock-on; a job cancelled on its own (a timeout, a person) stays code', () => {
    const runs = new Map([[5, parseRunJobs(JSON.stringify({ jobs: [job(1, 'win', 'failure'), job(2, 'mac', 'cancelled', 2)] }))]]);
    expect(sortCiFailures({ failed: 2, failing: [check(1, 'win'), check(2, 'mac')] }, runs)).toEqual([{ name: 'mac', reason: 'knock-on' }]);
    // The other failure may only be counted (beyond MAX_FAILING) or be a commit status.
    expect(sortCiFailures({ failed: 2, failing: [check(2, 'mac')] }, runs)).toEqual([{ name: 'mac', reason: 'knock-on' }]);
    expect(sortCiFailures({ failed: 1, failing: [check(2, 'mac')] }, runs)).toEqual([]);
    // No runner on macOS, Linux cancelled by fail-fast: nothing about the code at all.
    const infra = new Map([[5, parseRunJobs(JSON.stringify({ jobs: [job(1, 'mac', 'failure', 0), job(2, 'linux', 'cancelled', 1)] }))]]);
    expect(sortCiFailures({ failed: 2, failing: [check(1, 'mac'), check(2, 'linux')] }, infra)).toEqual([
      { name: 'mac', reason: 'no-runner' },
      { name: 'linux', reason: 'knock-on' },
    ]);
  });

  it('commit statuses, other CI and runs gh could not read stay code failures', () => {
    const runs = new Map<number, RunJob[] | undefined>([[5, undefined]]);
    expect(sortCiFailures({ failed: 3, failing: [check(1, 'mac'), { name: 'ci/jenkins', url: 'https://ci.example.com/1' }, { name: 'status' }] }, runs)).toEqual([]);
  });

  it('ciNotRun reads each run behind the failed checks once, and prComment posts through gh', async () => {
    const calls: string[][] = [];
    const cli = new GhCli({
      run: async (args) => {
        calls.push(args);
        if (args[0] === '--version' || args[0] === 'auth') return { stdout: '', stderr: '', code: 0 };
        if (args[0] === 'run') return { stdout: JSON.stringify({ jobs: [job(1, 'mac', 'failure', 0), job(2, 'linux', 'cancelled', 1)] }), stderr: '', code: 0 };
        return { stdout: '', stderr: '', code: 0 };
      },
    });
    expect(await cli.ciNotRun('/repo', { failed: 2, failing: [check(1, 'mac'), check(2, 'linux')] })).toEqual([
      { name: 'mac', reason: 'no-runner' },
      { name: 'linux', reason: 'knock-on' },
    ]);
    expect(calls.filter((c) => c[0] === 'run')).toEqual([['run', 'view', '5', '--json', 'jobs']]);
    expect(await cli.prComment('/repo', 7, 'CI did not run')).toBe(true);
    expect(calls.at(-1)).toEqual(['pr', 'comment', '7', '--body', 'CI did not run']);
    await expect(cli.prComment('/repo', 0, 'x')).rejects.toThrow(/not a pull request number/);
  });
});
