import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary, Project } from '../../packages/protocol/src/index.js';
import { samePath } from '../../packages/git/src/index.js';
import { SETUP_TYPICAL_KEY } from '../../apps/desktop/src/main/services/setup-times.js';
import { cleanup, deleted, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Warm worktrees (docs/wiki/pages/git-worktrees.md › Warm worktrees) end to end: real repositories, the real services
 * and store, tools/fake-claude. A finished builder's worktree goes to the project's next builder with its ignored
 * files; every other case deletes and creates worktrees as before.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
/** Counts its runs in the ignored folder, as an install that finds its packages in place would. */
const SETUP = `node -e "const fs=require('fs');fs.mkdirSync('node_modules',{recursive:true});const f='node_modules/runs.txt';fs.writeFileSync(f,(fs.existsSync(f)?fs.readFileSync(f,'utf8'):'')+'x')"`;

async function harness(opts: Parameters<typeof startHarness>[0] = {}): Promise<Harness> {
  const h = await startHarness({ confirm: 'accept', ...opts });
  open.push(h);
  if (!dirs.includes(h.userData)) dirs.push(h.userData);
  return h;
}

async function project(h: Harness, opts: { /** null: no `.oide/setup`, so the lockfile install. */ setup?: string | null; agents?: Record<string, unknown> } = {}): Promise<{ repo: string; p: Project }> {
  const repo = makeRepo();
  dirs.push(repo);
  write(repo, '.gitignore', 'node_modules/\n.claude/settings.local.json\n');
  write(repo, '.oide/config.json', JSON.stringify({ version: 1, ...(opts.setup === null ? {} : { setup: opts.setup ?? SETUP }) }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'setup');
  await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario basic' }, agents: { cleanup: 'right-away', ...opts.agents } } });
  h.allowOpen(repo);
  return { repo, p: (await h.call('projects.open', { path: repo }))! };
}

function write(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

async function start(h: Harness, p: Project, title: string, extra: Record<string, unknown> = {}): Promise<AgentSummary> {
  const [a] = await h.call('agents.spawn', { projectId: p.id, title, goal: 'hi', mode: 'acceptEdits', strategy, ...extra });
  return waitFor(async () => {
    const s = (await h.call('agents.list', undefined)).find((x) => x.id === a!.id);
    return s?.status === 'has-question' && s;
  }, `${title} idle`);
}

/** Commit a change for the agent, merge it, and wait until its worktree was dealt with. */
async function mergeAndArchive(h: Harness, a: AgentSummary): Promise<AgentSummary> {
  write(a.worktreePath!, `${a.id}.txt`, 'work\n');
  git(a.worktreePath!, 'add', '-A');
  git(a.worktreePath!, 'commit', '-q', '-m', 'work');
  expect((await h.call('git.mergeLocal', { agentId: a.id })).ok).toBe(true);
  return gone(h, a.id);
}
const gone = (h: Harness, id: string) =>
  waitFor(async () => {
    const s = await h.call('agents.getArchived', { agentId: id });
    return s.archived?.worktreeRemoved === true && s;
  }, 'worktree dealt with');

const setupLabels = (h: Harness, id: string) => h.services.store.events.list(id, { limit: 500 }).flatMap((e) => (e.type === 'status' && e.detail?.startsWith('Setup:') ? [e.detail] : []));
const runs = (wt: string) => readFileSync(join(wt, 'node_modules/runs.txt'), 'utf8').length;
const same = (a: string | undefined, b: string | undefined) => !!a && !!b && samePath(a, b);

describe('warm worktrees', { timeout: 120_000 }, () => {
  it("B starts in merged A's folder, on a new branch from main: ignored files stay, A's changes and permissions do not; setup runs and says so", async () => {
    const h = await harness();
    const { repo, p } = await project(h);
    const a = await start(h, p, 'Agent A');
    const wt = a.worktreePath!;
    expect(setupLabels(h, a.id)).toEqual(['Setup: running .oide/setup']);
    write(wt, 'node_modules/marker.txt', 'from A');
    write(wt, '.claude/settings.local.json', '{"permissions":{"allow":["Bash(curl:*)"]}}');
    const archived = await mergeAndArchive(h, a);
    // A forgot the folder: nothing of it can read or delete what is B's from now on.
    expect(archived.worktreePath).toBeUndefined();
    expect(archived.resumeBlocked).toMatch(/cannot be resumed/);
    expect(git(repo, 'branch', '--list', a.branch!)).toBe('');
    expect(h.services.pool.ready(p.id)).toMatchObject([{ projectId: p.id, setupKey: expect.stringContaining('runs.txt') }]);
    expect(h.services.store.agents.archivedWorktrees(p.id)).toEqual([]);

    const b = await start(h, p, 'Agent B');
    expect(same(b.worktreePath, wt)).toBe(true);
    expect(b.branch).toBe('oide/agent-b');
    expect(git(wt, 'branch', '--show-current')).toBe('oide/agent-b');
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'main'));
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(wt, 'node_modules/marker.txt'), 'utf8')).toBe('from A');
    expect(existsSync(join(wt, '.claude/settings.local.json'))).toBe(false);
    expect(runs(wt)).toBe(2);
    expect(setupLabels(h, b.id)).toEqual(['Setup: updating dependencies (reused worktree)']);
    expect(h.services.pool.ready(p.id)).toEqual([]);

    // A back on the Wall and discarded, or deleted for good: B's folder stays.
    await h.call('agents.unarchive', { agentId: a.id });
    await h.call('agents.remove', { agentId: a.id, deleteWorktree: true });
    await h.call('agents.deletePermanently', { agentId: a.id });
    expect(existsSync(join(wt, '.git'))).toBe(true);
    expect(h.ctx.roots.list('worktree').some((r) => samePath(r, wt))).toBe(true);
    expect(h.emitErrors).toEqual([]);
  });

  it('a discarded agent leaves its worktree ready only with nothing uncommitted in it', async () => {
    const h = await harness();
    const { p } = await project(h);
    const [clean, dirty] = [await start(h, p, 'Clean'), await start(h, p, 'Dirty')];
    write(dirty.worktreePath!, 'half-done.txt', 'x');
    await h.call('agents.remove', { agentId: dirty.id, deleteWorktree: true });
    await deleted(h, dirty.worktreePath!);
    await h.call('agents.remove', { agentId: clean.id, deleteWorktree: true });
    expect(h.services.pool.paths(p.id).map((x) => samePath(x, clean.worktreePath!))).toEqual([true]);
  });

  it('a ready worktree that cannot be used: the agent starts in a fresh one, and the old one goes', async () => {
    const h = await harness();
    const { repo, p } = await project(h);
    const [a, b] = [await start(h, p, 'A'), await start(h, p, 'B')];
    await mergeAndArchive(h, a);
    await mergeAndArchive(h, b);
    expect(h.services.pool.ready(p.id)).toHaveLength(2);
    // A's folder is gone; git refuses B's (its checkout is broken).
    rmSync(a.worktreePath!, { recursive: true, force: true });
    const gitDir = git(b.worktreePath!, 'rev-parse', '--absolute-git-dir');
    writeFileSync(join(gitDir, 'index.lock'), '');

    const c = await start(h, p, 'C');
    expect(same(c.worktreePath, b.worktreePath)).toBe(false);
    expect(c.branch).toBe('oide/c');
    expect(git(c.worktreePath!, 'branch', '--show-current')).toBe('oide/c');
    expect(setupLabels(h, c.id)).toEqual(['Setup: running .oide/setup']);
    await h.services.pool.idle();
    await deleted(h, b.worktreePath!);
    expect(h.services.pool.paths(p.id)).toEqual([]);
    expect(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(2);
  });

  it("a setup that fails on what A left in the folder: B gets a fresh worktree, its setup runs there once, and A's folder goes", async () => {
    const h = await harness();
    const setup = `node -e "const fs=require('fs');if(fs.existsSync('node_modules/broken.txt')){console.log('EPERM: locked');process.exit(1)}fs.mkdirSync('node_modules',{recursive:true});fs.writeFileSync('node_modules/runs.txt','x')"`;
    const { repo, p } = await project(h, { setup });
    const a = await start(h, p, 'Agent A');
    write(a.worktreePath!, 'node_modules/broken.txt', 'x');
    await mergeAndArchive(h, a);
    expect(h.services.pool.ready(p.id)).toHaveLength(1);

    const b = await start(h, p, 'Agent B');
    expect(setupLabels(h, b.id)).toEqual(['Setup: updating dependencies (reused worktree)', 'Setup: running .oide/setup']);
    expect(same(b.worktreePath, a.worktreePath)).toBe(false);
    expect(git(b.worktreePath!, 'branch', '--show-current')).toBe(b.branch);
    expect(git(b.worktreePath!, 'status', '--porcelain')).toBe('');
    expect(runs(b.worktreePath!)).toBe(1);
    expect(h.services.store.events.list(b.id, { limit: 500 }).some((e) => e.type === 'stderr' && /Starting again in a fresh one/.test(e.text))).toBe(true);
    await h.services.pool.idle();
    await deleted(h, a.worktreePath!);
    expect(h.services.pool.paths(p.id)).toEqual([]);
    // B's only: the branch made in the reused folder went with it.
    expect(git(repo, 'branch', '--list', 'oide/*', '--format=%(refname:short)')).toBe(b.branch);
    expect(h.ctx.roots.list('worktree').filter((r) => samePath(r, a.worktreePath!))).toEqual([]);
    // B's own worktree is whole: it may be kept in turn.
    await mergeAndArchive(h, b);
    expect(h.services.pool.ready(p.id).map((e) => samePath(e.path, b.worktreePath!))).toEqual([true]);
  });

  it('a setup that fails in the fresh worktree too ends the launch, after one more try only', async () => {
    const h = await harness();
    const flag = join(h.userData, 'break-setup');
    const { p } = await project(h, { setup: `node -e "process.exit(require('fs').existsSync(${JSON.stringify(flag.replace(/\\/g, '/')).replace(/"/g, "'")})?1:0)"` });
    const a = await start(h, p, 'A');
    await mergeAndArchive(h, a);
    writeFileSync(flag, '');
    const [b] = await h.call('agents.spawn', { projectId: p.id, title: 'B', goal: 'hi', mode: 'acceptEdits', strategy });
    const failed = await waitFor(async () => {
      const s = (await h.call('agents.list', undefined)).find((x) => x.id === b!.id);
      return s?.status === 'error' && s;
    }, 'setup failed');
    expect(setupLabels(h, b!.id)).toHaveLength(2);
    expect(existsSync(failed.worktreePath!)).toBe(true);
    expect(same(failed.worktreePath, a.worktreePath)).toBe(false);
    // Fixed: Resume runs the setup again in the worktree it has.
    rmSync(flag);
    await h.call('agents.resume', { agentId: b!.id });
    const back = await waitFor(async () => {
      const s = (await h.call('agents.list', undefined)).find((x) => x.id === b!.id);
      return s?.status === 'has-question' && s;
    }, 'B resumed');
    expect(same(back.worktreePath, failed.worktreePath)).toBe(true);
  });

  it('Clean up After 7 days (the default): a merged worktree stays its agent’s, and the start after 7 days hands it on', async () => {
    let h = await harness();
    const { p } = await project(h, { agents: { cleanup: 'after-7-days' } });
    const a = await start(h, p, 'A');
    write(a.worktreePath!, 'a.txt', 'work\n');
    git(a.worktreePath!, 'add', '-A');
    git(a.worktreePath!, 'commit', '-q', '-m', 'work');
    expect((await h.call('git.mergeLocal', { agentId: a.id })).ok).toBe(true);
    const arch = await h.call('agents.getArchived', { agentId: a.id });
    expect(arch.archived).toMatchObject({ reason: 'merged', worktreeRemoved: false });
    expect(same(arch.worktreePath, a.worktreePath)).toBe(true);
    expect(h.services.pool.paths(p.id)).toEqual([]);
    const key = h.services.store.ui.kv.keys().find((k) => k.startsWith('wtcleanup:'))!;
    expect(h.services.store.ui.kv.get(key)).toMatchObject({ reason: 'merged' });
    h.services.store.ui.kv.set(key, { at: Date.now() - 8 * 24 * 60 * 60_000, reason: 'merged' });
    const { userData } = h;
    await open.pop()!.close();

    h = await harness({ userData });
    await waitFor(() => h.services.pool.ready(p.id).length === 1, 'the start sweep kept it');
    expect(existsSync(a.worktreePath!)).toBe(true);
    const b = await start(h, p, 'B');
    expect(same(b.worktreePath, a.worktreePath)).toBe(true);
    expect(runs(b.worktreePath!)).toBe(2);
  });

  it('off (0): worktrees are created and deleted as before', async () => {
    const h = await harness();
    const { p } = await project(h);
    await h.call('settings.update', { patch: { agents: { worktrees: { pool: { [p.id]: 0 } } } } });
    const a = await start(h, p, 'A');
    const archived = await mergeAndArchive(h, a);
    await deleted(h, a.worktreePath!);
    expect(same(archived.worktreePath, a.worktreePath)).toBe(true);
    const b = await start(h, p, 'B');
    expect(same(b.worktreePath, a.worktreePath)).toBe(false);
    expect(runs(b.worktreePath!)).toBe(1);
  });

  it('survives a restart, is no leftover, and goes when the size is lowered or the project is removed', async () => {
    let h = await harness();
    const { p } = await project(h);
    const agents = [await start(h, p, 'A'), await start(h, p, 'B'), await start(h, p, 'C')];
    for (const a of agents) await mergeAndArchive(h, a);
    // Two by default: the third had no room.
    const kept = agents.slice(0, 2).map((a) => a.worktreePath!);
    await deleted(h, agents[2]!.worktreePath!);
    const { userData } = h;
    await open.pop()!.close();

    h = await harness({ userData });
    expect(h.services.pool.ready(p.id).map((e) => kept.some((k) => samePath(k, e.path)))).toEqual([true, true]);
    // The orphan scan runs in the background after start: its notices are known once it is done.
    await h.services.startupCleanup;
    expect(h.services.notices.filter((n) => /orphaned/.test(n.message))).toEqual([]);
    expect((await h.call('git.worktrees', { projectId: p.id })).filter((w) => w.orphaned)).toEqual([]);
    expect(await h.call('git.leftovers', { projectId: p.id })).toMatchObject({ rows: [], ready: 2 });
    expect((await h.services.git.pruneOrphans(p.id)).removed).toEqual([]);
    expect(kept.every((k) => existsSync(k))).toBe(true);

    // Lowered: the oldest goes.
    await h.call('settings.update', { patch: { agents: { worktrees: { pool: { [p.id]: 1 } } } } });
    await h.services.pool.idle();
    await deleted(h, kept[0]!);
    expect(existsSync(kept[1]!)).toBe(true);
    expect((await h.call('git.leftovers', { projectId: p.id })).ready).toBe(1);

    await h.call('projects.remove', { projectId: p.id });
    await deleted(h, kept[1]!);
    expect(h.services.pool.paths(p.id)).toEqual([]);
  });

  it('a worktree whose setup failed is never kept', async () => {
    const h = await harness();
    const { p } = await project(h, { setup: 'node -e "process.exit(3)"' });
    const [a] = await h.call('agents.spawn', { projectId: p.id, title: 'A', goal: 'hi', mode: 'acceptEdits', strategy });
    const failed = await waitFor(async () => {
      const s = (await h.call('agents.list', undefined)).find((x) => x.id === a!.id);
      return s?.status === 'error' && s;
    }, 'setup failed');
    await h.call('agents.remove', { agentId: a!.id, deleteWorktree: true });
    await deleted(h, failed.worktreePath!);
    expect(h.services.pool.paths(p.id)).toEqual([]);
  });

  it('reviewers, artifact agents, project-folder agents and archived-as-done ones neither take a ready worktree nor leave one', async () => {
    const h = await harness();
    const { p } = await project(h);
    const a = await start(h, p, 'A');
    await mergeAndArchive(h, a);
    const ready = () => h.services.pool.ready(p.id).map((e) => e.path);
    expect(ready()).toHaveLength(1);

    const inFolder = await start(h, p, 'In the project folder', { workIn: 'project-folder' });
    expect(same(inFolder.worktreePath, p.path)).toBe(true);
    await h.call('agents.remove', { agentId: inFolder.id, deleteWorktree: true });
    expect(existsSync(join(p.path, 'README.md'))).toBe(true);

    const builder = { projectId: p.id, title: 'Review: X', goal: 'review', mode: 'default' as const, strategy, workIn: 'worktree-from-main' as const };
    const [r] = await h.services.agents.spawn({ ...builder, reviewOf: a.id, baseRef: 'main' }, { reviewer: true });
    const reviewer = await waitFor(() => h.services.agents.supervisor.get(r!.id)?.worktreePath && h.services.agents.supervisor.get(r!.id), 'reviewer worktree');
    expect(ready().some((x) => samePath(x, reviewer.worktreePath!))).toBe(false);
    // An artifact's retrieval agent: its worktree is thrown away too.
    const [t] = await h.services.agents.spawn({ ...builder, title: 'Retrieve X' }, { throwaway: true });
    const retrieval = await waitFor(() => h.services.agents.supervisor.get(t!.id)?.worktreePath && h.services.agents.supervisor.get(t!.id), 'retrieval worktree');
    expect(ready().some((x) => samePath(x, retrieval.worktreePath!))).toBe(false);
    for (const x of [reviewer, retrieval]) {
      await h.services.agents.archiveAgent(x.id, { reason: 'completed', deleteWorktree: true });
      await deleted(h, x.worktreePath!);
    }
    // Discarded with a clean tree, neither is a builder's.
    const [t2] = await h.services.agents.spawn({ ...builder, title: 'Retrieve Y' }, { throwaway: true });
    const retrieval2 = await waitFor(() => h.services.agents.supervisor.get(t2!.id)?.worktreePath && h.services.agents.supervisor.get(t2!.id), 'retrieval worktree');
    await h.services.agents.remove(t2!.id, true);
    await deleted(h, retrieval2.worktreePath!);
    const [r2] = await h.services.agents.spawn({ ...builder, reviewOf: a.id, baseRef: 'main' }, { reviewer: true });
    const second = await waitFor(() => h.services.agents.supervisor.get(r2!.id)?.worktreePath && h.services.agents.supervisor.get(r2!.id), 'reviewer worktree');
    await h.services.agents.remove(r2!.id, true);
    await deleted(h, second.worktreePath!);
    expect(ready()).toHaveLength(1);
  });

  it('main loses its lockfile: a ready worktree goes with the dependencies installed for it, and the next agent has none of them', async () => {
    const h = await harness();
    const { repo, p } = await project(h, { setup: null });
    write(repo, 'package.json', JSON.stringify({ name: 'x', version: '1.0.0' }));
    write(repo, 'package-lock.json', JSON.stringify({ name: 'x', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '1.0.0' } } }));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'lockfile');
    const a = await start(h, p, 'A');
    write(a.worktreePath!, 'node_modules/old.txt', 'installed');
    await mergeAndArchive(h, a);
    expect(h.services.pool.ready(p.id)).toMatchObject([{ setupKey: expect.stringContaining('npm ci|') }]);

    mkdirSync(join(repo, 'web'));
    git(repo, 'mv', 'package-lock.json', 'web/package-lock.json');
    git(repo, 'commit', '-q', '-m', 'the lockfile moves');
    const b = await start(h, p, 'B');
    expect(same(b.worktreePath, a.worktreePath)).toBe(false);
    expect(existsSync(join(b.worktreePath!, 'node_modules'))).toBe(false);
    await h.services.pool.idle();
    await deleted(h, a.worktreePath!);
    expect(h.services.pool.paths(p.id)).toEqual([]);
  });

  it('Max running 1, its one slot held by an Autopilot builder: the next cards still get ready worktrees, and the next start takes one, prewarmed', async () => {
    const clock = { now: Date.now() };
    const h = await harness({ autopilotNow: () => clock.now });
    const { p } = await project(h, { agents: { maxRunning: 1, autopilot: { triage: false } } });
    // The builder waits on the person: in Auto (Autopilot) that is a command the classifier blocks past its
    // third block, which the CLI then leaves to the person (real-auto-denied-repeated.jsonl). It holds the slot.
    await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario auto-denials' } } });
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    await h.call('artifacts.boardApply', { id: board.id, ops: ['One', 'Two', 'Three'].map((title) => ({ op: 'add_card' as const, title, column: 'Approved', body: 'hi' })) });
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });

    const builder = await waitFor(async () => (await h.call('agents.list', undefined)).find((a) => a.status === 'needs-permission' && a.pendingPermission), 'the builder holds the only slot');
    const ready = () => h.services.pool.ready(p.id);
    await waitFor(() => ready().length === 2, 'two worktrees prepared without a free slot');
    expect((await h.services.autopilot.status()).boards.find((b) => b.boardId === board.id)).toMatchObject({ holding: 'no_slot', eligible: 2 });
    expect(h.services.agents.supervisor.runningCount()).toBe(1);
    const first = ready()[0]!.path;

    // The builder ends its turn: the next card starts in a ready worktree.
    const before = new Set((await h.call('agents.list', undefined)).map((a) => a.id));
    await h.call('agents.answerPermission', { agentId: builder.id, answer: { requestId: builder.pendingPermission!.requestId, behavior: 'deny' } });
    await waitFor(async () => (await h.call('agents.list', undefined)).find((a) => a.id === builder.id)?.status === 'has-question', 'the builder ends its turn');
    clock.now += 61_000;
    await h.services.autopilot.evaluate();
    const next = await waitFor(async () => (await h.call('agents.list', undefined)).find((a) => !before.has(a.id) && a.worktreePath), 'the next Autopilot agent');
    expect(same(next.worktreePath, first)).toBe(true);
    const hows = () => (h.services.store.ui.kv.get(SETUP_TYPICAL_KEY(p.id)) as { recent: Array<{ how: string }> } | undefined)?.recent.map((r) => r.how) ?? [];
    await waitFor(() => hows().length === 2, 'its setup recorded');
    expect(hows()).toEqual(['fresh', 'prewarmed']);
    // Never more than Keep up to 2.
    expect(h.services.pool.paths(p.id).length).toBeLessThanOrEqual(2);
    expect(h.emitErrors).toEqual([]);
  });

  it('prepares worktrees ahead for the cards Autopilot will start: the next start takes one, and a lockfile change on main refreshes the rest', async () => {
    const clock = { now: Date.now() };
    let h = await harness({ autopilotNow: () => clock.now });
    // Once the flag file is there, a setup says where it runs and does not end.
    const hang = join(h.userData, 'hang-setup');
    const js = `'${hang.split(sep).join('/')}'`;
    const setup = SETUP.replace("const f=", `if(fs.existsSync(${js})){fs.writeFileSync(${js}+'.seen',process.cwd());setTimeout(()=>{},60000)}const f=`);
    const { repo, p } = await project(h, { setup, agents: { maxRunning: 3, autopilot: { triage: false } } });
    write(repo, 'yarn.lock', 'one\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'lockfile');
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    await h.call('artifacts.boardApply', { id: board.id, ops: ['One', 'Two', 'Three', 'Four'].map((title) => ({ op: 'add_card' as const, title, column: 'Approved', body: 'hi' })) });
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });

    // The first card starts at once, in a worktree of its own. The others wait for the pace, with two slots free.
    const ready = () => h.services.pool.ready(p.id);
    await waitFor(() => ready().length === 2, 'two worktrees prepared');
    expect(await h.call('git.readyWorktrees', { projectId: p.id })).toEqual({ projectId: p.id, ready: 2, preparing: false });
    const [first, second] = ready().map((e) => e.path) as [string, string];
    expect([runs(first), runs(second)]).toEqual([1, 1]);
    expect(git(first, 'branch', '--show-current')).toBe('');
    expect(git(first, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'main'));
    expect((await h.call('git.leftovers', { projectId: p.id })).rows.filter((r) => r.path && samePath(r.path, first))).toEqual([]);

    const before = new Set((await h.call('agents.list', undefined)).map((a) => a.id));
    clock.now += 61_000;
    await h.services.autopilot.evaluate();
    const next = await waitFor(async () => (await h.call('agents.list', undefined)).find((a) => !before.has(a.id) && a.worktreePath), 'the next Autopilot agent');
    expect(same(next.worktreePath, first)).toBe(true);
    await waitFor(() => setupLabels(h, next.id).length > 0, 'its setup');
    expect(setupLabels(h, next.id)).toEqual(['Setup: updating dependencies (reused worktree)']);

    const key = ready().find((e) => samePath(e.path, second))!.setupKey;
    write(repo, 'yarn.lock', 'two\n');
    git(repo, 'commit', '-qam', 'a new dependency');
    h.services.git.changed(p.id);
    await h.call('settings.update', { patch: { agents: { maxRunning: 2 } } });
    await waitFor(() => ready().some((e) => samePath(e.path, second) && e.setupKey !== key), 'the ready worktree refreshed');
    expect(readFileSync(join(second, 'yarn.lock'), 'utf8').trim()).toBe('two');
    expect(runs(second)).toBe(2);

    // Quit in the middle of a preparation: what it left is deleted at the next start, never handed out.
    writeFileSync(hang, '');
    write(repo, 'yarn.lock', 'three\n');
    git(repo, 'commit', '-qam', 'another dependency');
    h.services.git.changed(p.id);
    await h.call('settings.update', { patch: { agents: { maxRunning: 3 } } });
    await waitFor(() => existsSync(`${hang}.seen`), 'a setup that does not end');
    expect(h.services.pool.status(p.id).preparing).toBe(true);
    await h.call('autopilot.pause', { paused: true });
    const { userData } = h;
    await open.pop()!.close();
    const half = readFileSync(`${hang}.seen`, 'utf8');
    expect(existsSync(half)).toBe(true);
    h = await harness({ userData, autopilotNow: () => clock.now });
    expect(ready().some((e) => samePath(e.path, half))).toBe(false);
    await h.services.pool.idle();
    await deleted(h, half);
    expect(h.services.pool.paths(p.id).some((x) => samePath(x, half))).toBe(false);
    expect(h.emitErrors).toEqual([]);
  });
});
