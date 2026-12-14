import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GhCli, PrInfo, PrLookup } from '@oide/git';
import type { AgentPrInfo, AgentSummary } from '@oide/protocol';
import { GitService } from './git.js';
import { CHECKS_EXPECT_MS, FOCUS_MIN_MS, MAX_BACKOFF_MS, PrWatcher, toAgentPr } from './pr-watch.js';

/**
 * Pull request lifecycle with a fake `gh`: discovery of a PR opened elsewhere, polling of open PRs
 * only, merged → archive once, closed → badge only, backoff on gh errors, no polling offline or
 * without gh; and `git.openPr` returning the existing PR instead of failing.
 */

const URL1 = 'https://github.com/o/r/pull/12';

class FakeGh {
  available_ = true;
  prs = new Map<string, PrInfo | 'error'>();
  calls: string[] = [];
  created: string[] = [];
  drafts: Array<{ title: string; body: string }> = [];
  createError: string | undefined;
  async available() {
    return this.available_;
  }
  async prLookup(_cwd: string, branch: string): Promise<PrLookup> {
    this.calls.push(branch);
    if (!this.available_) return { unavailable: true };
    const pr = this.prs.get(branch);
    if (pr === 'error') return { error: 'HTTP 502: Bad Gateway' };
    return pr ? { pr } : {};
  }
  async prView(cwd: string, branch: string) {
    return (await this.prLookup(cwd, branch)).pr;
  }
  async prCreate(_cwd: string, o: { head?: string; title: string; body: string }) {
    if (this.createError) throw new Error(this.createError);
    this.created.push(o.head ?? '');
    this.drafts.push({ title: o.title, body: o.body });
    const url = `https://github.com/o/r/pull/${20 + this.created.length}`;
    this.prs.set(o.head ?? '', { state: 'open', number: 20 + this.created.length, url });
    return { url };
  }
}

function agent(id: string, extra: Partial<AgentSummary> = {}): AgentSummary {
  return { id, projectId: 'p1', title: `Agent ${id}`, status: 'ready-for-review', mode: 'auto', model: 'opus', branch: `oide/${id}`, worktreePath: `/wt/${id}`, activity: [], contextUsed: 0, contextWindow: 200_000, usage: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }, subagents: [], todos: [], backgroundTasks: 0, backgroundCommands: [], createdAt: 1, updatedAt: 1, ...extra };
}

function watcher(list: AgentSummary[], opts: { online?: boolean; trusted?: boolean; interval?: number } = {}) {
  const gh = new FakeGh();
  let now = 1_000_000;
  const merged: Array<[string, AgentPrInfo]> = [];
  const agents = new Map(list.map((a) => [a.id, a]));
  const w = new PrWatcher({
    gh,
    agents: { list: () => [...agents.values()], setPr: (id, pr) => void (agents.get(id) && agents.set(id, { ...agents.get(id)!, ...(pr ? { pr } : {}) })) },
    trusted: () => opts.trusted ?? true,
    intervalMinutes: () => opts.interval ?? 10,
    isOnline: () => opts.online ?? true,
    onMerged: async (a, pr) => void merged.push([a.id, pr]),
    now: () => now,
  });
  return { w, gh, agents, merged, tick: (ms: number) => (now += ms) };
}

