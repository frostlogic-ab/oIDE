import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, openDatabase, openStore } from '../src/index.js';
import { cleanup, spec, tempDir } from './helpers.js';

afterEach(cleanup);

function setup() {
  const s = openStore(':memory:');
  const p = s.projects.open('/code/oide', { name: 'oide' });
  s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'running' });
  s.agents.insert({ id: 'a2', projectId: p.id, spec: spec(p.id, 'Other'), status: 'running' });
  return { s, p };
}

describe('migration 6: flow_events', () => {
  it('adds the table to a database at version 5, with no rows and the agent foreign key', () => {
    const file = join(tempDir(), 'oide.db');
    openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 5) }).close();
    const d = openDatabase(file);
    expect(d.version).toBeGreaterThanOrEqual(6);
    const cols = (d.db.prepare('PRAGMA table_info(flow_events)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(['id', 'agent_id', 'project_id', 'kind', 'at', 'value', 'board_id', 'card_id', 'oide_version', 'checks_list', 'landing', 'gate_batch', 'dispatch']);
    const fk = d.db.prepare('PRAGMA foreign_key_list(flow_events)').all() as Array<{ table: string; on_delete: string }>;
    expect(fk).toEqual([expect.objectContaining({ table: 'agents', on_delete: 'CASCADE' })]);
    expect((d.db.prepare('SELECT COUNT(*) AS n FROM flow_events').get() as { n: number }).n).toBe(0);
    d.close();
  });

  it('refuses a kind it does not know', () => {
    const { s, p } = setup();
    expect(() => s.database.db.prepare("INSERT INTO flow_events (agent_id, project_id, kind, at) VALUES ('a1', ?, 'title', 1)").run(p.id)).toThrow(/CHECK/);
  });

  it('holds no titles, goals or paths: only ids, kinds, times and small numbers', () => {
    const file = join(tempDir(), 'oide.db');
    openDatabase(file).close();
    const db = new DatabaseSync(file);
    const cols = (db.prepare('PRAGMA table_info(flow_events)').all() as Array<{ name: string; type: string }>).map((c) => `${c.name}:${c.type}`);
    db.close();
    // Migration 10: the oIDE version and the short checks-list hash of a gate end (versions and hashes only).
    // Migration 12: `landing`, JSON of known states and hold reasons with milliseconds (`FlowLanding`).
    // Migration 14: `gate_batch`, JSON of a gate batch's size, check runs and outcome (`FlowGateBatch`).
    // Migration 19: `dispatch`, JSON of known wait reasons with milliseconds (`FlowDispatch`).
    expect(cols).toEqual(['id:INTEGER', 'agent_id:TEXT', 'project_id:TEXT', 'kind:TEXT', 'at:INTEGER', 'value:INTEGER', 'board_id:TEXT', 'card_id:TEXT', 'oide_version:TEXT', 'checks_list:TEXT', 'landing:TEXT', 'gate_batch:TEXT', 'dispatch:TEXT']);
  });
});

describe('migration 9: budget_hit', () => {
  it('rebuilds flow_events with budget_hit allowed, keeping rows, ids, indexes and the agent foreign key', () => {
    const file = join(tempDir(), 'oide.db');
    const old = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 8) });
    old.db.prepare("INSERT INTO projects (id, path, path_key, name, created_at, last_opened_at) VALUES ('p1', '/code/x', '/code/x', 'x', 1, 1)").run();
    old.db.prepare("INSERT INTO agents (id, project_id, title, spec, status, created_at, updated_at) VALUES ('a1', 'p1', 't', '{}', 'running', 1, 1)").run();
    old.db.prepare("INSERT INTO flow_events (id, agent_id, project_id, kind, at, value, board_id, card_id) VALUES (7, 'a1', 'p1', 'card_started', 5, NULL, 'b1', 'c1')").run();
    expect(() => old.db.prepare("INSERT INTO flow_events (agent_id, project_id, kind, at) VALUES ('a1', 'p1', 'budget_hit', 6)").run()).toThrow(/CHECK/);
    old.close();
    const d = openDatabase(file);
    expect(d.version).toBeGreaterThanOrEqual(9);
    expect(d.db.prepare('SELECT id, kind, board_id AS b, card_id AS c FROM flow_events').all()).toEqual([{ id: 7, kind: 'card_started', b: 'b1', c: 'c1' }]);
    d.db.prepare("INSERT INTO flow_events (agent_id, project_id, kind, at, value) VALUES ('a1', 'p1', 'budget_hit', 6, 0)").run();
    const idx = (d.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'flow_events' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
    expect(idx).toEqual(['flow_events_agent', 'flow_events_at', 'flow_events_board']);
    const fk = d.db.prepare('PRAGMA foreign_key_list(flow_events)').all() as Array<{ table: string; on_delete: string }>;
    expect(fk).toEqual([expect.objectContaining({ table: 'agents', on_delete: 'CASCADE' })]);
    d.close();
  });
});

