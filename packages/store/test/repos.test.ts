import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { ORCHESTRATOR_HOME_ID, type AgentSummary, type CustomServer, type InstalledExtension, type MessageAttachment, type UserMessage } from '@oide/protocol';
import { join } from 'node:path';
import { EventsRepo, MIGRATIONS, openDatabase, openStore } from '../src/index.js';
import { spec, tempDir } from './helpers.js';

const DAY = 86_400_000;

function setup() {
  const s = openStore(':memory:');
  const p = s.projects.open('/code/oide', { name: 'oide' });
  return { s, p };
}

describe('projects', () => {
  it('opens once per folder, case-insensitively on Windows/macOS, and tracks trust', () => {
    const { s, p } = setup();
    expect(p).toMatchObject({ name: 'oide', trusted: false });
    expect(s.projects.open('/code/oide').id).toBe(p.id);
    if (process.platform === 'win32' || process.platform === 'darwin') expect(s.projects.open('/CODE/OIDE').id).toBe(p.id);
    expect(s.projects.setTrusted(p.id, true).trusted).toBe(true);
    expect(s.projects.list()).toHaveLength(1);
    expect(() => s.projects.setTrusted('nope', true)).toThrow();
  });
});

describe("the orchestrator's home (migration 26)", () => {
  const orchestrator = (projectId: string) => ({ ...spec(projectId, 'Orchestrator'), kind: 'orchestrator' as const, workIn: 'artifact-folder' as const });

  it('is made when needed and once, never trusted, and no method on projects reaches it', () => {
    const { s, p } = setup();
    const home = s.projects.orchestratorHome('/data/orchestrator');
    expect(home).toMatchObject({ id: ORCHESTRATOR_HOME_ID, path: '/data/orchestrator', trusted: false });
    expect(s.projects.orchestratorHome('/moved/orchestrator')).toEqual({ ...home, path: '/moved/orchestrator' });
    expect(s.projects.list().map((x) => x.id)).toEqual([p.id]);
    expect([s.projects.get(home.id), s.projects.byPath('/moved/orchestrator'), s.projects.pathOf(home.id), s.projects.lastOpenedAt(home.id)]).toEqual([undefined, undefined, undefined, undefined]);
    expect(() => s.projects.setTrusted(home.id, true)).toThrow();
    expect(() => s.projects.rename(home.id, 'Mine')).toThrow();
    expect(s.projects.remove(home.id)).toBe(false);
    expect(s.projects.orchestratorHome('/moved/orchestrator')).toMatchObject({ name: 'Orchestrator', trusted: false });
  });

  it('an archived orchestrator is not in the Archived list', () => {
    const { s, p } = setup();
    s.projects.orchestratorHome('/data/orchestrator');
    s.agents.insert({ id: 'orch', projectId: ORCHESTRATOR_HOME_ID, spec: orchestrator(ORCHESTRATOR_HOME_ID), status: 'done' });
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'done' });
    s.database.db.prepare('UPDATE agents SET archived_at = 5').run();
    expect(s.agents.listArchived().records.map((a) => a.id)).toEqual(['a1']);
  });

  it('takes the orchestrators of an older database, archived ones too, and leaves every other agent', () => {
    const file = join(tempDir(), 'oide.db');
    const old = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version < 26) });
    old.db.prepare("INSERT INTO projects (id, name, path, path_key, created_at) VALUES ('p1', 'p', '/p', '/p', 1)").run();
    const add = old.db.prepare("INSERT INTO agents (id, project_id, title, spec, status, archived_at, created_at, updated_at) VALUES (?, 'p1', 'x', ?, 'done', ?, 1, 1)");
    add.run('orch', JSON.stringify(orchestrator('p1')), null);
    add.run('orch-old', JSON.stringify(orchestrator('p1')), 2);
    add.run('a1', JSON.stringify(spec('p1')), null);
    add.run('broken', '{', null);
    old.close();
    const s = openStore(file);
    const rows = s.database.db.prepare('SELECT id, project_id AS p FROM agents ORDER BY id').all() as Array<{ id: string; p: string }>;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.p]))).toEqual({ a1: 'p1', broken: 'p1', orch: ORCHESTRATOR_HOME_ID, 'orch-old': ORCHESTRATOR_HOME_ID });
    expect(s.agents.get('orch')!.spec.projectId).toBe(ORCHESTRATOR_HOME_ID);
    s.projects.remove('p1');
    expect(s.agents.idsOfKind('orchestrator').sort()).toEqual(['orch', 'orch-old']);
    s.close();
  });

  it('is not made for a database without an orchestrator', () => {
    const file = join(tempDir(), 'oide.db');
    openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version < 26) }).close();
    const s = openStore(file);
    expect(s.database.db.prepare('SELECT COUNT(*) AS n FROM projects').get()).toEqual({ n: 0 });
    s.close();
  });
});

