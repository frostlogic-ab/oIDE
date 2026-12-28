import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VaultLogEvent, VaultLogProblem } from '@oide/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, VaultError, VaultStore, type Database } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

const PASS = 'correct horse battery staple';
const CHEAP = { N: 2 ** 10, r: 8, p: 1 };

const open: Database[] = [];

/** A Vault whose clock the test sets. Row n of `fill` has the time n * 100. */
async function made(file = ':memory:') {
  const d = openDatabase(file);
  open.push(d);
  const clock = { at: 1 };
  const vault = new VaultStore(d, { scryptCost: CHEAP, now: () => clock.at });
  await vault.create(PASS);
  const at = (time: number, event: VaultLogEvent) => {
    clock.at = time;
    vault.log.append(event);
  };
  const fill = (count: number) => {
    for (let n = 1; n <= count; n++) at(n * 100, access({ reason: `reason ${n}` }));
  };
  return { d, vault, clock, at, fill };
}

const access = (over: Partial<Extract<VaultLogEvent, { kind: 'access' }>> = {}): VaultLogEvent => ({
  kind: 'access',
  agent: { id: 'agt-1', name: 'Fix the webhook' },
  project: { id: 'prj-1', name: 'shop' },
  entry: { id: 'ent-1', name: 'Stripe test key' },
  reason: 'Run the webhook tests',
  target: { host: 'api.stripe.com' },
  decision: 'once',
  decidedBy: 'person',
  result: { ok: true, code: 200 },
  ...over,
});

const blobOf = (d: Database, seq: number) => Buffer.from((d.db.prepare('SELECT data FROM vault_log WHERE seq = ?').get(seq) as { data: Uint8Array }).data);
const putBlob = (d: Database, seq: number, data: Uint8Array) => d.db.prepare('INSERT OR REPLACE INTO vault_log (seq, data) VALUES (?, ?)').run(seq, data);
const drop = (d: Database, seq: number) => d.db.prepare('DELETE FROM vault_log WHERE seq = ?').run(seq);
const flipped = (blob: Buffer) => {
  const bad = Buffer.from(blob);
  bad[bad.length - 1]! ^= 1;
  return bad;
};
const seqs = (page: { rows: Array<{ seq: number }> }) => page.rows.map((r) => r.seq);

function errorOf(fn: () => unknown): VaultError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(VaultError);
    return e as VaultError;
  }
  throw new Error('Nothing was thrown');
}

afterEach(() => {
  for (const d of open.splice(0)) d.close();
  cleanup();
});