describe('PrWatcher', () => {
  it('skips projects without a git remote quietly (no lookup, no warning, no backoff)', async () => {
    const gh = new FakeGh();
    const warnings: unknown[] = [];
    const remotes: Record<string, boolean> = { p1: false, p2: true };
    const marked: string[] = [];
    const w = new PrWatcher({
      gh,
      agents: { list: () => [agent('local'), agent('remote', { projectId: 'p2' })], setPr: () => {} },
      trusted: () => true,
      hasRemote: async (id) => remotes[id] ?? false,
      noRemote: (id) => void marked.push(id),
      intervalMinutes: () => 10,
      onMerged: async () => {},
      log: { debug: () => {}, warn: (...a) => void warnings.push(a) },
    });
    await w.poll('timer');
    expect(gh.calls).toEqual(['oide/remote']);
    // The cache said "has a remote" but gh found none: same quiet skip, and the cache is corrected.
    remotes.p1 = true;
    gh.prLookup = async (_cwd, branch) => (gh.calls.push(branch), branch === 'oide/local' ? { error: 'no git remotes found' } : {});
    const w2 = new PrWatcher({ gh, agents: { list: () => [agent('local')], setPr: () => {} }, trusted: () => true, hasRemote: async (id) => remotes[id] ?? false, noRemote: (id) => void marked.push(id), intervalMinutes: () => 10, onMerged: async () => {}, log: { debug: () => {}, warn: (...a) => void warnings.push(a) } });
    await w2.poll('timer');
    expect(marked).toEqual(['p1']);
    expect(warnings).toEqual([]);
    expect(w2.failureCount).toBe(0);
    expect(w2.backoffUntil).toBe(0);
  });

  it('discovers a PR opened outside oIDE once, then polls only open or draft PRs', async () => {
    const t = watcher([agent('a'), agent('b'), agent('busy', { status: 'running' })]);
    t.gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1 });
    expect(await t.w.poll('timer')).toEqual({ checked: 2 });
    expect(t.gh.calls.sort()).toEqual(['oide/a', 'oide/b']); // never the agent still working
    expect(t.agents.get('a')!.pr).toMatchObject({ number: 12, state: 'open', url: URL1 });
    expect(t.agents.get('b')!.pr).toBeUndefined();
    t.gh.calls = [];
    await t.w.poll('timer');
    // b has no PR and was looked up already this session: only the open PR is polled.
    expect(t.gh.calls).toEqual(['oide/a']);
  });

  it('merged → onMerged once (with the merge commit); closed → state only, no archive', async () => {
    const t = watcher([agent('a', { pr: { number: 12, url: URL1, state: 'open' } }), agent('c', { pr: { number: 13, url: 'https://github.com/o/r/pull/13', state: 'draft' } })]);
    t.gh.prs.set('oide/a', { state: 'merged', number: 12, url: URL1, mergeCommit: 'abc123' });
    t.gh.prs.set('oide/c', { state: 'closed', number: 13, url: 'https://github.com/o/r/pull/13' });
    await t.w.poll('timer');
    expect(t.merged).toEqual([['a', expect.objectContaining({ state: 'merged', mergeCommit: 'abc123', number: 12 })]]);
    expect(t.agents.get('c')!.pr).toMatchObject({ state: 'closed' });
    t.gh.calls = [];
    await t.w.poll('timer');
    // Neither is polled again: merged and closed PRs are final.
    expect(t.gh.calls).toEqual([]);
    expect(t.merged).toHaveLength(1);
  });

  it("ignores an older agent's merged PR on a reused branch name: not stored, never archived", async () => {
    const gh = new FakeGh();
    const merged: string[] = [];
    const asked: Array<[string, number]> = [];
    const agents = new Map([agent('new'), agent('known', { pr: { number: 14, url: 'https://github.com/o/r/pull/14', state: 'open' } })].map((a) => [a.id, a]));
    const w = new PrWatcher({
      gh,
      agents: { list: () => [...agents.values()], setPr: (id, pr) => void (pr && agents.set(id, { ...agents.get(id)!, pr })) },
      trusted: () => true,
      intervalMinutes: () => 10,
      onMerged: async (a) => void merged.push(a.id),
      // Only the PR that holds the agent's branch is its own.
      ownsPr: async (a, pr) => (asked.push([a.id, pr.number]), pr.headSha === 'beef012'),
      log: { debug: () => {}, warn: () => {} },
    });
    gh.prs.set('oide/new', { state: 'merged', number: 2797, url: 'https://github.com/o/r/pull/2797', mergeCommit: 'f00eb6', headSha: '1d01cbe' });
    gh.prs.set('oide/known', { state: 'merged', number: 14, url: 'https://github.com/o/r/pull/14', headSha: 'abcdef1' });
    await w.poll('timer');
    expect(agents.get('new')!.pr).toBeUndefined();
    // The PR it already knew is not asked about: the same number merged is its own.
    expect(asked).toEqual([['new', 2797]]);
    expect(merged).toEqual(['known']);
    // Its own PR, found later (next session's discovery), archives it.
    const again = new PrWatcher({ gh, agents: { list: () => [agents.get('new')!], setPr: (id, pr) => void (pr && agents.set(id, { ...agents.get(id)!, pr })) }, trusted: () => true, intervalMinutes: () => 10, onMerged: async (a) => void merged.push(a.id), ownsPr: async (_a, pr) => pr.headSha === 'beef012' });
    gh.prs.set('oide/new', { state: 'merged', number: 2900, url: 'https://github.com/o/r/pull/2900', headSha: 'beef012' });
    await again.poll('timer');
    expect(merged).toEqual(['known', 'new']);
    expect(agents.get('new')!.pr).toMatchObject({ number: 2900, state: 'merged' });
  });

  it('backs off exponentially on gh errors and resets after a good round', async () => {
    const t = watcher([agent('a', { pr: { number: 12, url: URL1, state: 'open' } })], { interval: 10 });
    t.gh.prs.set('oide/a', 'error');
    await t.w.poll('timer');
    expect(t.w.failureCount).toBe(1);
    expect(await t.w.poll('timer')).toEqual({ checked: 0, skipped: 'backoff' });
    expect(t.gh.calls).toHaveLength(1);
    t.tick(10 * 60_000);
    await t.w.poll('timer');
    expect(t.w.failureCount).toBe(2);
    expect(t.w.backoffUntil - 1_000_000 - 10 * 60_000).toBe(20 * 60_000);
    expect(t.w.backoffMs(20)).toBe(MAX_BACKOFF_MS);
    t.tick(20 * 60_000);
    t.gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1 });
    await t.w.poll('timer');
    expect(t.w.failureCount).toBe(0);
  });

  it('never polls offline, without gh, for untrusted projects, or more than once per focus window', async () => {
    const off = watcher([agent('a', { pr: { number: 12, url: URL1, state: 'open' } })], { online: false });
    expect(await off.w.poll('timer')).toEqual({ checked: 0, skipped: 'offline' });
    const untrusted = watcher([agent('a')], { trusted: false });
    expect(await untrusted.w.poll('timer')).toEqual({ checked: 0 });
    expect(untrusted.gh.calls).toEqual([]);
    const noGh = watcher([agent('a', { pr: { number: 12, url: URL1, state: 'open' } })]);
    noGh.gh.available_ = false;
    expect(await noGh.w.poll('timer')).toEqual({ checked: 0, skipped: 'gh-unavailable' });
    expect(noGh.gh.calls).toEqual([]);
    const focus = watcher([agent('a', { pr: { number: 12, url: URL1, state: 'open' } })]);
    expect((await focus.w.poll('focus')).checked).toBe(1);
    expect(await focus.w.poll('focus')).toEqual({ checked: 0, skipped: 'throttled' });
    focus.tick(FOCUS_MIN_MS);
    expect((await focus.w.poll('focus')).checked).toBe(1);
  });

  it('follows running CI checks with poll("checks"), only for those PRs, until they finish', async () => {
    const running = { state: 'pending' as const, total: 9, completed: 7, failed: 0 };
    const t = watcher([agent('a', { pr: { number: 12, url: URL1, state: 'open', checks: running } }), agent('b', { pr: { number: 13, url: 'https://github.com/o/r/pull/13', state: 'open' } })]);
    expect(t.w.hasRunningChecks()).toBe(true);
    t.gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1, checks: { ...running, completed: 8 } });
    expect(await t.w.poll('checks')).toEqual({ checked: 1 });
    expect(t.gh.calls).toEqual(['oide/a']); // never b: its PR has no running checks
    expect(t.agents.get('a')!.pr!.checks).toEqual({ ...running, completed: 8 });
    t.gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1, checks: { state: 'failure', total: 9, completed: 9, failed: 1 } });
    await t.w.poll('checks');
    expect(t.agents.get('a')!.pr!.checks).toMatchObject({ state: 'failure', failed: 1 });
    expect(t.w.hasRunningChecks()).toBe(false);
    t.gh.calls = [];
    expect(await t.w.poll('checks')).toEqual({ checked: 0 });
    expect(t.gh.calls).toEqual([]);
  });

  it('after a push, watches the PR for CI to start, for CHECKS_EXPECT_MS at most', async () => {
    const t = watcher([agent('a', { pr: { number: 12, url: URL1, state: 'open' } })]);
    expect(t.w.hasRunningChecks()).toBe(false);
    t.w.expectChecks('a');
    expect(t.w.hasRunningChecks()).toBe(true);
    t.gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1 });
    expect((await t.w.poll('checks')).checked).toBe(1); // no checks yet: keep watching
    expect(t.w.hasRunningChecks()).toBe(true);
    t.tick(CHECKS_EXPECT_MS);
    expect(t.w.hasRunningChecks()).toBe(false); // CI never started (a repo without CI)
  });

  it('toAgentPr keeps checks only on open or draft PRs', () => {
    const checks = { state: 'success' as const, total: 2, completed: 2, failed: 0 };
    expect(toAgentPr({ state: 'open', number: 3, url: URL1, checks }, 5)).toEqual({ number: 3, url: URL1, state: 'open', checks, checkedAt: 5 });
    expect(toAgentPr({ state: 'merged', number: 3, url: URL1, checks }, 5)).toEqual({ number: 3, url: URL1, state: 'merged', checkedAt: 5 });
  });

  it('toAgentPr copies mergeable (open and draft only), headSha, baseBranch and the failing checks', () => {
    const failing = [{ name: 'ci / test', url: 'https://github.com/o/r/actions/runs/1' }, { name: 'lint' }];
    const checks = { state: 'failure' as const, total: 3, completed: 3, failed: 2, failing };
    const sha = 'abc1234def';
    const base = { number: 3, url: URL1, checks, mergeable: 'conflicting' as const, headSha: sha, baseBranch: 'main' };
    const open = toAgentPr({ ...base, state: 'open' }, 5)!;
    expect(open).toEqual({ number: 3, url: URL1, state: 'open', checks, mergeable: 'conflicting', headSha: sha, baseBranch: 'main', checkedAt: 5 });
    expect(open.checks!.failing).toEqual(failing);
    expect(open.checks!.failing).not.toBe(failing); // copied, not shared
    expect(toAgentPr({ ...base, state: 'draft' }, 5)).toMatchObject({ mergeable: 'conflicting' });
    for (const state of ['merged', 'closed'] as const) {
      const done = toAgentPr({ ...base, state }, 5)!;
      expect(done.mergeable).toBeUndefined();
      expect(done.checks).toBeUndefined();
      expect(done).toMatchObject({ headSha: sha, baseBranch: 'main' });
    }
    // A malformed head sha is dropped rather than failing the whole PR.
    expect(toAgentPr({ ...base, state: 'open', headSha: 'NOT-A-SHA' }, 5)).not.toHaveProperty('headSha');
  });

  it('calls onPr with the stored PR after each lookup that found one, and a throwing onPr does not break the round', async () => {
    const seen: Array<[string, AgentPrInfo]> = [];
    const warnings: unknown[][] = [];
    const gh = new FakeGh();
    gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1, headSha: 'abc1234', baseBranch: 'main', mergeable: 'conflicting' });
    gh.prs.set('oide/b', { state: 'open', number: 13, url: 'https://github.com/o/r/pull/13' });
    const w = new PrWatcher({
      gh,
      agents: { list: () => [agent('a'), agent('b'), agent('c')], setPr: () => {} },
      trusted: () => true,
      intervalMinutes: () => 10,
      onMerged: async () => {},
      onPr: async (a, pr) => {
        seen.push([a.id, pr]);
        if (a.id === 'a') throw new Error('boom');
      },
      log: { debug: () => {}, warn: (...a) => void warnings.push(a) },
    });
    // The throw on the first agent neither stops the round nor counts as a gh failure.
    expect(await w.poll('timer')).toEqual({ checked: 3 });
    expect(w.failureCount).toBe(0);
    expect(seen.map(([id]) => id)).toEqual(['a', 'b']); // c has no PR: no call
    expect(seen[0]![1]).toMatchObject({ number: 12, state: 'open', mergeable: 'conflicting', headSha: 'abc1234', baseBranch: 'main' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]![0]).toMatch(/auto-fix failed/);
  });

  it('sorts a PR whose CI failed before storing it; a failing sorter keeps the PR as gh reported it', async () => {
    const stored: AgentPrInfo[] = [];
    const seen: AgentPrInfo[] = [];
    const gh = new FakeGh();
    const failing = { state: 'failure' as const, total: 2, completed: 2, failed: 1, failing: [{ name: 'test (macos)', url: 'https://github.com/o/r/actions/runs/1/job/2' }] };
    gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1, headSha: 'abc1234', checks: failing });
    gh.prs.set('oide/b', { state: 'open', number: 13, url: 'https://github.com/o/r/pull/13', checks: { ...failing, failing: [] } });
    gh.prs.set('oide/c', { state: 'open', number: 14, url: 'https://github.com/o/r/pull/14', checks: { state: 'success', total: 1, completed: 1, failed: 0 } });
    const sortCi = vi.fn(async (a: AgentSummary, pr: AgentPrInfo): Promise<AgentPrInfo> => {
      if (a.id === 'b') throw new Error('gh broke');
      return { ...pr, checks: { ...pr.checks!, notRun: [{ name: 'test (macos)', reason: 'no-runner' }] } };
    });
    const w = new PrWatcher({
      gh,
      agents: { list: () => [agent('a'), agent('b'), agent('c')], setPr: (_id, pr) => void (pr && stored.push(pr)) },
      trusted: () => true,
      intervalMinutes: () => 10,
      onMerged: async () => {},
      sortCi,
      onPr: async (_a, pr) => void seen.push(pr),
      log: { debug: () => {}, warn: () => {} },
    });
    expect(await w.poll('timer')).toEqual({ checked: 3 });
    expect(sortCi.mock.calls.map(([a]) => a.id)).toEqual(['a', 'b']); // c passed: not sorted
    expect(stored[0]!.checks?.notRun).toEqual([{ name: 'test (macos)', reason: 'no-runner' }]);
    expect(seen[0]!.checks?.notRun).toEqual([{ name: 'test (macos)', reason: 'no-runner' }]);
    expect(stored[1]!.checks).toEqual({ ...failing, failing: [] });
  });

  it('onPr also sees merged PRs, after the agent was handed to onMerged', async () => {
    const order: string[] = [];
    const gh = new FakeGh();
    gh.prs.set('oide/a', { state: 'merged', number: 12, url: URL1, mergeCommit: 'abc123' });
    const w = new PrWatcher({
      gh,
      agents: { list: () => [agent('a', { pr: { number: 12, url: URL1, state: 'open' } })], setPr: () => {} },
      trusted: () => true,
      intervalMinutes: () => 10,
      onMerged: async () => void order.push('merged'),
      onPr: async (_a, pr) => void order.push(`pr:${pr.state}`),
    });
    await w.poll('timer');
    expect(order).toEqual(['merged', 'pr:merged']);
  });

  it('toAgentPr keeps GitHub auto-merge on open and draft PRs only (never "by oIDE": GitService says that)', () => {
    const base = { number: 3, url: URL1, autoMerge: { on: true, method: 'squash' as const } };
    expect(toAgentPr({ ...base, state: 'open' }, 5)).toMatchObject({ autoMerge: { on: true, method: 'squash' } });
    expect(toAgentPr({ ...base, state: 'draft', autoMerge: { on: false } }, 5)!.autoMerge).toEqual({ on: false });
    expect(toAgentPr({ ...base, state: 'merged' }, 5)).not.toHaveProperty('autoMerge');
    expect(toAgentPr({ number: 3, url: URL1, state: 'open' }, 5)).not.toHaveProperty('autoMerge'); // a gh too old to say
  });

  it('follows a PR oIDE asked GitHub to auto-merge every CHECKS_POLL_MS, so a push it did not make is seen quickly', async () => {
    const pr = { number: 12, url: URL1, state: 'open' as const, checks: { state: 'success' as const, total: 1, completed: 1, failed: 0 } };
    const ours = watcher([agent('a', { pr: { ...pr, autoMerge: { on: true, byOide: true } } })]);
    expect(ours.w.hasRunningChecks()).toBe(true);
    ours.gh.prs.set('oide/a', { ...pr, autoMerge: { on: true } });
    expect(await ours.w.poll('checks')).toEqual({ checked: 1 });
    // Someone else's auto-merge, or none: only the usual polling.
    expect(watcher([agent('b', { pr: { ...pr, autoMerge: { on: true } } })]).w.hasRunningChecks()).toBe(false);
    expect(watcher([agent('c', { pr })]).w.hasRunningChecks()).toBe(false);
  });

  it('the hook (GitService): every PR looked at goes to PR auto-fix, then to auto-merge, even when auto-fix throws', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'oide-pr-hook-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/o/r.git'], { cwd: repo, stdio: 'ignore' });
      const gh = new FakeGh();
      gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1, headSha: 'abc1234', baseBranch: 'main', autoMerge: { on: false } });
      const a = agent('a');
      const project = { id: 'p1', name: 'P', path: repo, trusted: true };
      const svc = new GitService({
        ctx: { log: { debug: () => {}, warn: () => {}, error: () => {} }, emit: () => true } as never,
        store: {} as never,
        settings: { get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: 'never' } }) } as never,
        worktrees: {} as never,
        projects: { get: () => project, require: () => project } as never,
        agents: { list: () => [a], get: () => a, setDiff: () => {}, setPr: () => {} },
        archiveMerged: async () => {},
        removeWorktreeOf: async () => false,
        gh: gh as unknown as GhCli,
      });
      const order: string[] = [];
      const fix = vi.spyOn(svc, 'autoFixPr').mockImplementation(async () => {
        order.push('fix');
        throw new Error('boom');
      });
      const merge = vi.spyOn(svc, 'autoMergePr').mockImplementation(async (_a, pr) => {
        order.push(`merge:${pr.number}:${pr.autoMerge?.on}`);
        return 'skipped';
      });
      expect(await svc.prs.poll('timer')).toEqual({ checked: 1 });
      expect(order).toEqual(['fix', 'merge:12:false']);
      expect(fix).toHaveBeenCalledTimes(1);
      expect(merge).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), expect.objectContaining({ number: 12, headSha: 'abc1234', baseBranch: 'main' }));
      await svc.dispose();
    } finally {
      rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('toAgentPr keeps only complete https PRs', () => {
    expect(toAgentPr({ state: 'open', number: 3, url: URL1 }, 5)).toEqual({ number: 3, url: URL1, state: 'open', checkedAt: 5 });
    expect(toAgentPr({ state: 'open', url: URL1 }, 5)).toBeUndefined();
    expect(toAgentPr({ state: 'open', number: 3, url: 'javascript:alert(1)' }, 5)).toBeUndefined();
    expect(toAgentPr({ state: 'weird', number: 3, url: URL1 }, 5)).toBeUndefined();
  });
});