describe('held messages (migration 25)', () => {
  const messages: UserMessage[] = [
    { kind: 'text', text: 'first', attachments: [{ kind: 'file', path: '.oide/attachments/a.txt', name: 'a.txt', size: 3 }] },
    { kind: 'command', command: '/compact' },
  ];

  it('an agent saved before the table still loads, with none, and can get some', () => {
    const file = join(tempDir(), 'oide.db');
    const old = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version < 25) });
    old.db.prepare("INSERT INTO projects (id, name, path, path_key, created_at) VALUES ('p1', 'p', '/p', '/p', 1)").run();
    old.db.prepare("INSERT INTO agents (id, project_id, title, spec, status, created_at, updated_at) VALUES ('a1', 'p1', 'Old agent', ?, 'queued', 1, 1)").run(JSON.stringify(spec('p1')));
    old.close();
    const s = openStore(file);
    expect(s.agents.list().map((a) => [a.id, a.status])).toEqual([['a1', 'queued']]);
    expect(s.agents.held('a1')).toEqual({ messages: [], unreadable: 0 });
    s.agents.saveHeld('a1', messages);
    expect(s.agents.held('a1').messages).toEqual(messages);
    s.close();
  });

  it('are replaced as a whole, deleted by an empty list and with their agent; an unreadable one hides no other', () => {
    const { s, p } = setup();
    const rows = () => (s.database.db.prepare('SELECT COUNT(*) AS n FROM held_messages').get() as { n: number }).n;
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'queued' });
    s.agents.saveHeld('a1', messages.slice(0, 1));
    s.agents.saveHeld('a1', messages);
    expect(s.agents.held('a1').messages).toEqual(messages);
    s.agents.saveHeld('a1', []);
    expect(rows()).toBe(0);
    s.agents.saveHeld('a1', messages);
    s.database.db.prepare('UPDATE held_messages SET data = ?').run(JSON.stringify([{ kind: 'from-a-newer-build' }, messages[1]]));
    expect(s.agents.held('a1')).toEqual({ messages: [messages[1]], unreadable: 1 });
    s.database.db.prepare("UPDATE held_messages SET data = '{'").run();
    expect(s.agents.held('a1')).toEqual({ messages: [], unreadable: 1 });
    s.agents.remove('a1');
    expect(rows()).toBe(0);
  });
});