describe('writing and reading the log', () => {
  it('gives back every field, newest first', async () => {
    const { vault, at } = await made();
    const events: VaultLogEvent[] = [
      { kind: 'person', action: 'create' },
      { kind: 'person', action: 'add', entry: { id: 'ent-1', name: 'Stripe test key' } },
      { kind: 'person', action: 'edit', entry: { id: 'ent-1', name: 'Stripe test key' }, changed: ['note', 'hosts-added'] },
      access({ work: { kind: 'card', boardId: 'brd-1', id: 'c-1', name: 'Test the webhooks' }, startedBy: { kind: 'autopilot' } }),
      access({ work: { kind: 'schedule', id: 'sch-1', name: 'Nightly' }, startedBy: { kind: 'schedule' }, target: { command: 'npm publish' }, decision: 'always', decidedBy: 'grant', result: { ok: false } }),
      access({ startedBy: { kind: 'agent', id: 'agt-0', name: 'Lead' }, decision: 'no-answer', decidedBy: undefined, result: undefined }),
      { kind: 'oide', action: 'restarted' },
    ];
    events.forEach((e, i) => at((i + 1) * 100, e));
    expect(vault.log.list()).toEqual({ rows: events.map((event, i) => ({ seq: i + 1, at: (i + 1) * 100, event })).reverse(), unreadable: 0 });
    expect(vault.log.check()).toEqual([]);
  });

  it('gives pages, and says when there is no older row', async () => {
    const { vault, fill } = await made();
    expect(vault.log.list()).toEqual({ rows: [], unreadable: 0 });
    fill(5);
    const first = vault.log.list({ limit: 2 });
    expect([seqs(first), first.next]).toEqual([[5, 4], 4]);
    const second = vault.log.list({ limit: 2, before: first.next });
    expect([seqs(second), second.next]).toEqual([[3, 2], 2]);
    const third = vault.log.list({ limit: 2, before: second.next });
    expect([seqs(third), third.next]).toEqual([[1], undefined]);
    expect(vault.log.list({ limit: 5 }).next).toBeUndefined();
    expect(errorOf(() => vault.log.list({ limit: 0 })).code).toBe('invalid');
  });

  it('filters by entry, agent and project, also together and across pages', async () => {
    const { vault, at } = await made();
    const entry2 = { id: 'ent-2', name: 'Deploy key' };
    at(100, access());
    at(200, access({ entry: entry2 }));
    at(300, access({ agent: { id: 'agt-2', name: 'Deploy' } }));
    at(400, access({ project: { id: 'prj-2', name: 'site' } }));
    at(500, { kind: 'person', action: 'show', entry: entry2 });
    at(600, { kind: 'person', action: 'lock' });
    at(700, access({ agent: undefined, decision: 'revoked' }));

    expect(seqs(vault.log.list({ entryId: 'ent-2' }))).toEqual([5, 2]);
    expect(seqs(vault.log.list({ agentId: 'agt-1' }))).toEqual([4, 2, 1]);
    expect(seqs(vault.log.list({ projectId: 'prj-1' }))).toEqual([7, 3, 2, 1]);
    expect(seqs(vault.log.list({ entryId: 'ent-1', agentId: 'agt-1', projectId: 'prj-1' }))).toEqual([1]);
    expect(seqs(vault.log.list({ agentId: 'nobody' }))).toEqual([]);

    const page = vault.log.list({ agentId: 'agt-1', limit: 2 });
    expect([seqs(page), page.next]).toEqual([[4, 2], 2]);
    expect(vault.log.list({ agentId: 'agt-1', limit: 2, before: page.next })).toMatchObject({ rows: [{ seq: 1 }] });
  });

  it('knows the last use of each entry, also of one added later and after a lock', async () => {
    const { vault, at } = await made();
    const entry2 = { id: 'ent-2', name: 'Deploy key' };
    expect([...vault.log.lastUses()]).toEqual([]);
    at(100, access());
    at(200, access({ entry: entry2 }));
    // Asked, allowed and shown, but not used.
    at(300, access({ entry: { id: 'ent-3', name: 'Never used' }, result: undefined }));
    at(400, { kind: 'person', action: 'show', entry: entry2 });
    const first = { id: 'agt-1', name: 'Fix the webhook' };
    expect([...vault.log.lastUses()]).toEqual([['ent-1', { at: 100, agent: first }], ['ent-2', { at: 200, agent: first }]]);
    at(500, access({ agent: { id: 'agt-2', name: 'Deploy' }, result: { ok: false, code: 401 } }));
    const now = [['ent-1', { at: 500, agent: { id: 'agt-2', name: 'Deploy' } }], ['ent-2', { at: 200, agent: first }]];
    expect([...vault.log.lastUses()]).toEqual(now);
    vault.lock();
    expect(errorOf(() => vault.log.lastUses()).code).toBe('locked');
    await vault.unlock(PASS);
    expect([...vault.log.lastUses()]).toEqual(now);
  });

  it('knows every agent and project by its last name, the newest last, and says when rows were written', async () => {
    const { vault, at } = await made();
    let added = 0;
    vault.log.onAdded = () => added++;
    at(100, access());
    at(200, access({ agent: { id: 'agt-2', name: 'Deploy' }, project: { id: 'prj-2', name: 'site' } }));
    at(300, access({ agent: { id: 'agt-1', name: 'Fix it at last' } }));
    at(400, { kind: 'person', action: 'show', entry: { id: 'ent-1', name: 'Stripe test key' } });
    expect(added).toBe(4);
    expect([...vault.log.seen().agents]).toEqual([['agt-2', 'Deploy'], ['agt-1', 'Fix it at last']]);
    expect([...vault.log.seen().projects]).toEqual([['prj-2', 'site'], ['prj-1', 'shop']]);

    vault.lock();
    at(500, access({ agent: { id: 'agt-3', name: 'Late' } }));
    // Nothing is written while it is locked.
    expect(added).toBe(4);
    await vault.unlock(PASS);
    expect(added).toBe(5);
    expect([...vault.log.seen().agents.keys()]).toEqual(['agt-2', 'agt-1', 'agt-3']);
  });

  it('keeps the rows of a removed entry, with the name it had at the time', async () => {
    const { vault, at } = await made();
    const { id, name } = vault.addEntry({ kind: 'token', name: 'Old name', secret: { value: 'v' } });
    at(100, access({ entry: { id, name } }));
    const renamed = vault.updateEntry(id, { name: 'New name' });
    vault.removeEntry(id);
    at(200, { kind: 'person', action: 'remove', entry: { id, name: renamed.name } });
    expect(vault.log.list({ entryId: id }).rows.map((r) => 'entry' in r.event && r.event.entry?.name)).toEqual(['New name', 'Old name']);
  });

  it('writes a row together with the change it is about, or neither', async () => {
    const { d, vault, fill } = await made();
    fill(1);
    expect(() =>
      d.transaction(() => {
        vault.log.append(access());
        throw new Error('the change failed');
      }),
    ).toThrow('the change failed');
    expect(seqs(vault.log.list())).toEqual([1]);
    expect(vault.log.check()).toEqual([]);
  });

  it('refuses a field for a value, and a decision without who made it, naming no content', async () => {
    const { vault } = await made();
    const bad = [
      { ...access(), value: 'MARKq7' },
      { ...access(), entry: { id: 'ent-1', name: 'x', secret: { value: 'MARKq7' } } },
      { ...access(), result: { ok: true, output: 'MARKq7' } },
      { ...access(), target: { host: 'a.example', MARKq7: 1 } },
      { ...access(), decidedBy: undefined },
      { kind: 'person', action: 'show' },
      { kind: 'person', action: 'edit', entry: { id: 'ent-1' } },
      { kind: 'person', action: 'edit', entry: { id: 'ent-1' }, changed: ['MARKq7'] },
      { kind: 'person', action: 'unlock', passphrase: 'MARKq7' },
    ];
    for (const event of bad) {
      const e = errorOf(() => vault.log.append(event as VaultLogEvent));
      expect(e.code).toBe('invalid');
      expect(`${e.message} ${e.stack}`).not.toContain('MARKq7');
      expect(e.cause).toBeUndefined();
    }
    expect(vault.log.list().rows).toEqual([]);
  });

  it('has no command that deletes or changes a row', async () => {
    const { vault } = await made();
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(vault.log)).filter((n) => /delete|remove|clear|update|edit|prune/i.test(n))).toEqual([]);
  });
});