describe('migration 16: slot_wait, review_done and asked', () => {
  it('rebuilds flow_events with the three waits allowed, keeping every row, column, index and the agent foreign key', () => {
    const file = join(tempDir(), 'oide.db');
    const old = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 15) });
    old.db.prepare("INSERT INTO projects (id, path, path_key, name, created_at, last_opened_at) VALUES ('p1', '/code/x', '/code/x', 'x', 1, 1)").run();
    old.db.prepare("INSERT INTO agents (id, project_id, title, spec, status, created_at, updated_at) VALUES ('a1', 'p1', 't', '{}', 'running', 1, 1)").run();
    const insert = old.db.prepare('INSERT INTO flow_events (id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing, gate_batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run(3, 'a1', 'p1', 'card_started', 2, null, 'b1', 'c1', null, null, null, null);
    insert.run(4, 'a1', 'p1', 'gate_verified', 3, 0, null, null, '0.42.1', 'abcdef123456', null, null);
    insert.run(5, 'a1', 'p1', 'merged', 4, 900, null, null, null, null, '{"ms":{},"holds":{},"checkRuns":0}', null);
    insert.run(6, 'a1', 'p1', 'gate_batch', 5, null, null, null, null, null, null, '{"size":2,"runs":1,"outcome":"passed"}');
    for (const kind of ['slot_wait', 'review_done', 'asked']) expect(() => old.db.prepare("INSERT INTO flow_events (agent_id, project_id, kind, at) VALUES ('a1', 'p1', ?, 6)").run(kind)).toThrow(/CHECK/);
    const before = old.db.prepare('SELECT * FROM flow_events ORDER BY id').all();
    old.close();
    const d = openDatabase(file);
    expect(d.version).toBeGreaterThanOrEqual(16);
    expect(d.db.prepare('SELECT * FROM flow_events ORDER BY id').all()).toEqual(before.map((r) => ({ ...r, dispatch: null })));
    for (const kind of ['slot_wait', 'review_done', 'asked']) d.db.prepare("INSERT INTO flow_events (agent_id, project_id, kind, at, value) VALUES ('a1', 'p1', ?, 7, 90000)").run(kind);
    expect(() => d.db.prepare("INSERT INTO flow_events (agent_id, project_id, kind, at) VALUES ('a1', 'p1', 'title', 8)").run()).toThrow(/CHECK/);
    const idx = (d.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'flow_events' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
    expect(idx).toEqual(['flow_events_agent', 'flow_events_at', 'flow_events_board']);
    const fk = d.db.prepare('PRAGMA foreign_key_list(flow_events)').all() as Array<{ table: string; on_delete: string }>;
    expect(fk).toEqual([expect.objectContaining({ table: 'agents', on_delete: 'CASCADE' })]);
    d.close();
  });

  it('FlowRepo records and reads the three waits with their milliseconds', () => {
    const { s, p } = setup();
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'slot_wait', at: 10, value: 90_000 })).toBe(true);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'review_done', at: 20, value: 300_000 })).toBe(true);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'asked', at: 30, value: 120_000 })).toBe(true);
    expect(s.flow.forAgent('a1').map((e) => [e.kind, e.value])).toEqual([
      ['slot_wait', 90_000],
      ['review_done', 300_000],
      ['asked', 120_000],
    ]);
  });
});