describe('goal attachments (migration 27)', () => {
  const attachments: MessageAttachment[] = [
    { kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=', name: 'shot.png' },
    { kind: 'file', path: '/picked/a.txt', name: 'a.txt', size: 3 },
  ];

  it('are kept with the files that were picked, deleted by an empty list and with their agent; an unreadable one hides no other', () => {
    const { s, p } = setup();
    const none = { attachments: [], picked: [], unreadable: 0 };
    const rows = () => (s.database.db.prepare('SELECT COUNT(*) AS n FROM goal_attachments').get() as { n: number }).n;
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'queued' });
    expect(s.agents.goalAttachments('a1')).toEqual(none);
    s.agents.saveGoalAttachments('a1', attachments, ['/picked/a.txt']);
    expect(s.agents.goalAttachments('a1')).toEqual({ attachments, picked: ['/picked/a.txt'], unreadable: 0 });
    s.agents.saveGoalAttachments('a1', [], []);
    expect(rows()).toBe(0);
    s.agents.saveGoalAttachments('a1', attachments, []);
    s.database.db.prepare('UPDATE goal_attachments SET data = ?').run(JSON.stringify([{ kind: 'from-a-newer-build' }, attachments[1]]));
    expect(s.agents.goalAttachments('a1')).toEqual({ attachments: [attachments[1]], picked: [], unreadable: 1 });
    s.database.db.prepare("UPDATE goal_attachments SET picked = '{'").run();
    expect(s.agents.goalAttachments('a1')).toEqual({ attachments: [], picked: [], unreadable: 1 });
    s.agents.remove('a1');
    expect(rows()).toBe(0);
  });
});

describe('agents and subagents', () => {
  it('stores spec, status, worktree and the latest summary', () => {
    const { s, p } = setup();
    const a = s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'queued', attemptGroup: 'g1' });
    expect(a.title).toBe('Fix the flaky test');
    expect(a.spec.workIn).toBe('worktree-from-main');
    s.agents.update('a1', { status: 'running', branch: 'oide/fix', worktreePath: '/wt/fix', baseRef: 'main' });
    const summary: z.input<typeof AgentSummary> = {
      id: 'a1',
      projectId: p.id,
      title: 'Fix the flaky test',
      status: 'ready-for-review',
      mode: 'auto',
      model: 'opus',
      sessionId: 'sess-1',
      activity: ['Read src/x.ts'],
      contextUsed: 1000,
      contextWindow: 200_000,
      usage: { input: 1, output: 2, cacheRead: 0, cacheCreation: 0 },
      subagents: [],
      todos: [],
      createdAt: 1,
      updatedAt: 2,
    };
    expect(s.agents.writeSummary({ ...summary, status: 'running' })).toBe('a1');
    expect(s.agents.get('a1')).toMatchObject({ status: 'running', sessionId: 'sess-1', summary: { status: 'running' } });
    expect(() => s.agents.writeSummary({ ...summary, id: 'nope' })).toThrow(/Unknown agent/);
    const saved = s.agents.saveSummary(summary);
    expect(saved).toMatchObject({ status: 'ready-for-review', sessionId: 'sess-1', branch: 'oide/fix', worktreePath: '/wt/fix' });
    expect(saved.summary?.activity).toEqual(['Read src/x.ts']);
    expect(s.agents.list({ projectId: p.id, statuses: ['ready-for-review'] })).toHaveLength(1);
    expect(s.agents.list({ attemptGroup: 'g1' })).toHaveLength(1);
    expect(s.agents.summaries()).toHaveLength(1);
    expect(s.agents.update('a1', { status: 'done', updatedAt: 100 }).endedAt).toBe(100);
    // A later save of an ended agent keeps the time it ended; ending again after a resume restamps it.
    expect(s.agents.update('a1', { status: 'done', updatedAt: 200 }).endedAt).toBe(100);
    expect(s.agents.update('a1', { status: 'stopped', updatedAt: 250 }).endedAt).toBe(100);
    s.agents.update('a1', { status: 'running', updatedAt: 300 });
    expect(s.agents.update('a1', { status: 'done', updatedAt: 400 }).endedAt).toBe(400);

    s.subagents.upsert({ id: 't1', agentId: 'a1', name: 'reviewer', task: 'review', status: 'running', startedAt: 5 });
    s.subagents.upsert({ id: 't1', agentId: 'a1', name: 'reviewer', task: 'review', status: 'done', startedAt: 5, endedAt: 9, tier: 'simple', model: 'haiku' });
    expect(s.subagents.list('a1')).toEqual([expect.objectContaining({ status: 'done', endedAt: 9 })]);
    expect(s.subagents.activeCount()).toBe(0);
    expect(s.agents.remove('a1')).toBe(true);
    expect(s.subagents.list('a1')).toEqual([]);
  });

  it('a renamed agent (set_title): saveSpec stores the new spec and title; saveSummary mirrors the title', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: { ...spec(p.id), title: 'Can we fix the fl…', autoTitle: true }, status: 'running' });
    const named = s.agents.saveSpec('a1', { ...spec(p.id), title: 'Fix flaky invoice test' });
    expect(named.title).toBe('Fix flaky invoice test');
    expect(named.spec.title).toBe('Fix flaky invoice test');
    expect(named.spec.autoTitle).toBeUndefined();
    expect(s.agents.get('a1')!.spec.attachments).toBeUndefined();
    expect(() => s.agents.saveSpec('nope', spec(p.id))).toThrow();
    const saved = s.agents.saveSummary({ id: 'a1', projectId: p.id, title: 'Another', status: 'running', mode: 'auto', model: 'opus', createdAt: 1, updatedAt: 2 });
    expect(saved.title).toBe('Another');
  });
});

