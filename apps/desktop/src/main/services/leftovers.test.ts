import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorktreeManager, samePath } from '@oide/git';
import type { Project } from '@oide/protocol';
import { LeftoversService, refusal, type LeftoverAgent, type PrLists } from './leftovers.js';

// Tests must not depend on the developer's global git config (signing, hooks, default branch…).
const home = mkdtempSync(join(tmpdir(), 'oide-leftovers-home-'));
writeFileSync(join(home, 'gitconfig'), '');
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(home, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test User',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com',
});

const dirs: string[] = [home];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function commit(cwd: string, file: string, msg: string) {
  writeFileSync(join(cwd, file), `${msg}\n`);
  sh(cwd, 'add', '-A');
  sh(cwd, 'commit', '-q', '-m', msg);
}

function setup(opts: { prs?: PrLists; hasRemote?: boolean } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'oide-leftovers-'));
  dirs.push(tmp);
  const repo = join(tmp, 'repo');
  mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'README.md', 'first');
  const wm = new WorktreeManager({ appDataDir: join(tmp, 'app-data'), sleep: async () => {} });
  const project = { id: 'p1', name: 'demo', path: repo, trusted: true } as unknown as Project;
  const live: LeftoverAgent[] = [];
  const archived: LeftoverAgent[] = [];
  const changed: string[] = [];
  let prs: PrLists = opts.prs ?? { open: [], merged: [] };
  const svc = new LeftoversService({
    worktrees: wm,
    project: () => project,
    liveAgents: () => live,
    archivedAgents: () => archived,
    hasRemote: async () => opts.hasRemote ?? true,
    prs: async () => prs,
    changed: (id) => void changed.push(id),
  });
  return { tmp, repo, wm, project, live, archived, changed, svc, setPrs: (p: PrLists) => (prs = p) };
}

/** What git and the worktrees folder hold right now. */
function truth(repo: string, wm: WorktreeManager) {
  const branches = sh(repo, 'branch', '--list', 'oide/*', '--format=%(refname:short)').split(/\r?\n/).filter(Boolean).sort();
  const root = wm.root('p1', repo, 'app-data');
  const folders = existsSync(root) ? readdirSync(root).map((n) => join(root, n)) : [];
  return { branches, folders };
}

// Genuinely slow (wiki testing.md, "Load and flakes"): each case lists or deletes across a dozen real
// worktrees, and a list starts a git process per branch and folder (status, rev-list, log); a few
// seconds on an idle machine and 3-4 times that while other agents and a second test run share it.
const SLOW = { timeout: 60_000 };