describe('migration 18: sent_back', () => {
  it('rebuilds flow_events with sent_back allowed, keeping earlier rows, indexes and the agent foreign key; a sent_back of the reviewer reads back', () => {
    const file = join(tempDir(), 'oide.db');
    const old = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 17) });
    old.db.prepare("INSERT INTO projects (id, path, path_key, name, created_at, last_opened_at) VALUES ('p1', '/code/x', '/code/x', 'x', 1, 1)").run();
    old.db.prepare("INSERT INTO agents (id, project_id, title, spec, status, created_at, updated_at) VALUES ('a1', 'p1', 't', '{}', 'running', 1, 1)").run();
    const insert = old.db.prepare('INSERT INTO flow_events (id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing, gate_batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run(3, 'a1', 'p1', 'card_started', 2, null, 'b1', 'c1', null, null, null, null);
    insert.run(4, 'a1', 'p1', 'gate_verified', 3, 2, null, null, '0.42.1', 'abcdef123456', null, null);
    insert.run(5, 'a1', 'p1', 'merged', 4, 900, null, null, null, null, '{"ms":{},"holds":{},"checkRuns":0}', null);
    insert.run(6, 'a1', 'p1', 'gate_batch', 5, null, null, null, null, null, null, '{"size":2,"runs":1,"outcome":"passed"}');
    insert.run(7, 'a1', 'p1', 'asked', 6, 90_000, null, null, null, null, null, null);
    expect(() => old.db.prepare("INSERT INTO flow_events (agent_id, project_id, kind, at) VALUES ('a1', 'p1', 'sent_back', 7)").run()).toThrow(/CHECK/);
    const before = old.db.prepare('SELECT * FROM flow_events ORDER BY id').all();
    old.close();
    const s = openStore(file);
    try {
      const d = s.database.db;
      expect(s.database.version).toBeGreaterThanOrEqual(18);
      expect(d.prepare('SELECT * FROM flow_events ORDER BY id').all()).toEqual(before.map((r) => ({ ...r, dispatch: null })));
      expect(s.flow.add({ agentId: 'a1', projectId: 'p1', kind: 'sent_back', at: 8, value: 1 })).toBe(true);
      expect(s.flow.forAgent('a1').map((e) => [e.kind, e.value ?? null])).toEqual([
        ['card_started', null],
        ['gate_verified', 2],
        ['merged', 900],
        ['gate_batch', null],
        ['asked', 90_000],
        ['sent_back', 1],
      ]);
      expect(() => d.prepare("INSERT INTO flow_events (agent_id, project_id, kind, at) VALUES ('a1', 'p1', 'title', 9)").run()).toThrow(/CHECK/);
      const idx = (d.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'flow_events' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
      expect(idx).toEqual(['flow_events_agent', 'flow_events_at', 'flow_events_board']);
      const fk = d.prepare('PRAGMA foreign_key_list(flow_events)').all() as Array<{ table: string; on_delete: string }>;
      expect(fk).toEqual([expect.objectContaining({ table: 'agents', on_delete: 'CASCADE' })]);
    } finally {
      s.close();
    }
  });
});

describe('migration 19: flow_events.dispatch', () => {
  it('adds the column to a database at version 18, keeping its rows, ids and indexes; a new approval keeps its waits', () => {
    const file = join(tempDir(), 'oide.db');
    const old = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 18) });
    old.db.prepare("INSERT INTO projects (id, path, path_key, name, created_at, last_opened_at) VALUES ('p1', '/code/x', '/code/x', 'x', 1, 1)").run();
    old.db.prepare("INSERT INTO agents (id, project_id, title, spec, status, created_at, updated_at) VALUES ('a1', 'p1', 't', '{}', 'running', 1, 1)").run();
    const insert = old.db.prepare('INSERT INTO flow_events (id, agent_id, project_id, kind, at, value, board_id, card_id, landing) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run(3, 'a1', 'p1', 'card_approved', 1, null, 'b1', 'c1', null);
    insert.run(4, 'a1', 'p1', 'started', 2, null, null, null, null);
    insert.run(9, 'a1', 'p1', 'merged', 4, 900, null, null, '{"ms":{},"holds":{},"checkRuns":0}');
    const before = old.db.prepare('SELECT * FROM flow_events ORDER BY id').all();
    old.close();
    const s = openStore(file);
    try {
      const d = s.database.db;
      expect(s.database.version).toBeGreaterThanOrEqual(19);
      expect(d.prepare('SELECT * FROM flow_events ORDER BY id').all()).toEqual(before.map((r) => ({ ...r, dispatch: null })));
      expect(s.flow.forAgent('a1')[0]).toEqual({ agentId: 'a1', projectId: 'p1', kind: 'card_approved', at: 1, boardId: 'b1', cardId: 'c1' });
      const dispatch = { ms: { blocked: 60_000, closed: 5000 } };
      expect(s.flow.add({ agentId: 'a1', projectId: 'p1', kind: 'card_approved', at: 10, boardId: 'b1', cardId: 'c2', dispatch }, { once: true })).toBe(true);
      expect(s.flow.forAgent('a1').at(-1)).toMatchObject({ kind: 'card_approved', cardId: 'c2', dispatch });
      const idx = (d.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'flow_events' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
      expect(idx).toEqual(['flow_events_agent', 'flow_events_at', 'flow_events_board']);
    } finally {
      s.close();
    }
  });
});