describe('the check', () => {
  type Made = Awaited<ReturnType<typeof made>>;
  const cases: Array<{ what: string; harm: (m: Made) => void; found: VaultLogProblem[] }> = [
    { what: 'a changed row', harm: ({ d }) => putBlob(d, 3, flipped(blobOf(d, 3))), found: [{ from: 200, to: 400 }] },
    { what: 'a row removed from the middle', harm: ({ d }) => drop(d, 3), found: [{ from: 200, to: 400 }] },
    { what: 'the first row removed', harm: ({ d }) => drop(d, 1), found: [{ to: 200 }] },
    { what: 'the newest row removed', harm: ({ d }) => drop(d, 6), found: [{ from: 500, to: 600 }] },
    { what: 'the newest row changed', harm: ({ d }) => putBlob(d, 6, flipped(blobOf(d, 6))), found: [{ from: 500, to: 600 }] },
    {
      what: 'two rows swapped',
      harm: ({ d }) => {
        const [two, three] = [blobOf(d, 2), blobOf(d, 3)];
        putBlob(d, 2, three);
        putBlob(d, 3, two);
      },
      found: [{ from: 100, to: 400 }],
    },
    {
      what: 'two places at once',
      harm: ({ d }) => {
        drop(d, 2);
        drop(d, 5);
      },
      found: [
        { from: 100, to: 300 },
        { from: 400, to: 600 },
      ],
    },
    { what: 'a row added at the end', harm: ({ d }) => putBlob(d, 7, blobOf(d, 6)), found: [{ from: 600 }] },
    { what: 'a row with a number JavaScript cannot hold', harm: ({ d }) => d.db.exec("INSERT INTO vault_log (seq, data) VALUES (9223372036854775807, x'00')"), found: [{ from: 600 }] },
    { what: 'text in place of a blob', harm: ({ d }) => d.db.exec("UPDATE vault_log SET data = 'text' WHERE seq = 3"), found: [{ from: 200, to: 400 }] },
    { what: 'the kept number and hash removed', harm: ({ d }) => drop(d, 0), found: [{ from: 600 }] },
    { what: 'every row removed', harm: ({ d }) => d.db.exec('DELETE FROM vault_log WHERE seq > 0'), found: [{ to: 600 }] },
    { what: 'the whole table emptied', harm: ({ d }) => d.db.exec('DELETE FROM vault_log'), found: [{}] },
  ];

  it.each(cases)('reports $what, with the times around it, also after more rows and an unlock', async ({ harm, found }) => {
    const m = await made();
    m.fill(6);
    expect(m.vault.log.check()).toEqual([]);
    harm(m);
    expect(m.vault.log.check()).toEqual(found);

    // Logging goes on, and what comes after does not cover it up.
    m.vault.lock();
    await m.vault.unlock(PASS);
    m.at(700, access());
    m.at(800, access());
    expect(m.vault.log.list({ limit: 2 }).rows.map((r) => r.at)).toEqual([800, 700]);
    expect(m.vault.log.check()).not.toEqual([]);
  });

  it('reports an older number and hash put back, and keeps the rows after it', async () => {
    const { d, vault, fill, at } = await made();
    fill(3);
    const older = blobOf(d, 0);
    at(400, access());
    at(500, access());
    putBlob(d, 0, older);
    expect(vault.log.check()).toEqual([{ from: 300 }]);
    at(600, access());
    expect(seqs(vault.log.list())).toEqual([6, 5, 4, 3, 2, 1]);
    expect(vault.log.check()).toEqual([{ from: 500, to: 600 }]);
  });

  it('counts unreadable rows in a page and still gives the others', async () => {
    const { d, vault, fill } = await made();
    fill(3);
    putBlob(d, 2, flipped(blobOf(d, 2)));
    expect(vault.log.list()).toMatchObject({ rows: [{ seq: 3 }, { seq: 1 }], unreadable: 1 });
  });
});

