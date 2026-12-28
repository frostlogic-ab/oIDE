import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, openDatabase, openStore, VAULT_VALUE_MAX_BYTES, VaultError, VaultStore, type Database, type VaultEntryInput, type VaultErrorCode } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

const PASS = 'correct horse battery staple';
const NEXT = 'another four random words';
/** The real cost takes a few tenths of a second and 128 MB for each try. */
const CHEAP = { N: 2 ** 10, r: 8, p: 1 };

const open: Database[] = [];
function database(file = ':memory:'): Database {
  const d = openDatabase(file);
  open.push(d);
  return d;
}
const vaultOn = (d: Database) => new VaultStore(d, { scryptCost: CHEAP });

async function made() {
  const d = database();
  const vault = vaultOn(d);
  const { recoveryCode } = await vault.create(PASS);
  return { d, vault, recoveryCode };
}

function errorOf(fn: () => unknown): VaultError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(VaultError);
    return e as VaultError;
  }
  throw new Error('Nothing was thrown');
}
const refused = (p: Promise<unknown>, code: VaultErrorCode) => expect(p).rejects.toMatchObject({ name: 'VaultError', code });

const token = (over: Partial<Extract<VaultEntryInput, { kind: 'token' }>> = {}): VaultEntryInput => ({
  kind: 'token',
  name: 'Stripe test key',
  note: 'For the webhook tests',
  hosts: ['api.stripe.com'],
  secret: { value: 'stripe-value' },
  ...over,
});

const blobOf = (d: Database, id: string) => Buffer.from((d.db.prepare('SELECT data FROM vault_entries WHERE id = ?').get(id) as { data: Uint8Array }).data);
const putBlob = (d: Database, id: string, data: Uint8Array) => d.db.prepare('UPDATE vault_entries SET data = ? WHERE id = ?').run(data, id);
const headerOf = (d: Database) => JSON.parse((d.db.prepare('SELECT data FROM vault_header').get() as { data: string }).data);

afterEach(() => {
  for (const d of open.splice(0)) d.close();
  cleanup();
});

describe('opening and closing the Vault', () => {
  it('goes from none to open to locked, and opens with the passphrase and with the code', async () => {
    const d = database();
    const vault = vaultOn(d);
    expect(vault.state()).toBe('none');
    await refused(vault.unlock(PASS), 'none');
    expect(errorOf(() => vault.listEntries()).code).toBe('none');

    const { recoveryCode } = await vault.create(PASS);
    expect(vault.state()).toBe('open');
    const { id } = vault.addEntry(token());
    vault.lock();
    expect(vault.state()).toBe('locked');

    await vault.unlock(PASS);
    expect(vault.readEntry(id).secret).toEqual({ value: 'stripe-value' });
    vault.lock();
    await vault.unlockWithCode(recoveryCode);
    expect(vault.readEntry(id).secret).toEqual({ value: 'stripe-value' });

    // A restart: another object over the same database starts locked.
    const again = vaultOn(d);
    expect(again.state()).toBe('locked');
    await again.unlock(PASS);
    expect(again.readEntry(id).name).toBe('Stripe test key');
  });

  it('refuses a wrong passphrase and a wrong code, and stays locked', async () => {
    const { vault, recoveryCode } = await made();
    vault.lock();
    await refused(vault.unlock(`${PASS} `), 'wrong_passphrase');
    await refused(vault.unlock(''), 'wrong_passphrase');
    const other = (recoveryCode[0] === 'A' ? 'B' : 'A') + recoveryCode.slice(1);
    await refused(vault.unlockWithCode(other), 'wrong_code');
    await refused(vault.unlockWithCode('not a code'), 'wrong_code');
    expect(vault.state()).toBe('locked');
  });

  it('is made once, and not with an empty passphrase', async () => {
    const d = database();
    const vault = vaultOn(d);
    await refused(vault.create('  '), 'invalid');
    const both = await Promise.allSettled([vault.create(PASS), vault.create(NEXT)]);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    await refused(vault.create(NEXT), 'exists');
    expect(await vault.checkPassphrase(PASS)).toBe(true);
  });

  it('makes no new Vault over the rows of one whose header is gone', async () => {
    const { d, vault } = await made();
    vault.addEntry(token());
    d.db.exec('DELETE FROM vault_header');
    await refused(vaultOn(d).create(NEXT), 'damaged');
  });

  it('overwrites the key when it locks, also when the store closes', async () => {
    const { vault } = await made();
    const key = vault['key']!;
    expect(key.some((b) => b !== 0)).toBe(true);
    vault.lock();
    expect(key.every((b) => b === 0)).toBe(true);
    expect(vault['key']).toBeUndefined();

    const s = openStore(':memory:');
    await s.vault.create(PASS);
    const second = s.vault['key']!;
    s.close();
    expect(second.every((b) => b === 0)).toBe(true);
  });

  it('keeps no recovery code in its queue once it has given it', async () => {
    const { vault } = await made();
    expect(await vault['queue']).toBeUndefined();
    await vault.replaceRecoveryCode(PASS);
    expect(await vault['queue']).toBeUndefined();
  });

  it('stays locked when it is locked while an unlock is under way', async () => {
    const { vault } = await made();
    vault.lock();
    const atOnce = vault.unlock(PASS);
    vault.lock();
    await refused(atOnce, 'locked');
    const later = vault.unlock(PASS);
    await new Promise((r) => setImmediate(r));
    vault.lock();
    await refused(later, 'locked');
    expect(vault.state()).toBe('locked');
  });

  it('uses scrypt with N = 2^17, r = 8, p = 1, and opens a Vault made at another cost', async () => {
    const d = database();
    await new VaultStore(d).create(PASS);
    expect(headerOf(d).passphrase).toMatchObject({ kdf: 'scrypt', cost: { N: 131072, r: 8, p: 1 } });

    const { d: cheap } = await made();
    expect(headerOf(cheap).passphrase.cost).toEqual(CHEAP);
    const v = new VaultStore(cheap);
    await v.unlock(PASS);
    expect(v.state()).toBe('open');
  });
});

