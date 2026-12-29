import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ORCHESTRATOR_HOME_ID, type AgentEvent, type Project } from '@oide/protocol';
import { MIGRATIONS, openDatabase, openStore } from '@oide/store';
import { cleanup, makeRepo, startHarness, tempDir, waitFor, type Harness } from '../../../../../test/integration/harness.js';

/**
 * The orchestrator's home (ADR 0059, amendment 2026-12-29) on main's real services, its real router and the fake CLI: a
 * reserved row in `projects` that nothing of the person's reaches.
 */

const dirs: string[] = [];
const running: Harness[] = [];
const dir = (path: string) => (dirs.push(path), path);

afterEach(async () => {
  while (running.length) await running.pop()!.close();
  cleanup(...dirs.splice(0));
}, 60_000);

async function boot(userData = dir(tempDir('oide-orch-home-'))): Promise<Harness> {
  const h = await startHarness({ userData, confirm: 'accept', trust: true });
  running.push(h);
  return h;
}
async function quit(h: Harness): Promise<void> {
  running.splice(running.indexOf(h), 1);
  await h.close();
}
async function openRepo(h: Harness): Promise<Project> {
  const repo = dir(makeRepo());
  h.allowOpen(repo);
  return (await h.call('projects.open', { path: repo }))!;
}

const status = (h: Harness) => h.call('orchestrator.status', undefined);
const idle = (h: Harness) => waitFor(async () => (await status(h)).state === 'idle', 'the orchestrator to be idle');
/** Its whole thread, oldest first. */
const thread = async (h: Harness): Promise<AgentEvent[]> => (await h.call('orchestrator.thread', { limit: 1_000 })).events.reverse();
const said = (events: AgentEvent[]) => events.flatMap((e) => (e.type === 'user-text' ? [e.text] : []));

async function ask(h: Harness, text: string): Promise<void> {
  const replies = () => h.eventsOf('orchestrator.event').filter((e) => e.kind === 'reply').length;
  const before = replies();
  await h.call('orchestrator.send', { text, source: 'text' });
  await waitFor(() => replies() > before, `an answer to “${text}”`);
  await idle(h);
}

/** Every project the window was ever told about. */
const announced = (h: Harness) => h.eventsOf('projects.changed').flat().map((p) => p.id);

/**
 * The same profile as an oIDE from before the home left it: the orchestrator's agent filed under `projectId`, no reserved
 * row, and the schema at version 25 (migration 26 moves rows only, so taking its rows and its mark back is exact).
 */
function asBefore(userData: string, projectId: string): void {
  const old = openDatabase(join(userData, 'oide.db'), { migrations: MIGRATIONS });
  old.db.prepare("UPDATE agents SET project_id = ?, spec = json_set(spec, '$.projectId', ?), summary = json_set(summary, '$.projectId', ?) WHERE project_id = ?").run(projectId, projectId, projectId, ORCHESTRATOR_HOME_ID);
  old.db.prepare('UPDATE flow_events SET project_id = ? WHERE project_id = ?').run(projectId, ORCHESTRATOR_HOME_ID);
  old.db.prepare('DELETE FROM projects WHERE id = ?').run(ORCHESTRATOR_HOME_ID);
  old.db.prepare('DELETE FROM schema_migrations WHERE version >= 26').run();
  old.close();
}