describe('events', () => {
  it('assigns seq, skips partial deltas, pages both ways and keeps raw JSON', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'running' });
    for (let i = 0; i < 10; i++) s.events.appendDraft('a1', { type: 'assistant-text', text: `t${i}` }, { raw: i }, 1000 + i);
    s.events.appendDraft('a1', { type: 'partial', kind: 'text', delta: 'x' });
    expect(s.events.count('a1')).toBe(10);
    const last = s.events.page('a1', { limit: 3 });
    expect(last.events.map((e) => e.seq)).toEqual([7, 8, 9]);
    expect(last.hasMore).toBe(true);
    const older = s.events.page('a1', { beforeSeq: 7, limit: 5 });
    expect(older.events.map((e) => e.seq)).toEqual([2, 3, 4, 5, 6]);
    expect(s.events.page('a1', { beforeSeq: 2, limit: 5 })).toMatchObject({ hasMore: false });
    expect(s.events.list('a1', { afterSeq: 8 }).map((e) => e.seq)).toEqual([9]);
    expect(s.events.raw('a1', 3)).toEqual({ raw: 3 });
    expect(s.events.nextSeq('a1')).toBe(10);
  });

  it('appendJson stores the raw CLI line as is and reads it back like append', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'running' });
    const line = '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}';
    const e = { type: 'assistant-text' as const, text: 'hi', agentId: 'a1', seq: 0, ts: 1 };
    expect(s.events.appendJson(e, line)).toBe(true);
    expect(s.events.appendJson({ ...e, seq: 1 })).toBe(true);
    expect(s.events.appendJson({ type: 'partial', kind: 'text', delta: 'x', agentId: 'a1', seq: 2, ts: 2 }, line)).toBe(false);
    expect(s.database.db.prepare('SELECT raw FROM events WHERE seq = 0').get()).toEqual({ raw: line });
    expect(s.events.raw('a1', 0)).toEqual(JSON.parse(line));
    expect(s.events.raw('a1', 1)).toBeUndefined();
    expect(s.events.list('a1').map((x) => x.seq)).toEqual([0, 1]);
    expect(s.events.nextSeq('a1')).toBe(2);
  });

  it('reads unknown stored shapes as unknown events instead of throwing', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.database.db.prepare("INSERT INTO events (agent_id, seq, type, ts, data) VALUES ('a1', 0, 'future-type', 5, '{\"type\":\"future-type\"}')").run();
    expect(s.events.list('a1')[0]).toMatchObject({ type: 'unknown', rawType: 'future-type', seq: 0 });
  });

  it('compacts old events into summaries and keeps seq monotonic', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'done' });
    const now = 100 * DAY;
    const old = now - 40 * DAY;
    s.events.appendDraft('a1', { type: 'tool-use', toolUseId: 'u1', name: 'Read', input: {} }, undefined, old);
    s.events.appendDraft('a1', { type: 'usage', usage: { input: 10, output: 5, cacheRead: 1, cacheCreation: 0 } }, undefined, old + 1);
    s.events.appendDraft('a1', { type: 'assistant-text', text: 'All done' }, undefined, old + 2);
    s.events.appendDraft('a1', { type: 'user-text', text: 'recent' }, undefined, now - DAY);
    expect(s.events.compactOlderThan(30, now)).toEqual({ agents: 1, removed: 3, trimmed: 0 });
    expect(s.events.list('a1').map((e) => e.type)).toEqual(['user-text']);
    const [sum] = s.events.summaries('a1');
    expect(sum).toMatchObject({ fromSeq: 0, toSeq: 2, count: 3, tools: { Read: 1 }, usage: { input: 10, output: 5, cacheRead: 1 }, lastAssistantText: 'All done' });
    // a fresh repo instance continues after the highest seq, compacted or not
    s.database.db.prepare('DELETE FROM events').run();
    const fresh = new EventsRepo(s.database);
    expect(fresh.nextSeq('a1')).toBe(3); // continues after the compacted range (0..2)
  });
});

