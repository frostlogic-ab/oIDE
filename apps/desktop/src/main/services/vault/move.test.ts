import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { authorize, oauthKeys, resolveAgentMcpConfig, saveHeaderToken, secretEnvName, SecretsLockedError, TokenSource } from '@oide/extension-host';
import { CustomServer, type CustomModel } from '@oide/protocol';
import { openDatabase, SqliteSecretStore, VaultStore, type Database, type SecretStore } from '@oide/store';
import { McpTokens } from '../../security/mcp-tokens.js';
import { ModelKeys } from '../../security/model-keys.js';
import { hostSecretAdapter } from '../extensions.js';
import { moveIntoVault, VaultSystem } from './move.js';

const PASS = 'correct horse battery staple';
const cipher = { encrypt: (s: string) => Buffer.from(s, 'utf8').reverse(), decrypt: (b: Uint8Array) => Buffer.from(b).reverse().toString('utf8') };
const model = (id: string): CustomModel => ({ id, name: `Model ${id}`, provider: 'compatible-api', baseUrl: `https://${id}.example.invalid/v1`, model: id, hasKey: true, extraEnv: {} });
const MODELS = ['a', 'b', 'c'].map(model);
const KEYS = { a: 'key-of-model-a', b: 'key-of-model-b', c: 'key-of-model-c' };

