import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WorktreeManager, samePath } from '@oide/git';
import type { Project } from '@oide/protocol';
import { LeftoversService, type LeftoverAgent, type PrLists } from './leftovers.js';
import { ORPHAN_MIN_AGE_MS, OrphanSweep, type OrphanSweepResult } from './orphan-sweep.js';

// Tests must not depend on the developer's global git config (signing, hooks, default branch…).
const home = mkdtempSync(join(tmpdir(), 'oide-orphans-home-'));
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
const branchExists = (repo: string, b: string) => sh(repo, 'branch', '--list', b) !== '';

/** Every folder in the sweep's tests is "old" unless a test says otherwise: the pass runs an age guard past now. */
const LATER = () => Date.now() + ORPHAN_MIN_AGE_MS + 60_000;

function setup(opts: { prs?: PrLists; cleanup?: 'right-away' | 'after-7-days' | 'never'; now?: () => number } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'oide-orphans-'));
  dirs.push(tmp);
  const repo = join(tmp, 'repo');
  mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'README.md', 'first');
  const wm = new WorktreeManager({ appDataDir: join(tmp, 'app-data'), sleep: async () => {} });
  const project = { id: 'p1', name: 'demo', path: repo, trusted: false } as unknown as Project;
  const live: LeftoverAgent[] = [];
  const archived: LeftoverAgent[] = [];
  const ready: string[] = [];
  /** Archived agents whose worktree is still theirs (waiting for After 7 days, kept by Discard). */
  const keeps = new Set<string>();
  const swept: OrphanSweepResult[] = [];
  const cleanup = { mode: opts.cleanup ?? 'after-7-days' } as { mode: 'right-away' | 'after-7-days' | 'never' };
  const leftovers = new LeftoversService({
    worktrees: wm,
    project: () => project,
    liveAgents: () => live,
    archivedAgents: () => archived,
    readyWorktrees: () => ready,
    hasRemote: async () => true,
    prs: async () => opts.prs ?? { open: [], merged: [] },
    changed: () => undefined,
  });
  const sweep = new OrphanSweep({
    leftovers,
    projects: () => [project],
    cleanup: () => cleanup.mode,
    archivedKeeps: (id) => keeps.has(id),
    inUse: (_p, path) => live.some((a) => !!a.worktreePath && samePath(a.worktreePath, path)) || ready.some((r) => samePath(r, path)),
    deleteFolder: (projectPath, path) => wm.remove(projectPath, path, { force: true }),
    prune: (projectPath) => wm.prune(projectPath),
    swept: (r) => void swept.push(r),
    now: opts.now ?? LATER,
  });
  const make = async (slug: string) => (await wm.create({ projectPath: repo, projectId: 'p1', agentSlug: slug, base: 'main' })).path;
  const root = wm.root('p1', repo, 'app-data');
  return { tmp, repo, wm, project, live, archived, ready, keeps, swept, cleanup, leftovers, sweep, make, root };
}

const SLOW = { timeout: 90_000 };