describe('FlowRepo', () => {
  it('records moments in order and reads an agent trail', () => {
    const { s, p } = setup();
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'started', at: 10 })).toBe(true);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'submitted', at: 20 })).toBe(true);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'gate_verified', at: 30, value: 0 })).toBe(true);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'merged', at: 40, value: 12_345 })).toBe(true);
    expect(s.flow.forAgent('a1')).toEqual([
      { agentId: 'a1', projectId: p.id, kind: 'started', at: 10 },
      { agentId: 'a1', projectId: p.id, kind: 'submitted', at: 20 },
      { agentId: 'a1', projectId: p.id, kind: 'gate_verified', at: 30, value: 0 },
      { agentId: 'a1', projectId: p.id, kind: 'merged', at: 40, value: 12_345 },
    ]);
  });

  it('`once` writes a kind once per agent (and per card); an unknown agent writes nothing', () => {
    const { s, p } = setup();
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'started', at: 1 }, { once: true })).toBe(true);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'started', at: 2 }, { once: true })).toBe(false);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'card_started', at: 3, boardId: 'b1', cardId: 'c1' }, { once: true })).toBe(true);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'card_started', at: 4, boardId: 'b1', cardId: 'c1' }, { once: true })).toBe(false);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'card_started', at: 5, boardId: 'b1', cardId: 'c2' }, { once: true })).toBe(true);
    expect(s.flow.add({ agentId: 'gone', projectId: p.id, kind: 'started', at: 1 })).toBe(false);
    expect(s.flow.forAgent('a1').map((e) => e.at)).toEqual([1, 3, 5]);
    expect(s.flow.forAgent('gone')).toEqual([]);
  });

  it('keeps the oIDE version and the checks list of a gate end; refuses anything that is not one', () => {
    const { s, p } = setup();
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'gate_verified', at: 30, value: 0, oideVersion: '0.42.1', checksList: 'a1b2c3d4e5f6' })).toBe(true);
    expect(s.flow.forAgent('a1')).toEqual([{ agentId: 'a1', projectId: p.id, kind: 'gate_verified', at: 30, value: 0, oideVersion: '0.42.1', checksList: 'a1b2c3d4e5f6' }]);
    // Versions and hashes only: never a path, a branch or free text.
    expect(() => s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'gate_failed', at: 31, oideVersion: 'main' })).toThrow();
    expect(() => s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'gate_failed', at: 31, checksList: '/repo/.oide/checks.json' })).toThrow();
  });

  it('setLanding keeps a landing’s times on the merge it made, never on an earlier one or without one', () => {
    const { s, p } = setup();
    const landing = { ms: { waiting: 60_000, holding: 5000, checking: 120_000 }, holds: { main_dirty: 5000 }, checkRuns: 1 };
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'merged', at: 40, value: 9 });
    expect(s.flow.setLanding('a1', landing, 41)).toBe(false);
    expect(s.flow.forAgent('a1')[0]!.landing).toBeUndefined();
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'merged', at: 50 });
    expect(s.flow.setLanding('a1', landing, 45)).toBe(true);
    expect(s.flow.forAgent('a1').map((e) => [e.at, e.value, e.landing])).toEqual([
      [40, 9, undefined],
      [50, undefined, landing],
    ]);
    expect(s.flow.setLanding('a2', landing, 0)).toBe(false);
    // Known states and reasons only: never a name or a path.
    expect(() => s.flow.setLanding('a1', { ...landing, holds: { '/repo/README.md': 1 } } as never, 45)).toThrow();
  });

  it('a landing this build cannot read is left out; the merge still counts', () => {
    const { s, p } = setup();
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'merged', at: 40 });
    for (const bad of ['{"ms":{"teleporting":5},"holds":{},"checkRuns":0}', 'not json']) {
      s.database.db.prepare('UPDATE flow_events SET landing = ?').run(bad);
      expect(s.flow.forAgent('a1')).toEqual([{ agentId: 'a1', projectId: p.id, kind: 'merged', at: 40 }]);
    }
  });

  it('waits this build cannot read are left out; the approval still counts', () => {
    const { s, p } = setup();
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'card_approved', at: 40, boardId: 'b1', cardId: 'c1' });
    for (const bad of ['{"ms":{"teleporting":5}}', '{"ms":{"paused":-1}}', 'not json']) {
      s.database.db.prepare('UPDATE flow_events SET dispatch = ?').run(bad);
      expect(s.flow.forAgent('a1')).toEqual([{ agentId: 'a1', projectId: p.id, kind: 'card_approved', at: 40, boardId: 'b1', cardId: 'c1' }]);
    }
    // Known reasons only: never a name or a path.
    expect(() => s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'card_approved', at: 41, dispatch: { ms: { '/repo': 1 } } as never })).toThrow();
  });

  it('rejects values that are not small whole numbers', () => {
    const { s, p } = setup();
    expect(() => s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'merged', at: 1, value: -1 })).toThrow();
    expect(() => s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'merged', at: 1, value: 1.5 })).toThrow();
    expect(() => s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'nope' as 'merged', at: 1 })).toThrow();
  });

  it('trailsSince returns whole trails of the agents with an event in the range', () => {
    const { s, p } = setup();
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'started', at: 10 });
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'merged', at: 100 });
    s.flow.add({ agentId: 'a2', projectId: p.id, kind: 'started', at: 20 });
    expect(s.flow.trailsSince(50).map((e) => [e.agentId, e.kind])).toEqual([
      ['a1', 'started'],
      ['a1', 'merged'],
    ]);
    expect(s.flow.trailsSince(0)).toHaveLength(3);
    expect(s.flow.trailsSince(101)).toEqual([]);
  });

  it('trailsForBoard returns whole trails of the agents started on that board', () => {
    const { s, p } = setup();
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'started', at: 10 });
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'card_started', at: 11, boardId: 'b1', cardId: 'c1' });
    s.flow.add({ agentId: 'a2', projectId: p.id, kind: 'card_started', at: 12, boardId: 'b2', cardId: 'c9' });
    expect(s.flow.trailsForBoard('b1').map((e) => e.kind)).toEqual(['started', 'card_started']);
    expect(s.flow.trailsForBoard('b3')).toEqual([]);
  });

  it('deleteAgent drops an agent’s events, or only some kinds', () => {
    const { s, p } = setup();
    for (const kind of ['started', 'archived', 'discarded', 'merged'] as const) s.flow.add({ agentId: 'a1', projectId: p.id, kind, at: 1 });
    s.flow.add({ agentId: 'a2', projectId: p.id, kind: 'started', at: 1 });
    expect(s.flow.deleteAgent('a1', ['archived', 'discarded'])).toBe(2);
    expect(s.flow.forAgent('a1').map((e) => e.kind)).toEqual(['started', 'merged']);
    expect(s.flow.deleteAgent('a1', [])).toBe(0);
    expect(s.flow.deleteAgent('a1')).toBe(2);
    expect(s.flow.forAgent('a1')).toEqual([]);
    expect(s.flow.forAgent('a2')).toHaveLength(1);
  });

  it('goes with the agent on delete (and with its project); archiving keeps it', () => {
    const { s, p } = setup();
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'started', at: 10 });
    s.flow.add({ agentId: 'a2', projectId: p.id, kind: 'started', at: 10 });
    s.agents.update('a1', { archivedAt: 50, archiveReason: 'merged' });
    expect(s.flow.forAgent('a1')).toHaveLength(1);
    expect(s.agents.remove('a1')).toBe(true);
    expect(s.flow.forAgent('a1')).toEqual([]);
    expect(s.flow.forAgent('a2')).toHaveLength(1);
    s.projects.remove(p.id);
    expect(s.flow.forAgent('a2')).toEqual([]);
  });
});