const open = new Set<Database>();
const dirs: string[] = [];
afterEach(() => {
  for (const d of open) d.close();
  open.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-move-'));
  dirs.push(dir);
  return dir;
};

function on(file: string) {
  const d = openDatabase(file);
  open.add(d);
  const secrets = new SqliteSecretStore(d, cipher);
  const vault = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const keys = new ModelKeys({ secrets, vault, models: () => MODELS });
  return { file, d, secrets, vault, keys, close: () => (open.delete(d), d.close()) };
}
type On = ReturnType<typeof on>;

async function withKeys(file = join(tempDir(), 'oide.db')) {
  const t = on(file);
  await t.vault.create(PASS);
  for (const m of MODELS) t.keys.save(m, KEYS[m.id as 'a']);
  return t;
}

const inSecrets = (t: On) => (t.d.db.prepare('SELECT key FROM secrets ORDER BY key').all() as Array<{ key: string }>).map((r) => r.key).filter((k) => k.startsWith('model:') && !k.endsWith(':binding'));
const inVault = (t: On) => t.vault.listSystem().entries.map((e) => e.id);

/** Every key is read where oIDE reads it, and is in that one place only. */
function expectOnePlace(t: On): 'secrets' | 'vault' {
  for (const m of MODELS) expect(t.keys.use(m)).toBe(KEYS[m.id as 'a']);
  const ids = MODELS.map((m) => `model:${m.id}`);
  const place = t.keys.savesTo();
  expect([inSecrets(t), inVault(t)]).toEqual(place === 'vault' ? [[], ids] : [ids, []]);
  return place;
}

/** Calls `at` before and after each step of a move: every write, read and delete in both stores. */
function stepped(t: On, at: (step: string) => void): { store: VaultStore; secrets: SecretStore } {
  const wrap = <T extends object>(o: T, names: string[]): T =>
    new Proxy(o, {
      get(target, name) {
        const value = Reflect.get(target, name, target) as unknown;
        if (typeof value !== 'function') return value;
        if (!names.includes(String(name))) return value.bind(target) as unknown;
        return (...args: unknown[]) => {
          at(`before ${String(name)}`);
          const result = (value as (...a: unknown[]) => unknown).apply(target, args);
          at(`after ${String(name)}`);
          return result;
        };
      },
    });
  return { store: wrap(t.vault, ['putSystem', 'readSystem', 'setMoved']), secrets: wrap(t.secrets, ['get', 'delete', 'keys']) };
}
const sourceOn = (secrets: SecretStore, vault: VaultStore) => new ModelKeys({ secrets, vault, models: () => MODELS });

describe('the move of the model keys', () => {
  it('leaves none in the secrets store, and nothing of them in the file', async () => {
    const t = await withKeys();
    t.secrets.set('model:gone', 'key-of-a-deleted-model');
    t.secrets.set('model:old:origin', 'https://old.example.invalid');
    t.secrets.set('mcp:tracker:token', 'stays');
    expect(moveIntoVault(t.vault, t.secrets, t.keys)).toBe(4);
    expect(t.d.db.prepare('SELECT key FROM secrets').all()).toEqual([{ key: 'mcp:tracker:token' }]);
    for (const m of MODELS) expect(t.keys.use(m)).toBe(KEYS[m.id as 'a']);
    t.close();
    const bytes = readFileSync(t.file);
    for (const key of [...Object.values(KEYS), 'key-of-a-deleted-model']) for (const text of [Buffer.from(key), cipher.encrypt(key)]) expect(bytes.includes(text)).toBe(false);
  });

  it('is in the log, without a key', async () => {
    const t = await withKeys();
    moveIntoVault(t.vault, t.secrets, t.keys);
    const events = t.vault.log.list().rows.map((r) => r.event).reverse();
    expect(events).toEqual([
      ...MODELS.map((m) => ({ kind: 'system', action: 'added', entry: { id: `model:${m.id}`, name: m.name }, rev: expect.any(String) })),
      { kind: 'system', action: 'moved', what: 'model-keys' },
    ]);
    expect(t.vault.log.check()).toEqual([]);
  });

  it('oIDE stops at any step: every key can still be read, from one place', async () => {
    const t = await withKeys();
    const copies: Array<{ step: string; file: string }> = [];
    const copy = (step: string) => {
      const file = join(tempDir(), 'oide.db');
      // What a process that is killed leaves: the file and its write-ahead log.
      for (const end of ['', '-wal']) if (existsSync(t.file + end)) copyFileSync(t.file + end, file + end);
      copies.push({ step, file });
    };
    const s = stepped(t, copy);
    copy('before the move');
    moveIntoVault(s.store, s.secrets, sourceOn(s.secrets, s.store));
    copy('after the move');
    expect(expectOnePlace(t)).toBe('vault');

    const steps = new Set(copies.map((c) => c.step));
    for (const name of ['putSystem', 'readSystem', 'delete', 'setMoved']) expect([...steps]).toEqual(expect.arrayContaining([`before ${name}`, `after ${name}`]));
    const places: string[] = [];
    for (const { file } of copies) {
      const again = on(file);
      await again.vault.unlock(PASS);
      places.push(expectOnePlace(again));
      again.close();
    }
    // Nothing in between: it is all in the old place until the end, and then all in the new one.
    expect(places).toEqual([...Array.from({ length: copies.length - 1 }, () => 'secrets'), 'vault']);
  });

  it('any step fails: nothing was moved, and the next try works', async () => {
    const t = await withKeys();
    let steps = 0;
    const counted = stepped(await withKeys(), () => void steps++);
    moveIntoVault(counted.store, counted.secrets, sourceOn(counted.secrets, counted.store));
    expect(steps).toBeGreaterThan(20);
    for (let failAt = 1; failAt <= steps; failAt++) {
      let n = 0;
      const s = stepped(t, () => {
        if (++n === failAt) throw new Error('disk full');
      });
      expect(() => moveIntoVault(s.store, s.secrets, sourceOn(s.secrets, s.store))).toThrow();
      expect(expectOnePlace(t)).toBe('secrets');
      expect(t.vault.log.check()).toEqual([]);
    }
    moveIntoVault(t.vault, t.secrets, t.keys);
    expect(expectOnePlace(t)).toBe('vault');
  });

  it('a key that reads back differently is not deleted', async () => {
    const t = await withKeys();
    const store = new Proxy(t.vault, {
      get: (target, name) => {
        const value = Reflect.get(target, name, target) as unknown;
        if (name === 'readSystem') return (id: string) => ({ ...target.readSystem(id), values: { key: 'something else' } });
        return typeof value === 'function' ? (value.bind(target) as unknown) : value;
      },
    });
    expect(() => moveIntoVault(store, t.secrets, t.keys)).toThrow('Nothing was moved');
    expect(expectOnePlace(t)).toBe('secrets');
  });

  it('a key that cannot be read stops the move and names its model', async () => {
    const t = await withKeys();
    const secrets = new SqliteSecretStore(t.d, { ...cipher, decrypt: (b) => (cipher.decrypt(b) === KEYS.b ? expect.fail('broken') : cipher.decrypt(b)) });
    expect(() => moveIntoVault(t.vault, secrets, sourceOn(secrets, t.vault))).toThrow('The key of Model b cannot be read.');
    expect(expectOnePlace(t)).toBe('secrets');
  });

  it('a copy left outside does not replace the key in the vault, and goes with the next move', async () => {
    const t = await withKeys();
    moveIntoVault(t.vault, t.secrets, t.keys);
    t.secrets.set('model:a', 'planted');
    moveIntoVault(t.vault, t.secrets, t.keys);
    expect(expectOnePlace(t)).toBe('vault');
  });

  it('does nothing while the vault is locked or missing', async () => {
    const t = await withKeys();
    t.vault.lock();
    expect(() => moveIntoVault(t.vault, t.secrets, t.keys)).toThrow('The Vault is locked.');
    await t.vault.unlock(PASS);
    expect(expectOnePlace(t)).toBe('secrets');
  });
});

describe('the list for the person', () => {
  it('has names and times, what can be moved, and rows that cannot be read, but no value', async () => {
    const t = await withKeys();
    const system = new VaultSystem({ store: t.vault, secrets: t.secrets, sources: [t.keys], changed: () => {} });
    expect(system.list()).toEqual({ entries: [], damaged: [], movable: [{ kind: 'model-keys', names: ['Model a', 'Model b', 'Model c'] }] });
    expect(system.moveIn('model-keys')).toEqual({ moved: 3 });
    t.keys.use(MODELS[0]!, { id: 'agt-1', name: 'Fix the login' });
    t.d.db.prepare("UPDATE vault_system SET data = x'00' WHERE id = 'model:b'").run();
    t.d.db.prepare("DELETE FROM vault_system WHERE id = 'model:c'").run();
    const list = system.list();
    expect(list).toEqual({ entries: [{ id: 'model:a', kind: 'model-keys', name: 'Model a', at: expect.any(Number), lastUse: expect.any(Number) }], damaged: [{ id: 'model:c', name: 'Model c' }, { id: 'model:b', name: 'Model b' }], movable: [] });
    expect(JSON.stringify(list)).not.toContain(KEYS.a);
    for (const { id } of list.damaged) system.remove(id);
    expect(system.list().damaged).toEqual([]);
    expect(() => system.remove('model:b')).toThrow('no such entry');
    expect(() => system.remove('moved:model-keys')).toThrow('no such entry');
  });
});

describe('the move of the MCP tokens', () => {
  const ORIGIN = 'https://mcp.example.invalid';
  const http = (id: string, auth: 'oauth' | 'header') => CustomServer.parse({ id, name: `server-${id}`, route: 'url', transport: { kind: 'http', url: `${ORIGIN}/${id}`, auth }, allProjects: true, savedTo: 'my-settings' });
  const local = CustomServer.parse({ id: 'local', name: 'local', route: 'command', transport: { kind: 'stdio', command: 'node', args: [], envKeys: ['API_KEY', 'OTHER'] }, allProjects: true, savedTo: 'my-settings' });
  const SERVERS = [http('oauth', 'oauth'), http('header', 'header'), local];
  const SECRETS = ['made-up-access', 'made-up-refresh', 'made-up-header', 'made-up-variable', 'made-up-other'];

  /** A sign-in service: each refresh gives a new token and a new refresh token, and takes the old one once. */
  function service() {
    let n = 0;
    const at = { token: () => {}, refreshes: 0, used: [] as string[] };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.includes('oauth-protected-resource')) return json({ resource: `${ORIGIN}/oauth`, authorization_servers: [ORIGIN] });
      if (url.pathname.includes('.well-known'))
        return json({ issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/authorize`, token_endpoint: `${ORIGIN}/token`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
      const form = new URLSearchParams(String(init?.body));
      if (form.get('grant_type') === 'refresh_token') {
        at.refreshes++;
        at.used.push(form.get('refresh_token')!);
        if (form.get('refresh_token') !== (n ? `made-up-refresh-${n}` : 'made-up-refresh')) return json({ error: 'invalid_grant' }, 400);
        n++;
      }
      at.token();
      return json({ access_token: n ? `made-up-access-${n}` : 'made-up-access', token_type: 'Bearer', expires_in: 3600, refresh_token: n ? `made-up-refresh-${n}` : 'made-up-refresh' });
    };
    return { at, fetchFn };
  }

  const mcpOn = (t: On) => {
    const tokens = new McpTokens({ secrets: t.secrets, vault: t.vault, servers: () => SERVERS });
    return { tokens, host: hostSecretAdapter(t.secrets, tokens) };
  };
  const rows = (t: On) => (t.d.db.prepare("SELECT key FROM secrets WHERE key LIKE 'mcp%' ORDER BY key").all() as Array<{ key: string }>).map((r) => r.key);

  async function withTokens() {
    const t = on(join(tempDir(), 'oide.db'));
    await t.vault.create(PASS);
    const { fetchFn, at } = service();
    const mcp = mcpOn(t);
    const comeBack = (url: string) => {
      const u = new URL(url);
      void fetch(`${u.searchParams.get('redirect_uri')}?code=c&state=${u.searchParams.get('state')}`);
    };
    expect(await authorize({ serverId: 'oauth', url: `${ORIGIN}/oauth`, secrets: mcp.host, clientId: 'cid', openExternal: comeBack, fetch: fetchFn })).toEqual({ ok: true });
    // A registered client, as a server without a pasted id has.
    await mcp.host.set(oauthKeys.client('oauth'), JSON.stringify({ client_id: 'cid' }));
    await saveHeaderToken(mcp.host, 'header', 'X-Key', 'made-up-header', `${ORIGIN}/header`);
    await mcp.host.set('custom/local/env/API_KEY', 'made-up-variable');
    await mcp.host.set('custom/local/env/OTHER', 'made-up-other');
    return { t, at, fetchFn, ...mcp };
  }
  type With = Awaited<ReturnType<typeof withTokens>>;
  const source = (w: Pick<With, 'host' | 'fetchFn'>, id: string, now?: () => number) => new TokenSource({ serverId: id, url: `${ORIGIN}/${id}`, secrets: w.host, fetch: w.fetchFn, ...(now ? { now } : {}) });
  const later = () => Date.now() + 2 * 3600000;
  const evenLater = () => later() + 2 * 3600000;

  async function expectEachWorks(w: Pick<With, 'host' | 'fetchFn'>) {
    expect(await source(w, 'oauth').headers()).toEqual({ authorization: 'Bearer made-up-access' });
    expect(await source(w, 'header').headers()).toEqual({ 'X-Key': 'made-up-header' });
    const { env } = await resolveAgentMcpConfig({ projectId: 'p1', extensions: [], customServers: [local], secretStore: w.host });
    expect(env).toEqual({ [secretEnvName('local', 'API_KEY')]: 'made-up-variable', [secretEnvName('local', 'OTHER')]: 'made-up-other' });
  }

  it('leaves no mcp secret in the secrets store or the file, and each server still works, also after a restart', async () => {
    const w = await withTokens();
    const { t, tokens } = w;
    t.secrets.set('ext:@acme/tool:token', 'stays');
    t.secrets.set('voice:openai', 'stays');
    await expectEachWorks(w);
    expect(rows(t)).toHaveLength(8);
    expect(tokens.toMove().map((m) => m.name).sort()).toEqual(['local', 'server-header', 'server-oauth']);

    expect(moveIntoVault(t.vault, t.secrets, tokens)).toBe(3);
    expect(rows(t)).toEqual([]);
    expect((t.d.db.prepare('SELECT key FROM secrets ORDER BY key').all() as unknown[]).length).toBe(2);
    await expectEachWorks(w);
    expect(await source(w, 'oauth', later).headers()).toEqual({ authorization: 'Bearer made-up-access-1' });
    expect(rows(t)).toEqual([]);

    t.close();
    const bytes = readFileSync(t.file);
    for (const secret of SECRETS) for (const text of [Buffer.from(secret), cipher.encrypt(secret)]) expect(bytes.includes(text)).toBe(false);

    const again = on(t.file);
    const after = { ...mcpOn(again), fetchFn: w.fetchFn };
    for (const id of ['oauth', 'header']) await expect(source(after, id).headers()).rejects.toThrow(/kept in oIDE's Vault, which is locked/);
    await expect(resolveAgentMcpConfig({ projectId: 'p1', extensions: [], customServers: [local], secretStore: after.host })).rejects.toThrow(SecretsLockedError);
    await again.vault.unlock(PASS);
    expect(await source(after, 'oauth').headers()).toEqual({ authorization: 'Bearer made-up-access-1' });
    expect(await source(after, 'header').headers()).toEqual({ 'X-Key': 'made-up-header' });
  });

  it('locked during a token refresh: the next request after the unlock uses the new token', async () => {
    const w = await withTokens();
    const { t, tokens, at } = w;
    moveIntoVault(t.vault, t.secrets, tokens);
    at.token = () => t.vault.lock();
    await expect(source(w, 'oauth', later).headers()).rejects.toThrow('The person has to unlock the Vault in oIDE first.');
    expect([at.refreshes, t.vault.state(), rows(t)]).toEqual([1, 'locked', []]);
    at.token = () => {};

    await t.vault.unlock(PASS);
    tokens.vaultChanged();
    expect(await source(w, 'oauth').headers()).toEqual({ authorization: 'Bearer made-up-access-1' });
    // It was written, not only kept, and the new refresh token with it: the old one works only once.
    expect(await source({ ...mcpOn(t), fetchFn: w.fetchFn }, 'oauth', evenLater).headers()).toEqual({ authorization: 'Bearer made-up-access-2' });
    expect(at.used).toEqual(['made-up-refresh', 'made-up-refresh-1']);
    expect(rows(t)).toEqual([]);
  });

  it('oIDE stops before that unlock: the new token is gone, and the old one is what the vault has', async () => {
    const w = await withTokens();
    moveIntoVault(w.t.vault, w.t.secrets, w.tokens);
    w.at.token = () => w.t.vault.lock();
    await expect(source(w, 'oauth', later).headers()).rejects.toThrow(SecretsLockedError);
    w.at.token = () => {};
    w.t.close();
    const again = on(w.t.file);
    await again.vault.unlock(PASS);
    const after = { ...mcpOn(again), fetchFn: w.fetchFn };
    expect(await source(after, 'oauth').headers()).toEqual({ authorization: 'Bearer made-up-access' });
    // This service takes a refresh token once, so the person signs in again.
    expect(await source(after, 'oauth', later).refresh()).toBe(false);
  });

  it('any step fails: nothing was moved, and each server still works', async () => {
    const w = await withTokens();
    const { t } = w;
    const mcp = (store: VaultStore, secrets: SecretStore) => new McpTokens({ secrets, vault: store, servers: () => SERVERS });
    const before = rows(t);
    for (let failAt = 1; ; failAt++) {
      let n = 0;
      const s = stepped(t, () => {
        if (++n === failAt) throw new Error('disk full');
      });
      let failed = false;
      try {
        moveIntoVault(s.store, s.secrets, mcp(s.store, s.secrets));
      } catch {
        failed = true;
      }
      if (!failed) {
        expect(failAt).toBeGreaterThan(20);
        break;
      }
      expect([rows(t), inVault(t), t.vault.hasMoved('mcp-tokens')]).toEqual([before, [], false]);
    }
    expect(rows(t)).toEqual([]);
    await expectEachWorks(w);
  });

  it('is offered and moved apart from the model keys', async () => {
    const w = await withTokens();
    const { t } = w;
    for (const m of MODELS) t.keys.save(m, KEYS[m.id as 'a']);
    const system = new VaultSystem({ store: t.vault, secrets: t.secrets, sources: [t.keys, w.tokens], changed: () => {} });
    expect(system.list().movable.map((m) => [m.kind, m.names.length])).toEqual([['model-keys', 3], ['mcp-tokens', 3]]);
    expect(system.moveIn('mcp-tokens')).toEqual({ moved: 3 });
    expect(expectOnePlaceOfModels(t)).toBe('secrets');
    expect(system.list()).toMatchObject({ movable: [{ kind: 'model-keys' }], damaged: [] });
    expect(system.list().entries.every((e) => e.kind === 'mcp-tokens')).toBe(true);
    for (const secret of SECRETS) expect(JSON.stringify(system.list())).not.toContain(secret);

    // Signed out of on the Vault screen: agents go without, and nothing is left.
    system.remove('mcp:oauth');
    expect(await source(w, 'oauth').headers()).toEqual({});
    expect(await source(w, 'header').headers()).toEqual({ 'X-Key': 'made-up-header' });
  });
  const expectOnePlaceOfModels = (t: On) => t.keys.savesTo();
});