describe('removing a Vault nobody can open', () => {
  const TABLES = ['vault_header', 'vault_entries', 'vault_grants', 'vault_requests', 'vault_system', 'vault_log'];
  const rows = (d: Database) => TABLES.map((t) => Number((d.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n));

  it('takes everything away after a copy that still opens, and a new one can be made', async () => {
    const file = join(tempDir(), 'oide.db');
    const d = database(file);
    const vault = vaultOn(d);
    const { recoveryCode } = await vault.create(PASS);
    const { id } = vault.addEntry(token());
    vault.addGrant({ entry: id, holder: { kind: 'agent', id: 'a', name: 'A', projectId: 'p' } });
    vault.addRequest({ id: 'r', at: 1, agent: 'a', project: 'p', entry: id, name: 'Stripe test key', use: { host: 'api.stripe.com' }, reason: 'x' });
    vault.putSystem('model:m1', { name: 'Gateway', values: { key: 'made-up' } });
    vault.setMoved('model-keys');
    vault.lock();
    // A row that waits for the next unlock belongs to this Vault, not to the next one.
    vault.log.append({ kind: 'oide', action: 'restarted' });
    expect(rows(d).every((n) => n > 0)).toBe(true);
    const copy = vault.removeAll();
    expect(rows(d)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(vault.state()).toBe('none');
    expect([vault.hasSystem('model:m1'), vault.hasMoved('model-keys')]).toEqual([false, false]);

    expect(dirname(copy)).toBe(dirname(file));
    // Not one of the `.v…` backups, of which only the newest are kept.
    expect(copy).toMatch(/oide\.db\.removed-vault-\d+\.bak$/);
    const old = vaultOn(database(copy));
    await old.unlockWithCode(recoveryCode);
    expect(old.readEntry(id).secret).toEqual({ value: 'stripe-value' });

    await vault.create(NEXT);
    vault.lock();
    await vault.unlock(NEXT);
    expect(vault.listEntries()).toEqual({ entries: [], damaged: [] });
    expect(vault.log.list().rows).toEqual([]);
    expect(vault.log.check()).toEqual([]);
  });

  it('refuses while it is open, and when there is none', async () => {
    const { vault } = await made();
    expect(errorOf(() => vault.removeAll()).code).toBe('unlocked');
    expect(vault.state()).toBe('open');
    expect(errorOf(() => vaultOn(database()).removeAll()).code).toBe('none');
  });

  it('removes nothing when the copy cannot be made, and one with a damaged header all the same', async () => {
    const dir = tempDir();
    const blocked = join(dir, 'not-a-folder');
    writeFileSync(blocked, '');
    const d = openDatabase(join(dir, 'oide.db'), { backupDir: blocked });
    open.push(d);
    const vault = vaultOn(d);
    await vault.create(PASS);
    vault.lock();
    expect(() => vault.removeAll()).toThrow();
    await vault.unlock(PASS);

    const other = database(join(dir, 'other.db'));
    const damaged = vaultOn(other);
    await damaged.create(PASS);
    damaged.lock();
    other.db.exec("UPDATE vault_header SET data = 'x'");
    expect(existsSync(damaged.removeAll())).toBe(true);
    expect(damaged.state()).toBe('none');
  });

  it('ends an unlock under way', async () => {
    const vault = vaultOn(database(join(tempDir(), 'oide.db')));
    await vault.create(PASS);
    vault.lock();
    const unlocking = vault.unlock(PASS);
    vault.removeAll();
    await expect(unlocking).rejects.toMatchObject({ name: 'VaultError' });
    expect(vault.state()).toBe('none');
  });
});

describe('the passphrase and the recovery code', () => {
  it('sets a new passphrase after opening with the code; the old one stops working', async () => {
    const { vault, recoveryCode } = await made();
    const { id } = vault.addEntry(token());
    await refused(vault.setPassphrase(NEXT), 'needs_code');
    vault.lock();
    await refused(vault.setPassphrase(NEXT), 'locked');
    await vault.unlockWithCode(recoveryCode);
    await vault.setPassphrase(NEXT);
    // Once for each opening with the code.
    await refused(vault.setPassphrase(PASS), 'needs_code');

    vault.lock();
    await refused(vault.unlock(PASS), 'wrong_passphrase');
    await vault.unlock(NEXT);
    expect(vault.readEntry(id).name).toBe('Stripe test key');
    vault.lock();
    await vault.unlockWithCode(recoveryCode);
    expect(vault.state()).toBe('open');
  });

  it('replaces the code with the passphrase; the old one stops working', async () => {
    const { vault, recoveryCode } = await made();
    await refused(vault.replaceRecoveryCode(NEXT), 'wrong_passphrase');
    const next = await vault.replaceRecoveryCode(PASS);
    expect(next.recoveryCode).not.toBe(recoveryCode);
    vault.lock();
    await refused(vault.replaceRecoveryCode(PASS), 'locked');
    await refused(vault.unlockWithCode(recoveryCode), 'wrong_code');
    await vault.unlockWithCode(next.recoveryCode);
    vault.lock();
    await vault.unlock(PASS);
    expect(vault.state()).toBe('open');
  });

  it('shows the code in eight groups of four and reads it without case, spaces or dashes', async () => {
    const { vault, recoveryCode } = await made();
    expect(recoveryCode).toMatch(/^([2-9A-HJ-NP-Z]{4}-){7}[2-9A-HJ-NP-Z]{4}$/);
    const bare = recoveryCode.replaceAll('-', '');
    for (const typed of [bare, bare.toLowerCase(), ` ${recoveryCode.replaceAll('-', ' ')}\n`, recoveryCode.replaceAll('-', '–')]) {
      vault.lock();
      await vault.unlockWithCode(typed);
      expect(vault.state()).toBe('open');
    }
  });

  it('checks a passphrase while open, and takes one typed with composed or separate accents', async () => {
    const vault = vaultOn(database());
    await vault.create('caf\u00e9 cr\u00e8me');
    expect(await vault.checkPassphrase('cafe\u0301 cre\u0300me')).toBe(true);
    expect(await vault.checkPassphrase('cafe creme')).toBe(false);
    vault.lock();
    await refused(vault.checkPassphrase('caf\u00e9 cr\u00e8me'), 'locked');
    expect(vault.state()).toBe('locked');
  });

  it('does not accept a passphrase that someone wrapped another key with in the header', async () => {
    const { d, vault } = await made();
    const { d: theirs } = await made();
    // The same place and format, so it opens with their passphrase, but it is not this Vault's key.
    const forged = { ...headerOf(d), passphrase: headerOf(theirs).passphrase };
    d.db.prepare('UPDATE vault_header SET data = ?').run(JSON.stringify(forged));
    expect(await vault.checkPassphrase(PASS)).toBe(false);
    await refused(vault.replaceRecoveryCode(PASS), 'wrong_passphrase');
  });

  it('refuses a damaged header', async () => {
    const { d, vault } = await made();
    vault.lock();
    const header = headerOf(d);
    for (const data of ['{', JSON.stringify({ ...header, format: 2 }), JSON.stringify({ ...header, passphrase: { ...header.passphrase, cost: { N: 2 ** 30, r: 8, p: 1 } } })]) {
      d.db.prepare('UPDATE vault_header SET data = ?').run(data);
      await refused(vault.unlock(PASS), 'damaged');
    }
  });
});

describe('entries', () => {
  const kinds: VaultEntryInput[] = [
    token(),
    { kind: 'login', name: 'Staging login', note: 'Smoke tests', hosts: ['staging.example.com'], secret: { username: 'smoke', password: 'pw' } },
    { kind: 'ssh-key', name: 'Deploy key', hosts: ['github.com'], secret: { privateKey: 'private half', publicKey: 'ssh-ed25519 AAAA' } },
    { kind: 'file', name: 'Service account', commands: ['gcloud storage cp'], secret: { content: '{"a":1}\n' } },
  ];

  it.each(kinds)('adds and reads a $kind', async (input) => {
    const { vault } = await made();
    const added = vault.addEntry(input);
    expect(vault.readEntry(added.id)).toMatchObject({ note: '', hosts: [], commands: [], ...input });
    expect(vault.listEntries()).toEqual({ entries: [added], damaged: [] });
    expect(added).not.toHaveProperty('secret');
    expect(added.publicKey).toBe(input.kind === 'ssh-key' ? 'ssh-ed25519 AAAA' : undefined);
  });

  it('updates what is given, with a new nonce each time, and removes', async () => {
    const { d, vault } = await made();
    const { id } = vault.addEntry(token());
    const first = blobOf(d, id);
    vault.updateEntry(id, {});
    expect(blobOf(d, id).subarray(1, 13).equals(first.subarray(1, 13))).toBe(false);
    vault.updateEntry(id, { name: 'Stripe', hosts: [] });
    vault.updateEntry(id, { secret: { value: 'second' } });
    expect(vault.readEntry(id)).toMatchObject({ kind: 'token', name: 'Stripe', note: 'For the webhook tests', hosts: [], secret: { value: 'second' } });
    expect(errorOf(() => vault.updateEntry(id, { secret: { content: 'a file' } })).code).toBe('invalid');

    expect(vault.removeEntry(id)).toBe(true);
    expect(vault.removeEntry(id)).toBe(false);
    expect(errorOf(() => vault.readEntry(id)).code).toBe('not_found');
    expect(errorOf(() => vault.updateEntry(id, {})).code).toBe('not_found');
  });

  it('takes a file of 64 KB and not one byte more, and names only the field', async () => {
    const { vault } = await made();
    const file = (content: string): VaultEntryInput => ({ kind: 'file', name: 'Big', commands: ['x'], secret: { content } });
    const { id } = vault.addEntry(file('é'.repeat(VAULT_VALUE_MAX_BYTES / 2)));
    expect(vault.readEntry(id).secret).toEqual({ content: 'é'.repeat(VAULT_VALUE_MAX_BYTES / 2) });
    const e = errorOf(() => vault.addEntry(file(`${'é'.repeat(VAULT_VALUE_MAX_BYTES / 2)}x`)));
    expect(e.code).toBe('invalid');
    expect(e.message).toBe('The entry cannot be saved. Check: secret.content.');
  });

  it('fails every read and write while locked', async () => {
    const { vault } = await made();
    const { id } = vault.addEntry(token());
    vault.lock();
    for (const fn of [
      () => vault.listEntries(),
      () => vault.readEntry(id),
      () => vault.readEntry('no such id'),
      () => vault.addEntry(token()),
      () => vault.updateEntry(id, { name: 'x' }),
      () => vault.removeEntry(id),
    ]) {
      expect(errorOf(fn).code).toBe('locked');
    }
    await vault.unlock(PASS);
    expect(vault.listEntries().entries.map((e) => e.name)).toEqual(['Stripe test key']);
  });
});

describe('open requests', () => {
  const request = (id: string, at: number) => ({ id, at, agent: 'MARKED-agent', project: 'p1', entry: 'e1', name: 'MARKED name', use: { command: 'MARKED command' }, reason: 'MARKED reason' });

  it('are kept over a restart, encrypted, and can be removed while locked', async () => {
    const { d, vault } = await made();
    vault.addRequest(request('later', 2));
    vault.addRequest(request('first', 1));
    for (const r of d.db.prepare('SELECT data FROM vault_requests').all()) expect(Buffer.from((r as { data: Uint8Array }).data).includes('MARKED')).toBe(false);
    const again = vaultOn(d);
    expect(errorOf(() => again.listRequests()).code).toBe('locked');
    expect(errorOf(() => again.addRequest(request('x', 3))).code).toBe('locked');
    expect([again.removeRequest('first'), again.removeRequest('first')]).toEqual([true, false]);
    await again.unlock(PASS);
    expect(again.listRequests()).toEqual({ requests: [request('later', 2)], damaged: [] });
    d.db.prepare("UPDATE vault_requests SET data = x'01'").run();
    expect(again.listRequests()).toEqual({ requests: [], damaged: ['later'] });
  });
});

describe('grants', () => {
  const agent = { kind: 'agent', id: 'agt-1', name: 'MARKED agent', projectId: 'p1' } as const;
  const project = { kind: 'project', id: 'p1', name: 'MARKED project', unattended: true } as const;

  it('are kept over a restart, encrypted, until they are removed', async () => {
    const { d, vault } = await made();
    const { id: entry } = vault.addEntry(token());
    const [one, two] = [agent, project].map((holder) => vault.addGrant({ entry, holder }));
    const again = vaultOn(d);
    expect(errorOf(() => again.listGrants()).code).toBe('locked');
    await again.unlock(PASS);
    expect(again.listGrants()).toEqual({ grants: [one, two], damaged: [] });
    for (const r of d.db.prepare('SELECT data FROM vault_grants').all()) {
      for (const text of ['MARKED', 'agt-1', entry]) expect(Buffer.from(r.data as Uint8Array).includes(text)).toBe(false);
    }
    expect([again.removeGrant(one!.id), again.removeGrant(one!.id)]).toEqual([true, false]);
    expect(again.listGrants().grants).toEqual([two]);
  });

  it('go with their entry, and one that was changed or moved is only listed as damaged', async () => {
    const { d, vault } = await made();
    const [first, second] = [vault.addEntry(token()).id, vault.addEntry(token()).id];
    const [a, b] = [first, second].map((entry) => vault.addGrant({ entry, holder: agent }));
    vault.removeEntry(first);
    expect(vault.listGrants().grants).toEqual([b]);
    d.db.prepare('INSERT INTO vault_grants (id, data) SELECT ?, data FROM vault_grants').run(a!.id);
    expect(vault.listGrants()).toEqual({ grants: [b], damaged: [a!.id] });
  });
});

describe('what is on disk', () => {
  const MARK = { name: 'MARKNAMEq7', note: 'MARKNOTEq7', host: 'markhostq7.example', command: 'markcommandq7 run', value: 'MARKVALUEq7' };
  const marked = token({ name: MARK.name, note: MARK.note, hosts: [MARK.host], commands: [MARK.command], secret: { value: MARK.value } });

  it('holds no text of an entry, no passphrase, no code and no unwrapped key', async () => {
    const dir = tempDir();
    const file = join(dir, 'oide.db');
    const d = database(file);
    d.db.prepare("INSERT INTO ui_state (key, data, updated_at) VALUES ('control', 'READABLEq7', 0)").run();
    const vault = vaultOn(d);
    const { recoveryCode } = await vault.create(PASS);
    const { id } = vault.addEntry(marked);
    vault.updateEntry(id, { note: `${MARK.note} again` });
    vault.lock();
    await vault.unlockWithCode(recoveryCode);
    await vault.setPassphrase(NEXT);
    const second = await vault.replaceRecoveryCode(NEXT);
    const key = Buffer.from(vault['key']!);

    const wal = readFileSync(`${file}-wal`);
    const copy = join(dir, 'copy.db');
    d.db.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
    d.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const places = { wal, main: readFileSync(file), copy: readFileSync(copy) };

    const codes = [recoveryCode, second.recoveryCode].flatMap((c) => [c, c.replaceAll('-', '')]);
    const secrets = [...Object.values(MARK), PASS, NEXT, ...codes, key.toString('hex'), key.toString('base64')];
    for (const [place, bytes] of Object.entries(places)) {
      // The search does find what is stored readable, and the entry's row is there.
      expect(bytes.includes('READABLEq7'), place).toBe(true);
      expect(bytes.includes(id), place).toBe(true);
      expect(bytes.includes(key), `key in ${place}`).toBe(false);
      for (const s of secrets) {
        expect(bytes.includes(s), `${s} in ${place}`).toBe(false);
        expect(bytes.includes(Buffer.from(s, 'utf16le')), `${s} (UTF-16) in ${place}`).toBe(false);
      }
    }
  });

  it.each([['small', 'x'], ['64 KB', 'x'.repeat(VAULT_VALUE_MAX_BYTES)]])('overwrites a %s entry that is removed, and what an edit replaces', async (_size, value) => {
    const file = join(tempDir(), 'oide.db');
    const d = database(file);
    const vault = vaultOn(d);
    await vault.create(PASS);
    const keep = vault.addEntry(token());
    const { id } = vault.addEntry(token({ secret: { value } }));
    // Not the whole blob: a long one is split over pages. Its first and last bytes are enough to find it.
    const pieces = () => [blobOf(d, id).subarray(1, 60), blobOf(d, id).subarray(-60)];
    const onDisk = (piece: Buffer) => readFileSync(file).includes(piece) || readFileSync(`${file}-wal`).includes(piece);
    const first = pieces();
    expect(first.map(onDisk)).toEqual([true, true]);

    vault.change(() => vault.updateEntry(id, { secret: { value: 'short' } }));
    expect(first.map(onDisk)).toEqual([false, false]);
    const second = pieces();
    expect(second.map(onDisk)).toEqual([true, true]);
    vault.change(() => vault.removeEntry(id));
    expect(second.map(onDisk)).toEqual([false, false]);
    expect(readFileSync(file).includes(id)).toBe(false);

    expect(vault.listEntries().entries.map((e) => e.id)).toEqual([keep.id]);
    // As before for everything else in the database.
    expect(Object.values(d.db.prepare('PRAGMA secure_delete').get()!)).toEqual([0]);
    expect(Object.values(d.db.prepare('PRAGMA busy_timeout').get()!)).toEqual([5000]);
  });

  it('a change that fails leaves the entry and the log as they were', async () => {
    const { vault } = await made();
    const { id } = vault.addEntry(token());
    expect(() =>
      vault.change(() => {
        vault.removeEntry(id);
        vault.log.append({ kind: 'person', action: 'remove', entry: { id, name: 'x' } });
        throw new Error('no');
      }),
    ).toThrow('no');
    expect(vault.readEntry(id).name).toBe('Stripe test key');
    expect(vault.log.list().rows).toEqual([]);
  });

  it('an entry or access that another program put back after it was changed or removed is damaged', async () => {
    const { d, vault } = await made();
    const { id } = vault.addEntry(token());
    const old = blobOf(d, id);
    vault.change(() => vault.updateEntry(id, { hosts: ['b.example'] }));
    const now = blobOf(d, id);
    putBlob(d, id, old);
    expect(errorOf(() => vault.readEntry(id)).code).toBe('damaged');
    expect(vault.listEntries()).toEqual({ entries: [], damaged: [id] });
    putBlob(d, id, now);
    expect(vault.readEntry(id).hosts).toEqual(['b.example']);

    const { id: grant } = vault.addGrant({ entry: id, holder: { kind: 'agent', id: 'a', name: 'A', projectId: 'p' } });
    const { data } = d.db.prepare('SELECT data FROM vault_grants').get() as { data: Uint8Array };
    vault.change(() => vault.removeGrant(grant));
    d.db.prepare('INSERT INTO vault_grants (id, data) VALUES (?, ?)').run(grant, data);
    expect(vault.listGrants()).toEqual({ grants: [], damaged: [grant] });
  });

  it('an entry put back after its removal is damaged after a restart too, and can be removed again; one whose removal failed is not', async () => {
    const { d, vault } = await made();
    const { id } = vault.addEntry(token());
    const old = blobOf(d, id);
    const remove = (v: VaultStore, then = () => {}) =>
      v.change(() => {
        v.removeEntry(id);
        v.log.append({ kind: 'person', action: 'remove', entry: { id, name: 'x' } });
        then();
      });
    expect(() =>
      remove(vault, () => {
        vault.listEntries();
        throw new Error('no');
      }),
    ).toThrow('no');
    expect(vault.readEntry(id).name).toBe('Stripe test key');
    remove(vault);
    d.db.prepare('INSERT INTO vault_entries (id, data) VALUES (?, ?)').run(id, old);

    const again = vaultOn(d);
    await again.unlock(PASS);
    expect(again.listEntries()).toEqual({ entries: [], damaged: [id] });
    expect(errorOf(() => again.readEntry(id)).code).toBe('damaged');
    remove(again);
    expect(again.listEntries()).toEqual({ entries: [], damaged: [] });
  });

  it('keeps only an id or a number and a blob in each row besides the header', () => {
    const d = database();
    const columns = (t: string) => (d.db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string; type: string }>).map((c) => `${c.name} ${c.type}`);
    expect(columns('vault_entries')).toEqual(['id TEXT', 'data BLOB']);
    expect(columns('vault_grants')).toEqual(['id TEXT', 'data BLOB']);
    expect(columns('vault_requests')).toEqual(['id TEXT', 'data BLOB']);
    expect(columns('vault_system')).toEqual(['id TEXT', 'data BLOB']);
    expect(columns('vault_log')).toEqual(['seq INTEGER', 'data BLOB']);
  });

  it('refuses a changed blob and one moved to another row, without naming any content', async () => {
    const { d, vault } = await made();
    const { id: a } = vault.addEntry(marked);
    const { id: b } = vault.addEntry(token());
    const good = blobOf(d, a);

    const refusedBlob = () => {
      const e = errorOf(() => vault.readEntry(a));
      expect(e.code).toBe('damaged');
      expect(e.cause).toBeUndefined();
      for (const text of [...Object.values(MARK), 'Stripe', a, b]) expect(`${e.message} ${e.stack}`).not.toContain(text);
      expect(vault.listEntries()).toMatchObject({ entries: [{ id: b }], damaged: [a] });
      expect(errorOf(() => vault.updateEntry(a, { name: 'x' })).code).toBe('damaged');
    };

    // One bit in the format byte, the nonce, the tag, the first and the last byte of the text.
    for (const at of [0, 1, 13, 29, good.length - 1]) {
      const bad = Buffer.from(good);
      bad[at]! ^= 1;
      putBlob(d, a, bad);
      refusedBlob();
    }
    for (const cut of [good.subarray(0, good.length - 1), good.subarray(0, 20), Buffer.alloc(0)]) {
      putBlob(d, a, cut);
      refusedBlob();
    }
    putBlob(d, a, blobOf(d, b));
    refusedBlob();

    putBlob(d, a, good);
    expect(vault.readEntry(a).name).toBe(MARK.name);
    putBlob(d, a, blobOf(d, b));
    expect(vault.removeEntry(a)).toBe(true);
  });
});

describe('migration 20', () => {
  it('adds the empty tables to a database at version 19 and keeps its data', async () => {
    const file = join(tempDir(), 'oide.db');
    const old = openStore(file, { migrations: MIGRATIONS.filter((m) => m.version <= 19) });
    expect(old.database.version).toBe(19);
    const project = old.projects.open('/code/oide', { name: 'oide' });
    old.settings.update({ agents: { maxRunning: 7 } });
    old.close();

    const s = openStore(file);
    open.push(s.database);
    expect(s.database.version).toBeGreaterThanOrEqual(20);
    expect(s.projects.get(project.id)).toEqual(project);
    expect(s.settings.get().agents.maxRunning).toBe(7);
    expect(s.vault.state()).toBe('none');
    await s.vault.create(PASS);
    expect(s.vault.listEntries()).toEqual({ entries: [], damaged: [] });
  });
});