describe('LeftoversService', SLOW, () => {
  let s: ReturnType<typeof setup>;
  const wt: Record<string, string> = {};
  const sha: Record<string, string> = {};

  beforeAll(async () => {
    s = setup();
    const make = async (slug: string) => (wt[slug] = (await s.wm.create({ projectPath: s.repo, projectId: 'p1', agentSlug: slug, base: 'main' })).path);
    // Merged: no commits of its own.
    await make('merged-empty');
    // Unmerged: two commits main lacks.
    await make('unmerged');
    commit(wt.unmerged!, 'u1.txt', 'Add the retry loop');
    commit(wt.unmerged!, 'u2.txt', 'Handle the timeout');
    // A live agent's worktree.
    await make('live');
    commit(wt.live!, 'l.txt', 'live work');
    s.live.push({ id: 'a-live', title: 'Live agent', branch: 'oide/live', worktreePath: wt.live });
    // An archived agent whose branch was merged into main.
    await make('archived');
    commit(wt.archived!, 'a.txt', 'archived work');
    sh(s.repo, 'merge', '-q', '--no-ff', '-m', 'Merge archived', 'oide/archived');
    s.archived.push({ id: 'a-old', title: 'Old agent', branch: 'oide/archived', worktreePath: wt.archived });
    // Merged, but with uncommitted files in its folder.
    await make('dirty');
    writeFileSync(join(wt.dirty!, 'scratch.txt'), 'not committed\n');
    // A branch whose worktree is gone (the branch stays).
    await make('branch-only');
    commit(wt['branch-only']!, 'b.txt', 'branch only work');
    await s.wm.remove(s.repo, wt['branch-only']!, { force: true });
    // Branches with PRs: one open, one squash-merged on GitHub.
    await make('pr-open');
    commit(wt['pr-open']!, 'p.txt', 'pr work');
    await make('squashed');
    commit(wt.squashed!, 's.txt', 'squashed work');
    sha.squashed = sh(s.repo, 'rev-parse', 'oide/squashed');
    s.setPrs({
      open: [{ number: 7, state: 'open', headRefName: 'oide/pr-open', url: 'https://github.com/acme/demo/pull/7' }],
      merged: [{ number: 5, state: 'merged', headRefName: 'oide/squashed', headRefOid: sha.squashed }],
    });
    // A stray folder git does not know.
    const stray = join(s.wm.root('p1', s.repo, 'app-data'), 'stray');
    mkdirSync(stray);
    writeFileSync(join(stray, 'left.txt'), 'x'.repeat(100));
    wt.stray = stray;
  }, 60_000);

  it('lists exactly the oide/* branches and the worktrees folder', async () => {
    const out = await s.svc.list('p1');
    const t = truth(s.repo, s.wm);
    expect(out.rows.filter((r) => r.branch).map((r) => r.branch).sort()).toEqual(t.branches);
    const folders = out.rows.filter((r) => r.path).map((r) => r.path!);
    expect(folders.length).toBe(t.folders.length);
    for (const f of t.folders) expect(folders.some((p) => samePath(p, f))).toBe(true);
    expect(out.base).toBe('main');
    expect(out.prs).toBe('checked');
  });

  it('pairs each branch with its agent, merged state, commits and PR', async () => {
    const { rows } = await s.svc.list('p1');
    const row = (b: string) => rows.find((r) => r.branch === b)!;
    expect(row('oide/merged-empty')).toMatchObject({ merged: true, mergedBy: 'git', unmergedCount: 0, uncommitted: 0, folderExists: true, registered: true });
    expect(row('oide/merged-empty').agent).toBeUndefined();
    expect(row('oide/unmerged')).toMatchObject({ merged: false, unmergedCount: 2 });
    expect(row('oide/unmerged').unmergedCommits.map((c) => c.subject)).toEqual(['Handle the timeout', 'Add the retry loop']);
    expect(row('oide/live')).toMatchObject({ blocked: 'live-agent', agent: { id: 'a-live', state: 'live' } });
    expect(row('oide/archived')).toMatchObject({ merged: true, agent: { id: 'a-old', state: 'archived' } });
    expect(row('oide/archived').blocked).toBeUndefined();
    expect(row('oide/dirty')).toMatchObject({ merged: true, uncommitted: 1 });
    expect(row('oide/branch-only')).toMatchObject({ merged: false, folderExists: false, unmergedCount: 1 });
    expect(row('oide/branch-only').path).toBeUndefined();
    expect(row('oide/pr-open')).toMatchObject({ blocked: 'open-pr', pr: { number: 7, state: 'open' } });
    expect(row('oide/squashed')).toMatchObject({ merged: true, mergedBy: 'pr', pr: { number: 5 } });
    const stray = rows.find((r) => r.path && samePath(r.path, wt.stray!))!;
    expect(stray).toMatchObject({ registered: false, folderExists: true });
    expect(stray.branch).toBeUndefined();
    expect(row('oide/unmerged').lastCommitAt).toBeGreaterThan(0);
  });

  it('refuses live agents, open PRs, unconfirmed unmerged commits and unconfirmed uncommitted files', async () => {
    const res = await s.svc.remove('p1', [
      { branch: 'oide/live', confirmSha: sh(s.repo, 'rev-parse', 'oide/live') },
      { branch: 'oide/pr-open', confirmSha: sh(s.repo, 'rev-parse', 'oide/pr-open') },
      { branch: 'oide/unmerged' },
      { branch: 'oide/unmerged', confirmSha: sh(s.repo, 'rev-parse', 'main') },
      { branch: 'oide/dirty' },
      { path: wt.live! },
      { branch: 'oide/nope' },
    ]);
    expect(res.map((r) => r.ok)).toEqual([false, false, false, false, false, false, false]);
    expect(res[0]!.error).toMatch(/agent on the Agents screen/);
    expect(res[1]!.error).toMatch(/open pull request/);
    expect(res[2]!.error).toMatch(/2 commits on oide\/unmerged are not merged/);
    expect(res[3]!.error).toMatch(/new commits/);
    expect(res[4]!.error).toMatch(/uncommitted changes/);
    expect(res[5]!.error).toMatch(/agent on the Agents screen/);
    expect(res[6]!.error).toMatch(/no longer there/);
    // Nothing moved.
    expect(truth(s.repo, s.wm).branches).toContain('oide/live');
    expect(existsSync(wt.live!)).toBe(true);
    expect(existsSync(wt.dirty!)).toBe(true);
    expect(s.changed).toEqual([]);
  });

  it('deletes what a person confirmed, and the list still matches git afterwards', async () => {
    const unmergedSha = sh(s.repo, 'rev-parse', 'oide/unmerged');
    const res = await s.svc.remove('p1', [
      { branch: 'oide/merged-empty' },
      { branch: 'oide/unmerged', confirmSha: unmergedSha },
      { branch: 'oide/dirty', discardUncommitted: true },
      { branch: 'oide/squashed' },
      // An archived agent's folder only: its branch stays.
      { path: wt.archived! },
      { path: wt.stray! },
    ]);
    expect(res.map((r) => [r.ok, r.error])).toEqual(res.map(() => [true, undefined]));
    expect(res[0]).toMatchObject({ removedFolder: true, deletedBranch: true });
    expect(res[4]).toMatchObject({ removedFolder: true, deletedBranch: false });
    expect(res[5]).toMatchObject({ removedFolder: true, deletedBranch: false });
    for (const k of ['merged-empty', 'unmerged', 'dirty', 'squashed', 'archived', 'stray']) expect(existsSync(wt[k]!)).toBe(false);
    const t = truth(s.repo, s.wm);
    expect(t.branches).toEqual(['oide/archived', 'oide/branch-only', 'oide/live', 'oide/pr-open']);
    const out = await s.svc.list('p1');
    expect(out.rows.filter((r) => r.branch).map((r) => r.branch).sort()).toEqual(t.branches);
    expect(out.rows.filter((r) => r.path).length).toBe(t.folders.length);
    expect(s.changed).toEqual(['p1']);
  });

  it('measures only folders the list shows', async () => {
    const size = await s.svc.size('p1', wt['pr-open']!);
    expect(size.files).toBeGreaterThan(0);
    expect(size.capped).toBe(false);
    await expect(s.svc.size('p1', s.repo)).rejects.toThrow(/not one of this project/);
    await expect(s.svc.size('p1', tmpdir())).rejects.toThrow(/not one of this project/);
  });
});