describe("the orchestrator's home", { timeout: 90_000 }, () => {
  it('on a profile without projects it answers, and no list or event names its home', async () => {
    const h = await boot();
    await ask(h, 'What can you do?');
    expect(said(await thread(h))).toEqual(['What can you do?']);
    const { agentId } = await status(h);
    expect(h.services.agents.supervisor.get(agentId!)!.projectId).toBe(ORCHESTRATOR_HOME_ID);

    expect(await h.call('projects.list', undefined)).toEqual([]);
    const p = await openRepo(h);
    await h.call('projects.trust', { projectId: p.id, trusted: false });
    expect((await h.call('projects.list', undefined)).map((x) => x.id)).toEqual([p.id]);
    await h.call('projects.remove', { projectId: p.id });
    expect(announced(h)).toContain(p.id);
    expect(announced(h)).not.toContain(ORCHESTRATOR_HOME_ID);
    expect(h.emitErrors).toEqual([]);
  });

  it('a database from before: the same agent resumes, with its thread as it was', async () => {
    const first = await boot();
    const p = await openRepo(first);
    await ask(first, 'Remember the blue door.');
    const agentId = (await status(first)).agentId!;
    const sessionId = first.services.agents.supervisor.get(agentId)!.sessionId!;
    const before = await thread(first);
    await quit(first);
    asBefore(first.userData, p.id);
    const stored = openDatabase(join(first.userData, 'oide.db'), { migrations: MIGRATIONS.filter((m) => m.version < 26) });
    const EVENTS = 'SELECT * FROM events WHERE agent_id = ? ORDER BY seq';
    const old = stored.db.prepare(EVENTS).all(agentId);
    expect(stored.db.prepare('SELECT project_id FROM agents WHERE id = ?').get(agentId)).toEqual({ project_id: p.id });
    stored.close();
    expect(old.length).toBeGreaterThan(0);

    const h = await boot(first.userData);
    expect((await h.call('projects.list', undefined)).map((x) => x.id)).toEqual([p.id]);
    // Row for row what the older oIDE stored, raw lines too.
    expect(h.services.store.database.db.prepare(EVENTS).all(agentId).slice(0, old.length)).toEqual(old);
    expect((await thread(h)).slice(0, before.length)).toEqual(before);
    await ask(h, 'Which door?');
    expect((await status(h)).agentId).toBe(agentId);
    expect(h.services.agents.supervisor.get(agentId)).toMatchObject({ projectId: ORCHESTRATOR_HOME_ID, sessionId });
    const after = await thread(h);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(said(after)).toEqual(['Remember the blue door.', 'Which door?']);
    expect(announced(h)).not.toContain(ORCHESTRATOR_HOME_ID);
  });

  it('removing a project while it runs leaves its agent and thread', async () => {
    const h = await boot();
    const p = await openRepo(h);
    await ask(h, 'Hello.');
    const { agentId } = await status(h);
    const before = await thread(h);
    await h.call('projects.remove', { projectId: p.id });
    expect(await h.call('projects.list', undefined)).toEqual([]);
    expect(await status(h)).toMatchObject({ agentId, state: 'idle' });
    expect(await thread(h)).toEqual(before);
    await ask(h, 'Still there?');
    expect((await status(h)).agentId).toBe(agentId);
    expect(said(await thread(h))).toEqual(['Hello.', 'Still there?']);
  });

  it('cannot be trusted, removed, deleted or opened through projects.*', async () => {
    const h = await boot();
    await ask(h, 'Hello.');
    const projectId = ORCHESTRATOR_HOME_ID;
    expect(await h.fails('projects.trust', { projectId, trusted: true })).toBe('not_found');
    expect(await h.fails('projects.remove', { projectId })).toBe('not_found');
    expect(await h.fails('projects.delete', { projectId, confirmName: 'Orchestrator' })).toBe('not_found');
    const home = h.services.store.projects.orchestratorHome(h.services.agents.orchestratorRoot);
    const inside = join(home.path, 'work');
    mkdirSync(inside, { recursive: true });
    for (const path of [home.path, inside]) {
      h.allowOpen(path);
      expect(await h.fails('projects.open', { path })).toBe('forbidden_path');
      expect(await h.fails('projects.initFolder', { path, commitFiles: true })).toBe('forbidden_path');
      expect(existsSync(join(path, '.git'))).toBe(false);
    }
    expect(home.trusted).toBe(false);
    expect(await h.call('projects.list', undefined)).toEqual([]);
    expect(await status(h)).toMatchObject({ state: 'idle' });
    await quit(h);
    const store = openStore(join(h.userData, 'oide.db'));
    expect(store.database.db.prepare('SELECT trusted FROM projects WHERE id = ?').get(projectId)).toEqual({ trusted: 0 });
    store.close();
  });
});
