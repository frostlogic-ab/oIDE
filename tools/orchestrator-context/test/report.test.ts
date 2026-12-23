import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { AgentEventDraft } from '../../../packages/protocol/src/index.js';
import { openStore } from '../../../packages/store/src/index.js';
import { beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../report.mjs', import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], { encoding: 'utf8' });

/** Everything the output must never hold. */
const SECRETS = ['Zebra', 'Walrus', 'Pelican', 'Ocelot', 'Narwhal', 'Lemur', 'Gibbon', 'Heron', 'Falcon', 'Badger'];

const usage = (messageId: string, cacheRead: number, cacheCreation: number): AgentEventDraft => ({ type: 'usage', messageId, usage: { input: 0, output: 1, cacheRead, cacheCreation } });
const end: AgentEventDraft = { type: 'result', subtype: 'success', isError: false, text: 'Badger is done' };
const EVENTS: AgentEventDraft[] = [
  { type: 'title-changed', title: 'Zebra launch' },
  { type: 'user-text', text: 'Tell Walrus to start' },
  { type: 'thinking', messageId: 'm1', text: 'Pelican first' },
  usage('m1', 0, 42_300),
  { type: 'tool-use', toolUseId: 't1', name: 'mcp__oide__oide_invoke', input: { command: 'agents.list', input: { goal: 'Ocelot' } } },
  { type: 'tool-use', toolUseId: 't2', name: 'mcp__oide__oide_invoke', input: { command: 'Narwhal.secret', input: {} } },
  { type: 'tool-result', toolUseId: 't1', isError: false, content: 'Lemur is running' },
  { type: 'tool-result', toolUseId: 't2', isError: true, content: 'Lemur is unknown' },
  { type: 'assistant-text', messageId: 'm2', text: 'Gibbon runs now' },
  usage('m2', 42_300, 2_000),
  end,
  { type: 'user-text', text: 'Heron finished', origin: 'oide', notice: 'Falcon finished' },
  { type: 'assistant-text', messageId: 'm3', text: 'NOTHING_TO_SAY' },
  usage('m3', 44_300, 400),
  end,
];

describe('tools/orchestrator-context/report.mjs', () => {
  let db: string;

  beforeAll(() => {
    db = join(mkdtempSync(join(tmpdir(), 'oide-context-report-')), 'oide.db');
    // The store makes the schema; the rows go in by hand.
    openStore(db).close();
    const sql = new DatabaseSync(db);
    sql.prepare("INSERT INTO projects (id, name, path, path_key, created_at) VALUES ('p1', 'Zebra', 'C:/Zebra', 'c:/zebra', 1)").run();
    const agent = sql.prepare("INSERT INTO agents (id, project_id, title, spec, status, created_at, updated_at) VALUES (?, 'p1', 'Zebra launch', ?, 'done', ?, ?)");
    const event = sql.prepare('INSERT INTO events (agent_id, seq, type, ts, data) VALUES (?, ?, ?, ?, ?)');
    const add = (id: string, kind: string | undefined, at: number, events: AgentEventDraft[]) => {
      agent.run(id, JSON.stringify({ ...(kind ? { kind } : {}), goal: 'Walrus' }), at, at);
      events.forEach((e, seq) => event.run(id, seq, e.type, at + seq, JSON.stringify({ ...e, agentId: id, seq, ts: at + seq })));
    };
    add('old', 'orchestrator', 1_000, [{ type: 'user-text', text: 'Walrus' }, usage('m1', 0, 7_777), end]);
    add('new', 'orchestrator', 2_000, EVENTS);
    // Newer, but not an orchestrator.
    add('builder', undefined, 3_000, [{ type: 'user-text', text: 'Walrus' }, usage('m1', 0, 9_999), end]);
    sql.prepare("INSERT INTO event_summaries (agent_id, from_seq, to_seq, from_ts, to_ts, count, data) VALUES ('old', 0, 0, 1, 1, 1, '{}')").run();
    sql.close();
  });

  it('prints the newest orchestrator, numbers and names only', () => {
    const r = run('--db', db);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('| Context at the start | 42,300 |');
    expect(r.stdout).toContain('| Context at the end | 44,700 |');
    expect(r.stdout).toContain('| Turns started (person / notice / other) | 2 (1 / 1 / 0) |');
    expect(r.stdout).toContain('| Notice turns that ended in the quiet reply | 1 (100%) |');
    expect(r.stdout).toContain('`mcp__oide__oide_invoke`');
    expect(r.stdout).toContain('`agents.list`');
    expect(r.stdout).toContain('is an estimate');
    for (const s of SECRETS) expect(r.stdout, s).not.toContain(s);
  });

  it('--json gives the report as JSON, with none of the text either', () => {
    const r = run('--db', db, '--json');
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(report).toMatchObject({ context: { start: 42_300, end: 44_700, peak: 44_700 }, turns: { person: 1, notice: 1, other: 0 }, quietNoticeTurns: 1, unreadableEvents: 0, olderEventsRemoved: false });
    expect(report.growth).toMatchObject({ estimate: true, total: 2_400, notices: { count: 1 } });
    for (const s of SECRETS) expect(r.stdout, s).not.toContain(s);
  });

  it('says what the retention removed, only for an agent it removed events of', () => {
    expect(run('--db', db, '--agent', 'old').stdout).toContain('The 30-day retention removed old events (of an orchestrator only bookkeeping, such as usage)');
    expect(run('--db', db).stdout).not.toContain('retention');
  });

  it('--agent picks another one; without a database, an agent or --db it says why and fails', () => {
    expect(run('--db', db, '--agent', 'old', '--json').stdout).toContain('7777');
    for (const args of [['--db', db, '--agent', 'nobody'], ['--db', join(db, 'missing')], [], ['--nope']]) {
      const r = run(...args);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr.trim()).not.toBe('');
    }
  });

  it('opens the database read-only and leaves it as it was', () => {
    const before = readFileSync(db);
    run('--db', db);
    expect(readFileSync(db).equals(before)).toBe(true);
    expect(readFileSync(SCRIPT, 'utf8')).toContain('new DatabaseSync(file, { readOnly: true })');
  });
});
