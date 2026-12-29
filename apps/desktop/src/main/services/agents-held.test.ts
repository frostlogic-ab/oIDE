import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AttachmentProvider } from '@oide/agent-core';
import { pathKey } from '@oide/git';
import type { MessageAttachment, Project, UserMessage } from '@oide/protocol';
import { defaultSettings, openStore, type Store } from '@oide/store';
import { AgentsService } from './agents.js';

/** One run of oIDE on this database. No slot is free, so a queued agent stays queued and no process starts. */
function run(db: Store, project: Project, picked = new Set<string>()): AgentsService {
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
    picked,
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

describe("AgentsService: the goal's attachments of an agent that has not started", () => {
  const goal = (project: Project, attachments: MessageAttachment[]) => ({ projectId: project.id, title: 'Queued', goal: 'Do it.', mode: 'default' as const, strategy: { kind: 'single' as const, lead: { model: 'sonnet' } }, attachments });
  const image: MessageAttachment = { kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=', name: 'shot.png' };
  /** What the supervisor holds for its first launch, and the copy that launch makes. */
  const inside = (s: AgentsService) => s.supervisor as unknown as { agents: Map<string, { firstAttachments?: MessageAttachment[] }>; deps: { attachments: AttachmentProvider } };

  it('are in the database after the spawn, come back after a restart and from the archive, and go with it', async () => {
    const db = openStore(':memory:');
    const project = { ...db.projects.open('/code/demo', { name: 'demo' }), trusted: true } as Project;
    const attachments: MessageAttachment[] = [image, { kind: 'file', path: '/picked/notes.txt', name: 'notes.txt', size: 5 }];
    const [a] = await run(db, project).supervisor.spawn(goal(project, attachments));
    const id = a!.id;
    expect(db.agents.goalAttachments(id).attachments).toEqual(attachments);
    expect(db.agents.get(id)!.spec.attachments).toBeUndefined();

    const after = run(db, project);
    await after.restore();
    expect(inside(after).agents.get(id)!.firstAttachments).toEqual(attachments);

    await after.supervisor.stop(id);
    await after.supervisor.archive(id, { reason: 'archived-by-user' });
    const later = run(db, project);
    await later.restore();
    await later.unarchive(id);
    expect(inside(later).agents.get(id)!.firstAttachments).toEqual(attachments);

    await later.supervisor.remove(id);
    expect(db.database.db.prepare('SELECT COUNT(*) AS n FROM goal_attachments').get()).toEqual({ n: 0 });
    db.close();
  });

  it('after a restart, only the files picked for this agent are copied, and the session list stays empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oide-goal-files-'));
    const db = openStore(':memory:');
    try {
      const project = { ...db.projects.open('/code/demo', { name: 'demo' }), trusted: true } as Project;
      const [notes, other, secret] = ['notes.txt', 'other.txt', 'secret.txt'].map((name): MessageAttachment & { kind: 'file' } => {
        writeFileSync(join(dir, name), 'hello');
        return { kind: 'file', path: join(dir, name), name, size: 5 };
      });
      const cwd = join(dir, 'worktree');
      mkdirSync(cwd);
      const before = run(db, project, new Set([notes!, other!].map((f) => pathKey(f.path))));
      const [a] = await before.supervisor.spawn(goal(project, [notes!, secret!]));
      await before.supervisor.spawn(goal(project, [other!]));

      const picked = new Set<string>();
      const after = run(db, project, picked);
      await after.restore();
      const copy = (file: MessageAttachment) => inside(after).deps.attachments.materialize({ agentId: a!.id, projectId: project.id, cwd, attachments: [file] });
      await expect(copy(notes!)).resolves.toMatchObject([{ name: 'notes.txt', path: expect.stringContaining('.oide/attachments/') }]);
      // Never picked, and picked for another agent.
      await expect(copy(secret!)).rejects.toThrow(/only files you attach/);
      await expect(copy(other!)).rejects.toThrow(/only files you attach/);
      expect(readdirSync(join(cwd, '.oide', 'attachments'))).toHaveLength(1);
      expect(picked.size).toBe(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
