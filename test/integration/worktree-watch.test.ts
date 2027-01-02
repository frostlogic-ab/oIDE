import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import type { AgentSummary, Project } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, tempDir, waitFor, type Harness } from './harness.js';

/**
 * Which worktrees are watched (docs/wiki/pages/git-worktrees.md): an agent's own from its start and again after a
 * restart, so a file changed by anyone refreshes its diff counts; not while it is archived, unless another agent works
 * there; none in a project that is not trusted.
 */

let open: Harness | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await open?.close().catch(() => undefined);
  open = undefined;
  cleanup(...dirs.splice(0));
});

/** Stands in for the file watcher process: the folders watched now, each with its change callback. */
async function start(userData: string, trust = true) {
  const watched = new Map<string, (paths: string[] | null) => void>();
  open = await startHarness({
    userData,
    trust,
    confirm: 'accept',
    watch: async (dir, onChange) => {
      watched.set(dir, onChange);
      return { unsubscribe: async () => void watched.delete(dir) };
    },
  });
  return { h: open, watched };
}

const agent = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);

async function spawn(h: Harness): Promise<AgentSummary> {
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  await h.call('settings.update', { patch: { agents: { worktrees: { pool: { [project.id]: 0 } } } } });
  return spawnIn(h, project);
}

async function spawnIn(h: Harness, project: Pick<Project, 'id'>): Promise<AgentSummary> {
  const [a] = await h.call('agents.spawn', { projectId: project.id, title: 'Say hello', goal: 'Say hello', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
  return waitFor(async () => {
    const s = await agent(h, a!.id);
    return s?.status === 'turn-ended' && s;
  }, 'the turn to end');
}

const addsAFile = async (h: Harness, watched: Map<string, (paths: string[] | null) => void>, a: AgentSummary, name: string, files: number) => {
  const path = join(a.worktreePath!, name);
  writeFileSync(path, 'one\n');
  watched.get(a.worktreePath!)!([path]);
  await waitFor(async () => (await agent(h, a.id))?.diff?.files === files, `${files} changed files`);
};

it('a new agent’s worktree is watched, also after a restart, and let go when it is deleted', async () => {
  const userData = tempDir('oide-int-data-');
  dirs.push(userData);
  const first = await start(userData);
  const a = await spawn(first.h);
  expect([...first.watched.keys()]).toContain(a.worktreePath);
  await addsAFile(first.h, first.watched, a, 'by-hand.txt', 1);
  await first.h.close();

  const second = await start(userData);
  expect([...second.watched.keys()]).toContain(a.worktreePath);
  await addsAFile(second.h, second.watched, a, 'later.txt', 2);
  await second.h.call('agents.remove', { agentId: a.id, deleteWorktree: true });
  await waitFor(() => !second.watched.has(a.worktreePath!), 'the worktree to be let go');
}, 60_000);

it('an agent archived with its worktree kept is not watched until it is unarchived; the project folder still is', async () => {
  const userData = tempDir('oide-int-data-');
  dirs.push(userData);
  const { h, watched } = await start(userData);
  const a = await spawn(h);
  const project = (await h.call('projects.list', undefined)).find((p) => p.id === a.projectId)!;
  expect([...watched.keys()].sort()).toEqual([project.path, a.worktreePath!].sort());

  const archived = await h.call('agents.archive', { agentId: a.id });
  expect(archived.archived?.worktreeRemoved).toBe(false);
  await waitFor(() => !watched.has(a.worktreePath!), 'the worktree to be let go');
  expect([...watched.keys()]).toEqual([project.path]);
  // Its files still open.
  expect(existsSync(a.worktreePath!)).toBe(true);
  expect(h.ctx.roots.list('worktree')).toContain(a.worktreePath);

  await h.call('agents.unarchive', { agentId: a.id });
  expect([...watched.keys()]).toContain(a.worktreePath);
  await addsAFile(h, watched, a, 'by-hand.txt', 1);
}, 60_000);

it('a folder two agents work in stays watched until both are archived', async () => {
  const userData = tempDir('oide-int-data-');
  dirs.push(userData);
  const first = await start(userData);
  const a = await spawn(first.h);
  const b = await spawnIn(first.h, { id: a.projectId });
  await first.h.close();
  const db = new DatabaseSync(join(userData, 'oide.db'));
  db.prepare("UPDATE agents SET worktree_path = ?, summary = json_set(summary, '$.worktreePath', ?) WHERE id = ?").run(a.worktreePath!, a.worktreePath!, b.id);
  db.close();

  const { h, watched } = await start(userData);
  expect((await agent(h, b.id))?.worktreePath).toBe(a.worktreePath);
  await h.call('agents.archive', { agentId: a.id });
  await addsAFile(h, watched, { ...b, worktreePath: a.worktreePath! }, 'by-hand.txt', 1);
  await h.call('agents.archive', { agentId: b.id });
  await waitFor(() => !watched.has(a.worktreePath!), 'the worktree to be let go');
}, 60_000);

it('nothing is watched in a project that is not trusted', async () => {
  const userData = tempDir('oide-int-data-');
  dirs.push(userData);
  const { h, watched } = await start(userData, false);
  await spawn(h);
  expect([...watched.keys()]).toEqual([]);
}, 60_000);
