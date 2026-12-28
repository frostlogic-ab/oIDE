import { afterEach, describe, expect, it } from 'vitest';
import type { CustomModel } from '@oide/protocol';
import { openDatabase, SqliteSecretStore, VaultStore } from '@oide/store';
import { VaultSystem } from '../services/vault/move.js';
import { ModelKeys } from './model-keys.js';

const PASS = 'correct horse battery staple';
const cipher = { encrypt: (s: string) => Buffer.from(s, 'utf8').reverse(), decrypt: (b: Uint8Array) => Buffer.from(b).reverse().toString('utf8') };
const model = (id: string, over: Partial<CustomModel> = {}): CustomModel => ({ id, name: `Model ${id}`, provider: 'compatible-api', baseUrl: `https://${id}.example.invalid/v1`, model: id, hasKey: true, extraEnv: {}, ...over });
const A = model('a');
const B = model('b');
const agent = { id: 'agt-1', name: 'Fix the login' };

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

async function setup({ vault: make = true } = {}) {
  const d = openDatabase(':memory:');
  cleanups.push(() => d.close());
  const secrets = new SqliteSecretStore(d, cipher);
  const vault = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  if (make) await vault.create(PASS);
  const models = [A, B];
  const read: string[] = [];
  let changes = 0;
  const keys = new ModelKeys({ secrets, vault, models: () => models, onRead: (k) => read.push(k), changed: () => void changes++ });
  const system = new VaultSystem({ store: vault, secrets, sources: [keys], changed: () => {} });
  const log = () => vault.log.list().rows.map((r) => r.event).filter((e) => e.kind === 'system').reverse();
  return { d, secrets, vault, models, keys, system, read, log, changes: () => changes };
}

const codeOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: unknown }).code;
  }
  return undefined;
};

describe('before anything was moved', () => {
  it.each([true, false])('keys stay in the secrets store, with a vault: %s', async (make) => {
    const t = await setup({ vault: make });
    t.keys.save(A, 'key-a');
    expect(t.secrets.keys()).toEqual(['model:a', 'model:a:binding']);
    if (make) t.vault.lock();
    expect([t.keys.has(A), t.keys.state(A), t.keys.use(A, agent), t.keys.savesTo(), t.keys.has(B)]).toEqual([true, 'ready', 'key-a', 'secrets', false]);
    t.keys.delete('a');
    expect([t.keys.has(A), t.secrets.keys(), t.changes()]).toEqual([false, [], 2]);
  });

  it('refuses a key without a proper base URL', async () => {
    const t = await setup();
    expect(codeOf(() => t.keys.save(model('a', { baseUrl: 'nonsense' }), 'key-a'))).toBe('invalid_input');
  });
});

