import { describe, expect, it } from 'vitest';
import type { Project, UserMessage } from '@oide/protocol';
import { defaultSettings, openStore, type Store } from '@oide/store';
import { AgentsService } from './agents.js';

/** One run of oIDE on this database. No slot is free, so a queued agent stays queued and no process starts. */
function run(db: Store, project: Project): AgentsService {
  const settings = defaultSettings();
  settings.agents.maxRunning = 0;
  return new AgentsService({
    ctx: {
      log: { debug() {}, info() {}, warn() {}, error() {} },
      emit: () => true,
      userDataDir: '/app-data',
      agentEvents: { push() {} },
      roots: { add: () => {}, remove: () => {}, list: () => [] },
      getWindow: () => undefined,
    } as never,
    store: db,
    settings: { get: () => settings, onChange: () => () => {}, forProject: async () => settings } as never,
    modelKeys: {} as never,
    worktrees: {} as never,
    mcp: { unregisterAgent: async () => {} } as never,
    projects: { get: () => project, require: () => project } as never,
    cli: {} as never,
    platform: { notify: () => {}, setAttention: () => {} } as never,
  });
}

describe('AgentsService: messages held for a queued agent', () => {
  it('are in the database, come back with the agent after a restart, and go with it', async () => {
    const db = openStore(':memory:');
    const project = { ...db.projects.open('/code/demo', { name: 'demo' }), trusted: true } as Project;
    const first: UserMessage = { kind: 'text', text: 'first' };
    const second: UserMessage = { kind: 'command', command: '/compact' };

    const [a] = await run(db, project).supervisor.spawn({ projectId: project.id, title: 'Queued', goal: 'Do it.', mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    const before = run(db, project);
    await before.restore();
    before.supervisor.send(a!.id, first);
    expect(db.agents.held(a!.id).messages).toEqual([first]);

    const after = run(db, project);
    await after.restore();
    expect(after.supervisor.get(a!.id)?.status).toBe('queued');
    // The one from before the restart is still ahead of a new one.
    after.supervisor.send(a!.id, second);
    expect(db.agents.held(a!.id).messages).toEqual([first, second]);

    await after.supervisor.remove(a!.id);
    expect(db.database.db.prepare('SELECT COUNT(*) AS n FROM held_messages').get()).toEqual({ n: 0 });
    db.close();
  });
});