describe('OrphanSweep', SLOW, () => {
  it('deletes orphaned folders in the roots, keeps their branches, and leaves everything that is still someone’s alone', async () => {
    const s = setup({ prs: { open: [{ number: 7, state: 'open', headRefName: 'oide/pr-open', url: 'https://github.com/acme/demo/pull/7' }], merged: [] } });
    const wt: Record<string, string> = {};
    // Swept: a folder git does not list, and a clean registered worktree with unmerged work and no agent.
    wt.stray = join(s.root, 'stray');
    mkdirSync(wt.stray, { recursive: true });
    writeFileSync(join(wt.stray, 'left.txt'), 'x');
    wt.orphan = await s.make('orphan');
    commit(wt.orphan, 'o.txt', 'orphan work');
    // An archived agent whose worktree delete half-failed: it no longer keeps the folder.
    wt.gone = await s.make('gone');
    s.archived.push({ id: 'a-gone', title: 'Gone', branch: 'oide/gone', worktreePath: wt.gone });
    // Kept: uncommitted file, locked, open PR, ready (pooled), live agent, archived agent waiting for its time.
    wt.dirty = await s.make('dirty');
    writeFileSync(join(wt.dirty, 'scratch.txt'), 'not committed\n');
    wt.locked = await s.make('locked');
    sh(s.repo, 'worktree', 'lock', wt.locked);
    wt['pr-open'] = await s.make('pr-open');
    commit(wt['pr-open'], 'p.txt', 'pr work');
    wt.ready = await s.make('ready');
    s.ready.push(wt.ready);
    wt.live = await s.make('live');
    s.live.push({ id: 'a-live', title: 'Live', branch: 'oide/live', worktreePath: wt.live });
    wt.waiting = await s.make('waiting');
    s.archived.push({ id: 'a-wait', title: 'Waiting', branch: 'oide/waiting', worktreePath: wt.waiting });
    s.keeps.add('a-wait');
    // A clone someone put in the root (a `.git` folder of its own): never swept.
    wt.clone = join(s.root, 'clone');
    mkdirSync(wt.clone, { recursive: true });
    sh(wt.clone, 'init', '-q', '-b', 'main');
    // A clean registered worktree outside the roots, on an agent branch, with no agent.
    wt.outside = join(s.tmp, 'outside');
    sh(s.repo, 'worktree', 'add', '-q', '-b', 'oide/outside', wt.outside, 'main');
    // The main checkout itself: never.
    const res = await s.sweep.sweepProject('p1');

    for (const k of ['stray', 'orphan', 'gone']) expect(existsSync(wt[k]!), k).toBe(false);
    for (const k of ['dirty', 'locked', 'pr-open', 'ready', 'live', 'waiting', 'clone', 'outside']) expect(existsSync(wt[k]!), k).toBe(true);
    expect(existsSync(join(s.repo, 'README.md'))).toBe(true);
    expect(res).toMatchObject({ unregistered: 1, registered: 2, failed: 0 });
    expect(res.removed).toHaveLength(3);
    // Folder only: every branch stays, the orphan's unmerged commit with it.
    for (const b of ['orphan', 'gone', 'dirty', 'locked', 'pr-open', 'live', 'waiting', 'outside']) expect(branchExists(s.repo, `oide/${b}`), b).toBe(true);
    expect(sh(s.repo, 'log', '-1', '--format=%s', 'oide/orphan')).toBe('orphan work');
    // Pruned: git no longer lists the deleted worktrees; the kept ones are still registered and the lock stays.
    const list = await s.wm.list(s.repo);
    expect(list.some((e) => samePath(e.path, wt.orphan!))).toBe(false);
    expect(list.find((e) => samePath(e.path, wt.locked!))?.locked).toBe(true);
    expect(s.swept).toHaveLength(1);
  });

  it('keeps a pushed worktree whose pull request state it could not read', async () => {
    const s = setup({ prs: { unavailable: true } });
    const remote = join(s.tmp, 'remote.git');
    sh(s.tmp, 'init', '-q', '--bare', remote);
    sh(s.repo, 'remote', 'add', 'origin', remote);
    const pushed = await s.make('pushed');
    commit(pushed, 'x.txt', 'pushed work');
    sh(pushed, 'push', '-q', 'origin', 'oide/pushed');
    const local = await s.make('local');
    commit(local, 'y.txt', 'local work');
    const res = await s.sweep.sweepProject('p1');
    expect(existsSync(pushed)).toBe(true);
    expect(existsSync(local)).toBe(false);
    expect(branchExists(s.repo, 'oide/local')).toBe(true);
    expect(res.removed).toHaveLength(1);
  });

  it('deletes nothing with Clean up worktrees set to Never', async () => {
    const s = setup({ cleanup: 'never' });
    const stray = join(s.root, 'stray');
    mkdirSync(stray, { recursive: true });
    const orphan = await s.make('orphan');
    expect(await s.sweep.sweepProject('p1')).toMatchObject({ removed: [], failed: 0 });
    expect(await s.sweep.sweep()).toEqual([]);
    expect(existsSync(stray)).toBe(true);
    expect(existsSync(orphan)).toBe(true);
    expect(s.swept).toEqual([]);
  });

  it('leaves a folder changed in the last hour, and runs at most once an hour per project', async () => {
    let now = Date.now();
    const s = setup({ now: () => now });
    const fresh = join(s.root, 'fresh');
    mkdirSync(fresh, { recursive: true });
    const [first] = await s.sweep.sweep();
    expect(first!.removed).toEqual([]);
    expect(existsSync(fresh)).toBe(true);
    // Still within the hour: no second pass, even though the folder is old enough by now.
    now += ORPHAN_MIN_AGE_MS / 2;
    expect(await s.sweep.sweep()).toEqual([]);
    now += ORPHAN_MIN_AGE_MS;
    const [later] = await s.sweep.sweep();
    expect(later!.removed).toHaveLength(1);
    expect(existsSync(fresh)).toBe(false);
  });
});