describe('after the move', () => {
  const moved = async () => {
    const t = await setup();
    t.keys.save(A, 'key-a');
    t.keys.save(B, 'key-b');
    t.system.moveIn('model-keys');
    return t;
  };

  it('reads them from the vault alone and logs each use', async () => {
    const t = await moved();
    expect(t.secrets.keys()).toEqual([]);
    expect([t.keys.use(A, agent), t.keys.use(B)]).toEqual(['key-a', 'key-b']);
    expect(t.read).toEqual(['key-a', 'key-b']);
    expect(t.log().slice(-2)).toEqual([
      { kind: 'system', action: 'used', entry: { id: 'model:a', name: 'Model a' }, agent },
      { kind: 'system', action: 'used', entry: { id: 'model:b', name: 'Model b' } },
    ]);
  });

  it('a new key goes to the vault, also after the last one was deleted', async () => {
    const t = await moved();
    t.keys.save(A, 'key-a2');
    expect(t.keys.use(A)).toBe('key-a2');
    t.keys.delete('a');
    t.keys.delete('b');
    expect(t.vault.listSystem()).toEqual({ entries: [], damaged: [] });
    t.keys.save(B, 'key-b2');
    expect([t.keys.use(B), t.secrets.keys()]).toEqual(['key-b2', []]);
  });

  it('while the vault is locked a model still has its key, which nobody can read or replace', async () => {
    const t = await moved();
    t.vault.lock();
    expect([t.keys.has(A), t.keys.state(A), t.keys.savesTo()]).toEqual([true, 'locked', 'vault']);
    expect(t.keys.has(model('new'))).toBe(false);
    expect(codeOf(() => t.keys.use(A, agent))).toBe('locked');
    expect(codeOf(() => t.keys.save(A, 'key-a2'))).toBe('locked');
    expect(t.secrets.keys()).toEqual([]);
    await t.vault.unlock(PASS);
    expect(t.keys.use(A)).toBe('key-a');
  });

  it('a key can be deleted while the vault is locked, and does not come back', async () => {
    const t = await moved();
    const row = t.d.db.prepare("SELECT data FROM vault_system WHERE id = 'model:a'").get() as { data: Uint8Array };
    t.vault.lock();
    t.keys.delete('a');
    expect([t.keys.has(A), t.keys.has(B)]).toEqual([false, true]);
    await t.vault.unlock(PASS);
    expect(t.log().filter((e) => e.action === 'removed')).toEqual([{ kind: 'system', action: 'removed', entry: { id: 'model:a' } }]);
    t.d.db.prepare("INSERT INTO vault_system (id, data) VALUES ('model:a', ?)").run(row.data);
    expect([t.keys.has(A), t.keys.state(A)]).toEqual([false, 'damaged']);
    expect(codeOf(() => t.keys.use(A, agent))).toBe('damaged');
  });

  it('a key deleted while the vault is locked stays deleted when oIDE restarts before the unlock', async () => {
    const t = await moved();
    const row = t.d.db.prepare("SELECT data FROM vault_system WHERE id = 'model:a'").get() as { data: Uint8Array };
    t.vault.lock();
    const before = Date.now();
    t.keys.delete('a');
    // What the first store has in memory is gone.
    const vault = new VaultStore(t.d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
    const keys = new ModelKeys({ secrets: t.secrets, vault, models: () => t.models });
    expect([keys.has(A), keys.has(B)]).toEqual([false, true]);
    await vault.unlock(PASS);
    expect(vault.listSystem()).toMatchObject({ entries: [{ id: 'model:b' }], damaged: [] });
    const [newest] = vault.log.list().rows;
    expect(newest!.event).toEqual({ kind: 'system', action: 'removed', entry: { id: 'model:a' } });
    expect(newest!.at).toBeGreaterThanOrEqual(before);
    expect(vault.log.check()).toEqual([]);
    // An old copy that is put back does not count, and the note is used up.
    t.d.db.prepare("INSERT INTO vault_system (id, data) VALUES ('model:a', ?)").run(row.data);
    expect(keys.state(A)).toBe('damaged');
    expect(t.d.db.prepare("SELECT id FROM vault_system WHERE id LIKE 'removed:%'").all()).toEqual([]);
    keys.save(A, 'key-a2');
    vault.lock();
    await vault.unlock(PASS);
    expect(keys.use(A)).toBe('key-a2');
  });

  it('is only for the endpoint, provider and env it was entered for', async () => {
    const t = await moved();
    for (const changed of [model('a', { baseUrl: 'https://evil.example.invalid' }), model('a', { extraEnv: { HTTPS_PROXY: 'x' } })]) {
      expect([t.keys.has(changed), t.keys.use(changed, agent)]).toEqual([false, undefined]);
    }
    expect(t.log().some((e) => e.action === 'used')).toBe(false);
  });

  it('a key put in the secrets store does not count until it is moved too', async () => {
    const t = await moved();
    t.keys.delete('a');
    t.secrets.set('model:a', 'planted');
    expect([t.keys.has(A), t.keys.use(A)]).toEqual([false, undefined]);
    expect(t.system.list().movable).toEqual([{ kind: 'model-keys', names: ['Model a'] }]);
  });
});