describe('usage, review, ui state', () => {
  it('sums usage and attributes it to subagents', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.usage.add({ agentId: 'a1', ts: 10, usage: { input: 100, output: 10 } });
    s.usage.add({ agentId: 'a1', subagentId: 't1', ts: 20, usage: { input: 50, output: 5, cacheRead: 5 } });
    s.usage.add({ ts: 5, usage: { input: 1 } });
    expect(s.usage.totals({ since: 10 })).toEqual({ input: 150, output: 15, cacheRead: 5, cacheCreation: 0, total: 170 });
    expect(s.usage.totals({ agentId: 'a1' }).total).toBe(170);
    expect(s.usage.bySubagent('a1')).toEqual([
      { subagentId: undefined, total: 110 },
      { subagentId: 't1', total: 60 },
    ]);
  });

  it("sums a card's tokens: the builder's and its reviewers', cache reads not counted (budget per card)", () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'b1', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.agents.insert({ id: 'r1', projectId: p.id, spec: { ...spec(p.id), reviewOf: 'b1' }, status: 'running' });
    s.agents.insert({ id: 'r2', projectId: p.id, spec: { ...spec(p.id), reviewOf: 'b1' }, status: 'running' });
    s.agents.insert({ id: 'o1', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.usage.add({ agentId: 'b1', ts: 10, usage: { input: 100, output: 10, cacheRead: 5_000, cacheCreation: 40 } });
    s.usage.add({ agentId: 'b1', subagentId: 't1', ts: 11, usage: { input: 50 } });
    s.usage.add({ agentId: 'r1', ts: 12, usage: { input: 30, output: 3 } });
    s.usage.add({ agentId: 'r2', ts: 13, usage: { input: 7 } });
    s.usage.add({ agentId: 'o1', ts: 14, usage: { input: 999 } });
    expect(s.usage.cardTokens('b1')).toBe(100 + 10 + 40 + 50 + 33 + 7);
    expect(s.usage.cardTokens('o1')).toBe(999);
    expect(s.usage.cardTokens('nobody')).toBe(0);
  });

  it('sums usage per Claude Code account (spec.accountId, default otherwise)', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.agents.insert({ id: 'a2', projectId: p.id, spec: { ...spec(p.id), accountId: 'acc-work01' }, status: 'running' });
    s.usage.add({ agentId: 'a1', ts: 10, usage: { input: 100 } });
    s.usage.add({ agentId: 'a2', ts: 10, usage: { input: 30, output: 3 } });
    s.usage.add({ agentId: 'a2', ts: 1, usage: { input: 999 } });
    s.usage.add({ ts: 10, usage: { input: 1 } });
    expect(Object.fromEntries(s.usage.totalsByAccount(5))).toEqual({ default: 101, 'acc-work01': 33 });
  });

  it('sums usage per local hour slot for one subscription (hourlyBySubscription)', () => {
    const { s, p } = setup();
    const H = 3_600_000;
    const off = 2 * H; // UTC+2
    const at = (hour: number, min = 0) => 1000 * H - off + hour * H + min * 60_000; // local slot 1000 + hour
    s.agents.insert({ id: 'd', projectId: p.id, spec: spec(p.id), status: 'running' });
    s.agents.insert({ id: 'x', projectId: p.id, spec: { ...spec(p.id), accountId: 'acc-work01' }, status: 'running' });
    s.agents.insert({ id: 'c', projectId: p.id, spec: { ...spec(p.id), provider: 'codex', accountId: 'acc-work01' }, status: 'running' });
    s.agents.insert({ id: 'g', projectId: p.id, spec: { ...spec(p.id), provider: 'antigravity' }, status: 'running' });
    s.usage.add({ agentId: 'd', ts: at(0, 5), usage: { input: 10, cacheRead: 90 } });
    s.usage.add({ agentId: 'd', ts: at(0, 55), usage: { output: 5 } });
    s.usage.add({ ts: at(2), usage: { input: 1 } }); // no agent: the default account
    s.usage.add({ agentId: 'x', ts: at(0, 30), usage: { input: 7, cacheCreation: 3 } });
    s.usage.add({ agentId: 'c', ts: at(1), usage: { input: 40 } });
    s.usage.add({ agentId: 'g', ts: at(1), usage: { input: 8 } });
    s.usage.add({ agentId: 'd', ts: at(-5), usage: { input: 999 } }); // before sinceTs

    const since = at(-1);
    expect(s.usage.hourlyBySubscription(since, 'claude:default', off)).toEqual([
      { ts: at(0), usage: { input: 10, output: 5, cacheRead: 90, cacheCreation: 0 } },
      { ts: at(2), usage: { input: 1, output: 0, cacheRead: 0, cacheCreation: 0 } },
    ]);
    expect(s.usage.hourlyBySubscription(since, 'claude:acc-work01', off)).toEqual([{ ts: at(0), usage: { input: 7, output: 0, cacheRead: 0, cacheCreation: 3 } }]);
    // A Codex agent counts on Codex's own sign-in, never on the Claude account its spec may still name.
    expect(s.usage.hourlyBySubscription(since, 'codex', off)).toEqual([{ ts: at(1), usage: { input: 40, output: 0, cacheRead: 0, cacheCreation: 0 } }]);
    expect(s.usage.hourlyBySubscription(since, 'antigravity', off)).toEqual([{ ts: at(1), usage: { input: 8, output: 0, cacheRead: 0, cacheCreation: 0 } }]);
    expect(s.usage.hourlyBySubscription(since, 'claude:acc-nobody1', off)).toEqual([]);
  });

  it('rolls old samples up per day, project and model, and reads days across both (Usage screen)', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'done' });
    const off = 2 * 3600_000; // UTC+2
    const day = (n: number, h = 12) => n * DAY - off + h * 3600_000; // local noon of day n
    s.usage.add({ agentId: 'a1', ts: day(100), model: 'opus', usage: { input: 10, output: 1 } });
    s.usage.add({ agentId: 'a1', ts: day(100, 1), model: 'opus', usage: { input: 5, cacheRead: 100 } });
    s.usage.add({ ts: day(100), usage: { input: 7 } }); // no agent, no model
    s.usage.add({ agentId: 'a1', ts: day(101), model: 'opus', usage: { output: 3 } });
    s.usage.add({ agentId: 'a1', ts: day(200), model: 'haiku', usage: { input: 2 } });
    const before = s.usage.daily({ sinceDay: 0, offsetMs: off });

    // Compact everything before day 150: two days of samples become rollup rows.
    expect(s.usage.compactOlderThan(150 * DAY, off)).toBe(4);
    expect(s.usage.totals().total).toBe(2);
    expect(s.usage.daily({ sinceDay: 0, offsetMs: off })).toEqual(before);
    expect(before).toEqual([
      { day: 100, usage: { input: 7, output: 0, cacheRead: 0, cacheCreation: 0 } },
      { day: 100, projectId: p.id, model: 'opus', usage: { input: 15, output: 1, cacheRead: 100, cacheCreation: 0 } },
      { day: 101, projectId: p.id, model: 'opus', usage: { input: 0, output: 3, cacheRead: 0, cacheCreation: 0 } },
      { day: 200, projectId: p.id, model: 'haiku', usage: { input: 2, output: 0, cacheRead: 0, cacheCreation: 0 } },
    ]);
    // A later compaction of the same day adds to its row instead of replacing it.
    s.usage.add({ agentId: 'a1', ts: day(101, 2), model: 'opus', usage: { output: 4 } });
    s.usage.compactOlderThan(150 * DAY, off);
    expect(s.usage.daily({ sinceDay: 101, offsetMs: off })[0]).toMatchObject({ day: 101, usage: { output: 7 } });
    // Removing the agent keeps the rolled-up tokens with their project.
    s.agents.remove('a1');
    expect(s.usage.daily({ sinceDay: 101, offsetMs: off })[0]).toMatchObject({ projectId: p.id });
  });

  it('lists sessions and counts subagents since a time', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'old', projectId: p.id, spec: spec(p.id), status: 'done', createdAt: 5 });
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'error', createdAt: 20, worktreePath: '/wt/a1', attemptGroup: 'g' });
    s.agents.update('a1', { archivedAt: 30, archiveReason: 'merged' });
    expect(s.agents.sessionsSince(10)).toEqual([
      expect.objectContaining({ projectId: p.id, status: 'error', createdAt: 20, archiveReason: 'merged', worktree: true, attemptGroup: 'g' }),
    ]);
    s.subagents.upsert({ id: 't1', agentId: 'a1', name: 'x', task: 'y', status: 'done', startedAt: 25 });
    s.subagents.upsert({ id: 't0', agentId: 'old', name: 'x', task: 'y', status: 'done', startedAt: 6 });
    expect(s.subagents.countSince(10)).toBe(1);
  });

  it('keeps review comments and viewed files', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'ready-for-review' });
    const c1 = s.review.addComment({ agentId: 'a1', path: 'src/a.ts', line: 3, body: 'Rename this' }, 1);
    s.review.addComment({ agentId: 'a1', path: 'src/b.ts', body: 'Why?' }, 2);
    expect(s.review.comments('a1').map((c) => c.body)).toEqual(['Rename this', 'Why?']);
    const removed = s.review.addComment({ agentId: 'a1', path: 'src/a.ts', line: 3, side: 'old', body: 'Keep this line' }, 3);
    expect(s.review.comments('a1').map((c) => [c.line, c.side])).toEqual([[3, 'new'], [undefined, 'new'], [3, 'old']]);
    s.review.deleteComment(removed.id);
    expect(s.review.updateComment(c1.id, 'Rename this one')).toEqual({ ...c1, body: 'Rename this one' });
    expect(s.review.comments('a1').map((c) => c.body)).toEqual(['Rename this one', 'Why?']);
    expect(s.review.takeUnsent('a1')).toHaveLength(2);
    // The agent has it now: too late to reword.
    expect(s.review.updateComment(c1.id, 'Too late')).toBeUndefined();
    expect(s.review.takeUnsent('a1')).toHaveLength(0);
    expect(s.review.comments('a1').every((c) => c.sent)).toBe(true);
    expect(s.review.deleteComment(c1.id)).toBe(true);
    s.review.setViewed('a1', 'src/a.ts', true);
    s.review.setViewed('a1', 'src/a.ts', true);
    s.review.setViewed('a1', 'src/b.ts', true);
    s.review.setViewed('a1', 'src/b.ts', false);
    expect(s.review.viewed('a1')).toEqual(['src/a.ts']);
  });

  it("keeps a reviewer agent's findings as comments with their author and severity (ADR 0034)", () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'ready-for-review' });
    s.review.addComment({ agentId: 'a1', path: 'src/a.ts', line: 3, body: 'Mine' }, 1);
    const added = s.review.addReviewerComments('a1', [
      { path: 'src/a.ts', line: 4, side: 'new', body: 'Throws on empty input', severity: 'blocker' },
      { path: 'src/b.ts', body: 'No test', severity: 'minor' },
    ], 2);
    expect(added.map((c) => c.author)).toEqual(['reviewer', 'reviewer']);
    expect(s.review.comments('a1').map((c) => [c.author, c.severity ?? null, c.path, c.line ?? null])).toEqual([
      ['user', null, 'src/a.ts', 3],
      ['reviewer', 'blocker', 'src/a.ts', 4],
      ['reviewer', 'minor', 'src/b.ts', null],
    ]);
    // Reviewer comments go out with the user's on Send feedback, and can be deleted before. Their words stay theirs.
    expect(s.review.updateComment(added[0]!.id, 'Mine now')).toBeUndefined();
    expect(s.review.deleteComment(added[1]!.id)).toBe(true);
    expect(s.review.takeUnsent('a1')).toHaveLength(2);
  });

  it('marks only the given comments sent (the verification gate sends the reviewer findings, ADR 0036)', () => {
    const { s, p } = setup();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'ready-for-review' });
    s.review.addComment({ agentId: 'a1', path: 'src/a.ts', line: 3, body: 'Mine' }, 1);
    const [r] = s.review.addReviewerComments('a1', [{ path: 'src/a.ts', line: 4, body: 'Bug', severity: 'major' }], 2);
    s.review.markSent('a1', [r!.id]);
    expect(s.review.comments('a1').map((c) => [c.author, c.sent])).toEqual([
      ['user', false],
      ['reviewer', true],
    ]);
  });

  it('persists the project scope per window', () => {
    const { s, p } = setup();
    expect(s.ui.scope()).toBe('all');
    s.ui.setScope(p.id);
    expect(s.ui.scope()).toBe(p.id);
    expect(s.ui.scope('second-window')).toBe('all');
    s.ui.kv.set('scope:main', { bad: true });
    expect(s.ui.scope()).toBe('all');
  });
});