describe('while the Vault is locked', () => {
  it('writes what happened then at the next unlock, with its own time and in order', async () => {
    const { d, vault, clock, at } = await made();
    at(100, { kind: 'person', action: 'lock' });
    vault.lock();
    at(200, { kind: 'oide', action: 'restarted' });
    at(300, access({ entry: undefined, decision: undefined, decidedBy: undefined, result: undefined }));
    expect((d.db.prepare('SELECT count(*) AS n FROM vault_log WHERE seq > 0').get() as { n: number }).n).toBe(1);
    expect(errorOf(() => vault.log.list()).code).toBe('locked');
    expect(errorOf(() => vault.log.check()).code).toBe('locked');

    clock.at = 900;
    await expect(vault.unlock('wrong')).rejects.toMatchObject({ code: 'wrong_passphrase' });
    await vault.unlock(PASS);
    at(1000, { kind: 'person', action: 'unlock' });
    expect(vault.log.list().rows.map((r) => [r.at, r.event.kind])).toEqual([
      [1000, 'person'],
      [300, 'access'],
      [200, 'oide'],
      [100, 'person'],
    ]);
    expect(vault.log.check()).toEqual([]);

    // Once only.
    vault.lock();
    await vault.unlock(PASS);
    expect(vault.log.list().rows).toHaveLength(4);
  });

  it('stays locked when those rows cannot be written, and keeps them for the next try', async () => {
    const { d, vault, at } = await made();
    vault.lock();
    at(200, access());
    d.db.exec("CREATE TRIGGER full BEFORE INSERT ON vault_log BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await expect(vault.unlock(PASS)).rejects.toThrow('disk full');
    expect(vault.state()).toBe('locked');
    d.db.exec('DROP TRIGGER full');
    await vault.unlock(PASS);
    expect(vault.log.list().rows.map((r) => r.at)).toEqual([200]);
  });

  it('refuses a row when there is no Vault', () => {
    const d = openDatabase(':memory:');
    open.push(d);
    expect(errorOf(() => new VaultStore(d).log.append(access())).code).toBe('none');
  });
});

describe('what is on disk', () => {
  it('holds no text of a row, also not of one made while locked', async () => {
    const dir = tempDir();
    const file = join(dir, 'oide.db');
    const { d, vault, at } = await made(file);
    d.db.prepare("INSERT INTO ui_state (key, data, updated_at) VALUES ('control', 'READABLEq7', 0)").run();
    const marks = ['MARKAGENTq7', 'MARKPROJECTq7', 'MARKCARDq7', 'MARKENTRYq7', 'MARKREASONq7', 'markhostq7.example', 'markcommandq7 run', 'no-answer'];
    const marked = access({
      agent: { id: 'agt-1', name: marks[0]! },
      project: { id: 'prj-1', name: marks[1]! },
      work: { kind: 'card', boardId: 'brd-1', id: 'c-1', name: marks[2]! },
      entry: { id: 'ent-1', name: marks[3]! },
      reason: marks[4]!,
      target: { host: marks[5]! },
      decision: 'no-answer',
      decidedBy: undefined,
    });
    at(100, marked);
    at(200, { ...marked, target: { command: marks[6]! } } as VaultLogEvent);
    vault.lock();
    at(300, marked);

    const look = (name: string) => {
      const copy = join(dir, name);
      d.db.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
      for (const [place, bytes] of Object.entries({ wal: readFileSync(`${file}-wal`), copy: readFileSync(copy) })) {
        // The search does find what is stored readable.
        expect(bytes.includes('READABLEq7'), place).toBe(true);
        for (const m of marks) {
          expect(bytes.includes(m), `${m} in ${place}`).toBe(false);
          expect(bytes.includes(Buffer.from(m, 'utf16le')), `${m} (UTF-16) in ${place}`).toBe(false);
        }
      }
    };
    look('locked.db');
    await vault.unlock(PASS);
    expect(vault.log.list().rows).toHaveLength(3);
    look('open.db');
    d.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const main = readFileSync(file);
    expect(main.includes('READABLEq7')).toBe(true);
    for (const m of marks) expect(main.includes(m), `${m} in main`).toBe(false);
  });
});