describe('GitService.openPr is idempotent', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // Windows may hold a handle a little longer (a git process still exiting): a temp folder left
        // behind is not this test's failure, as in packages/git/test/helpers.ts.
      }
    }
  });

  function repoWithRemote(): string {
    const run = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'ignore' });
    const remote = mkdtempSync(join(tmpdir(), 'oide-pr-remote-'));
    const repo = mkdtempSync(join(tmpdir(), 'oide-pr-repo-'));
    dirs.push(remote, repo);
    run(remote, 'init', '-q', '--bare');
    run(repo, 'init', '-q', '-b', 'oide/a');
    run(repo, 'config', 'user.name', 't');
    run(repo, 'config', 'user.email', 't@t.invalid');
    run(repo, 'config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'f.txt'), 'x\n');
    run(repo, 'add', '-A');
    run(repo, 'commit', '-q', '-m', 'x');
    run(repo, 'remote', 'add', 'origin', remote);
    return repo;
  }

  function service(a: AgentSummary, gh: FakeGh) {
    const setPr: Array<AgentPrInfo | undefined> = [];
    const kv = new Map<string, unknown>();
    const svc = new GitService({
      ctx: { log: { debug: () => {}, warn: () => {}, error: () => {} }, emit: () => true } as never,
      store: { ui: { kv: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => void kv.set(k, v), delete: (k: string) => void kv.delete(k) } } } as never,
      settings: { get: () => ({ agents: { fetchIntervalMinutes: 10, cleanup: 'never' } }) } as never,
      worktrees: {} as never,
      projects: { get: () => ({ trusted: true }), require: () => ({ id: 'p1', name: 'P', path: '/not-the-worktree', trusted: true }) } as never,
      agents: { list: () => [a], get: () => a, setDiff: () => {}, setPr: (_id, pr) => void setPr.push(pr) },
      archiveMerged: async () => {},
      removeWorktreeOf: async () => false,
      gh: gh as unknown as GhCli,
    });
    return { svc, setPr };
  }

  it('returns the existing open PR (opened earlier or outside oIDE) instead of failing', async () => {
    const repo = repoWithRemote();
    const gh = new FakeGh();
    gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1 });
    const { svc, setPr } = service(agent('a', { worktreePath: repo, baseRef: 'main' }), gh);
    expect(await svc.openPr('a', 'T', 'B')).toEqual({ url: URL1, number: 12, state: 'open', existing: true });
    expect(gh.created).toEqual([]);
    expect(setPr.at(-1)).toMatchObject({ number: 12, state: 'open' });
    await svc.dispose();
  });

  it('creates one when there is none, and recovers from gh\'s "already exists"', async () => {
    const repo = repoWithRemote();
    const gh = new FakeGh();
    const { svc, setPr } = service(agent('a', { worktreePath: repo, baseRef: 'main' }), gh);
    expect(await svc.openPr('a', 'T', 'B')).toEqual({ url: 'https://github.com/o/r/pull/21', number: 21, state: 'open', existing: false, draft: 'given' });
    expect(setPr.at(-1)).toMatchObject({ number: 21 });
    // Second click: the PR exists now, so no second create.
    expect((await svc.openPr('a', 'T', 'B')).existing).toBe(true);
    expect(gh.created).toHaveLength(1);

    // The lookup misses it but create says it exists: return the one gh then finds.
    const gh2 = new FakeGh();
    const { svc: svc2 } = service(agent('a', { worktreePath: repo, baseRef: 'main' }), gh2);
    gh2.createError = 'gh pr create failed: a pull request for branch "oide/a" into branch "main" already exists:\nhttps://github.com/o/r/pull/12';
    let first = true;
    const orig = gh2.prLookup.bind(gh2);
    gh2.prLookup = async (cwd, branch) => {
      if (first) {
        first = false;
        return {};
      }
      gh2.prs.set('oide/a', { state: 'open', number: 12, url: URL1 });
      return orig(cwd, branch);
    };
    expect(await svc2.openPr('a', 'T', 'B')).toMatchObject({ url: URL1, number: 12, existing: true });
    gh2.createError = 'gh pr create failed: HTTP 422';
    gh2.prs.clear();
    gh2.prLookup = async () => ({});
    await expect(svc2.openPr('a', 'T', 'B')).rejects.toThrow(/HTTP 422/);
    await svc.dispose();
    await svc2.dispose();
  });

  it("writes the PR from the agent's draft, else from the project's template and title rules", async () => {
    const repo = repoWithRemote();
    mkdirSync(join(repo, '.github'), { recursive: true });
    writeFileSync(join(repo, '.github', 'pull_request_template.md'), '## Summary\n\n<!-- What and why. -->\n\n## How I tested it\n\n## Checklist\n\n- [ ] Docs updated\n');
    writeFileSync(join(repo, 'release-please-config.json'), '{}');
    const review = { agentId: 'a', summary: 'Tiles can be filtered by status.', checks: [{ name: 'pnpm test', status: 'passed' as const }], submittedAt: 1 };

    const gh = new FakeGh();
    const { svc } = service(agent('a', { title: 'Add tile filters', worktreePath: repo, review }), gh);
    expect(await svc.openPr('a')).toMatchObject({ existing: false, draft: 'template' });
    expect(gh.drafts[0]!.title).toBe('feat: add tile filters');
    expect(gh.drafts[0]!.body).toContain('## Summary\n\n<!-- What and why. -->\n\nTiles can be filtered by status.');
    expect(gh.drafts[0]!.body).toContain('## How I tested it\n\n- [x] pnpm test');
    expect(gh.drafts[0]!.body).toContain('- [ ] Docs updated');
    await svc.dispose();

    const gh2 = new FakeGh();
    const pr = { title: 'feat(wall): filter tiles by status', body: '## Summary\n\nDrafted by the agent.' };
    const { svc: svc2 } = service(agent('a', { title: 'Add tile filters', worktreePath: repo, review: { ...review, pr } }), gh2);
    expect(await svc2.openPr('a')).toMatchObject({ draft: 'agent' });
    expect(gh2.drafts[0]).toEqual(pr);
    await svc2.dispose();
  });

  it('Push to PR commits follow-up files, pushes them to the open PR and never opens another', async () => {
    const repo = repoWithRemote();
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
    const gh = new FakeGh();
    const a = agent('a', { worktreePath: repo, baseRef: 'main', review: { agentId: 'a', summary: 'Fix the follow-up review comments', checks: [], submittedAt: 1 } });
    const { svc } = service(a, gh);
    // No PR yet: refused, so Review offers Open pull request instead.
    await expect(svc.pushToPr('a')).rejects.toThrow(/no open pull request/);
    gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1 });
    await svc.openPr('a', 'T', 'B');
    expect(git('rev-parse', 'HEAD')).toBe(git('rev-parse', 'origin/oide/a'));

    // Follow-up work after the PR: one commit by the agent, one new file it did not commit.
    writeFileSync(join(repo, 'g.txt'), 'g\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'agent follow-up');
    writeFileSync(join(repo, 'new-file.txt'), 'new\n');
    expect(await svc.pushToPr('a')).toEqual({ url: URL1, number: 12, state: 'open', committed: true, pushed: 2 });
    expect(git('status', '--porcelain')).toBe('');
    expect(git('rev-parse', 'HEAD')).toBe(git('rev-parse', 'origin/oide/a'));
    expect(git('log', '-1', '--format=%s%n%b')).toMatch(/^Fix the follow-up review comments\n[\s\S]*Oide-Agent: Agent a/);
    expect(gh.created).toEqual([]);

    // Nothing new: still fine, nothing pushed.
    expect(await svc.pushToPr('a')).toMatchObject({ committed: false, pushed: 0 });
    await svc.dispose();
  });

  it('Push to PR waits for a working agent before committing its files', async () => {
    const repo = repoWithRemote();
    const gh = new FakeGh();
    gh.prs.set('oide/a', { state: 'open', number: 12, url: URL1 });
    const { svc } = service(agent('a', { status: 'running', worktreePath: repo, baseRef: 'main' }), gh);
    writeFileSync(join(repo, 'half-written.txt'), 'h\n');
    await expect(svc.pushToPr('a')).rejects.toThrow(/still working/);
    await svc.dispose();
  });
});