describe('extensions and custom servers', () => {
  it('validates and round-trips documents', () => {
    const { s } = setup();
    const ext: z.input<typeof InstalledExtension> = {
      id: 'e1',
      name: 'oide-git',
      version: '1.0.0',
      displayName: 'Git',
      source: 'builtin',
      path: '/ext/git',
      enabledProjects: [],
      enabledGlobally: true,
      reviewed: true,
      devMode: false,
      manifest: {
        name: 'oide-git',
        version: '1.0.0',
        oide: {
          engine: '^0.1.0',
          displayName: 'Git',
          categories: [],
          activation: [],
          mcpServers: {},
          contributes: { panels: [], commands: [], settings: {}, themes: [], techniques: [], artifactTypes: [], languages: [], deployTargets: [] },
          capabilities: { network: [], spawn: false, fs: [] },
        },
      },
    };
    s.extensions.upsert(ext);
    expect(s.extensions.byName('oide-git')?.displayName).toBe('Git');
    s.extensions.upsert({ ...ext, enabledProjects: ['p1'] });
    expect(s.extensions.list()).toHaveLength(1);
    expect(s.extensions.get('e1')?.enabledProjects).toEqual(['p1']);

    const server: z.input<typeof CustomServer> = {
      id: 'c1',
      name: 'linear',
      route: 'url',
      transport: { kind: 'http', url: 'https://mcp.example.com/mcp', auth: 'oauth' },
      tools: [{ name: 'search', risk: 'read', enabled: true }],
      projects: [],
      allProjects: true,
      savedTo: 'my-settings',
      reviewed: false,
    };
    s.customServers.upsert(server);
    expect(s.customServers.list()[0]?.tools[0]?.risk).toBe('read');
    expect(() => s.customServers.upsert({ ...server, name: 'bad name!' })).toThrow();
    expect(s.customServers.remove('c1')).toBe(true);
  });
});