describe('LeftoversService without a PR check', SLOW, () => {
  it('blocks pushed branches it could not check for a PR, not unpushed ones', async () => {
    const s = setup({ prs: { unavailable: true } });
    const remote = join(s.tmp, 'remote.git');
    sh(s.tmp, 'init', '-q', '--bare', remote);
    sh(s.repo, 'remote', 'add', 'origin', remote);
    const pushed = await s.wm.create({ projectPath: s.repo, projectId: 'p1', agentSlug: 'pushed', base: 'main' });
    commit(pushed.path, 'x.txt', 'pushed work');
    sh(pushed.path, 'push', '-q', 'origin', 'oide/pushed');
    const local = await s.wm.create({ projectPath: s.repo, projectId: 'p1', agentSlug: 'local', base: 'main' });
    commit(local.path, 'y.txt', 'local work');
    const out = await s.svc.list('p1');
    expect(out.prs).toBe('unavailable');
    expect(out.rows.find((r) => r.branch === 'oide/pushed')!.blocked).toBe('pr-unknown');
    expect(out.rows.find((r) => r.branch === 'oide/local')!.blocked).toBeUndefined();
  });

  it('blocks a branch the main checkout has checked out', async () => {
    const s = setup({ hasRemote: false });
    sh(s.repo, 'checkout', '-q', '-b', 'oide/in-main');
    const out = await s.svc.list('p1');
    expect(out.prs).toBe('no-remote');
    expect(out.rows.find((r) => r.branch === 'oide/in-main')!.blocked).toBe('checked-out');
    const [res] = await s.svc.remove('p1', [{ branch: 'oide/in-main' }]);
    expect(res!.ok).toBe(false);
    expect(sh(s.repo, 'branch', '--show-current')).toBe('oide/in-main');
  });
});

describe('refusal', () => {
  const base = { key: 'branch:oide/x', branch: 'oide/x', sha: 'a'.repeat(40), folderExists: false, registered: false, unmergedCount: 1, unmergedCommits: [] };
  it('needs the exact tip for an unmerged branch', () => {
    expect(refusal({ ...base, merged: false }, { branch: 'oide/x' })).toMatch(/1 commit on oide\/x is not merged/);
    expect(refusal({ ...base, merged: false }, { branch: 'oide/x', confirmSha: 'b'.repeat(40) })).toMatch(/new commits/);
    expect(refusal({ ...base, merged: false }, { branch: 'oide/x', confirmSha: 'a'.repeat(40) })).toBeUndefined();
    expect(refusal({ ...base, merged: true }, { branch: 'oide/x' })).toBeUndefined();
  });
});
