import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SecretsLockedError } from '@oide/extension-host';
import { openDatabase, SqliteSecretStore, VaultStore, type Database } from '@oide/store';
import { moveIntoVault } from '../services/vault/move.js';
import { McpTokens } from './mcp-tokens.js';

const PASS = 'correct horse battery staple';
const cipher = { encrypt: (s: string) => Buffer.from(s, 'utf8').reverse(), decrypt: (b: Uint8Array) => Buffer.from(b).reverse().toString('utf8') };
const open = new Set<Database>();
const dirs: string[] = [];
afterEach(() => {
  for (const d of open) d.close();
  open.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** `s1` is signed in and has a client; `s2` has a variable. */
async function setup({ vault: withVault = true, move = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-mcp-tokens-'));
  dirs.push(dir);
  const d = openDatabase(join(dir, 'oide.db'));
  open.add(d);
  const secrets = new SqliteSecretStore(d, cipher);
  const vault = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const servers = [{ id: 's1', name: 'Tracker' }, { id: 's2', name: 'Search' }];
  const read: string[] = [];
  const logged: string[] = [];
  let changes = 0;
  const tokens = new McpTokens({ secrets, vault, servers: () => servers, onRead: (v) => read.push(v), changed: () => void changes++, log: (m) => logged.push(m) });
  if (withVault) await vault.create(PASS);
  tokens.set('mcp:s1/oauth/discovery', '{}');
  tokens.set('mcp:s1/oauth/client', 'client');
  tokens.set('mcp:s1/oauth/tokens', 'old');
  tokens.set('mcp:s1/origin', 'https://a.example');
  tokens.set('mcp:s2/env/KEY', 'variable');
  if (withVault && move) moveIntoVault(vault, secrets, tokens);
  const unlock = async () => {
    await vault.unlock(PASS);
    tokens.vaultChanged();
  };
  return { d, secrets, vault, servers, tokens, read, logged, unlock, changes: () => changes };
}

/** As main does it: told in the same step, before another program gets a turn. */
const lock = (t: Awaited<ReturnType<typeof setup>>) => {
  t.vault.lock();
  t.tokens.vaultChanged();
};

describe('McpTokens', () => {
  it('without a vault, or before the move, everything is in the secrets store', async () => {
    for (const vault of [false, true]) {
      const t = await setup({ vault, move: false });
      expect(t.tokens.savesTo()).toBe('secrets');
      expect(t.tokens.get('mcp:s1/oauth/tokens')).toBe('old');
      expect(t.secrets.keys('mcp:')).toHaveLength(5);
      if (vault) t.vault.lock();
      expect([t.tokens.isLocked('s1'), t.tokens.has('s1'), t.tokens.get('mcp:s1/oauth/tokens')]).toEqual([false, false, 'old']);
      t.tokens.deleteServer('s1');
      expect(t.secrets.keys('mcp:')).toEqual(['mcp:s2/env/KEY']);
    }
  });

  it('is one entry per server in the vault, and each value read is told to the redactor', async () => {
    const t = await setup();
    expect(t.vault.listSystem().entries.map((e) => [e.id, e.name])).toEqual(expect.arrayContaining([['mcp:s1', 'Tracker'], ['mcp:s2', 'Search']]));
    expect(t.tokens.get('mcp:s2/env/KEY')).toBe('variable');
    expect(t.read).toContain('variable');
    expect(t.tokens.get('mcp:s2/env/NONE')).toBeUndefined();
    expect(t.tokens.get('mcp:s3/header')).toBeUndefined();
  });

  it('locked: names the server and the vault, keeps what a server gives, and takes nothing the person types', async () => {
    const t = await setup();
    t.vault.lock();
    expect([t.tokens.isLocked('s1'), t.tokens.isLocked('s3')]).toEqual([true, false]);
    expect(() => t.tokens.get('mcp:s1/oauth/tokens')).toThrow("What the MCP server Tracker needs is kept in oIDE's Vault, which is locked.");
    expect(() => t.tokens.startedWith('s1', { id: 'a', name: 'A' })).toThrow(SecretsLockedError);
    expect(() => t.tokens.delete('mcp:s1/oauth/tokens')).toThrow(SecretsLockedError);
    for (const key of ['mcp:s2/env/KEY', 'mcp:s2/env/NEW', 'mcp:s1/header', 'mcp:s3/header']) expect(() => t.tokens.set(key, 'typed')).toThrow(SecretsLockedError);
    t.tokens.set('mcp:s1/oauth/tokens', 'new');
    t.tokens.set('mcp:s1/oauth/tokens', 'newer');
    // Still not readable, and not outside the vault either.
    expect(() => t.tokens.get('mcp:s1/oauth/tokens')).toThrow(SecretsLockedError);
    expect(t.secrets.keys('mcp:')).toEqual([]);
    await t.unlock();
    expect(t.vault.readSystem('mcp:s1').values).toEqual({ '/oauth/discovery': '{}', '/oauth/client': 'client', '/oauth/tokens': 'newer', '/origin': 'https://a.example' });
    expect(t.tokens.get('mcp:s2/env/KEY')).toBe('variable');
  });

  it('a server removed while a refresh was under way does not come back, open or locked', async () => {
    for (const locked of [false, true]) {
      const t = await setup();
      if (locked) t.vault.lock();
      t.tokens.deleteServer('s1');
      t.tokens.set('mcp:s1/oauth/tokens', 'new');
      t.tokens.set('mcp:s1/origin', 'https://a.example');
      if (locked) await t.unlock();
      expect([t.tokens.has('s1'), t.tokens.get('mcp:s1/oauth/tokens'), t.vault.hasSystem('mcp:s1'), t.secrets.keys('mcp:')]).toEqual([false, undefined, false, []]);
    }
  });

  it('removed after a refresh while it was locked: what was kept goes too', async () => {
    const t = await setup();
    t.vault.lock();
    t.tokens.set('mcp:s1/oauth/tokens', 'new');
    t.tokens.remove('mcp:s1');
    await t.unlock();
    expect(t.vault.hasSystem('mcp:s1')).toBe(false);
  });

  it('a new sign-in that was half done when the vault was locked is whole after the unlock', async () => {
    const t = await setup();
    t.servers.push({ id: 's3', name: 'New' });
    t.vault.lock();
    for (const [part, value] of [['oauth/discovery', '{}'], ['oauth/tokens', 'first'], ['origin', 'https://b.example']] as const) t.tokens.set(`mcp:s3/${part}`, value);
    expect(t.tokens.isLocked('s3')).toBe(true);
    await t.unlock();
    expect(t.vault.readSystem('mcp:s3')).toMatchObject({ name: 'New', values: { '/oauth/tokens': 'first', '/origin': 'https://b.example' } });
  });

  it('a write that fails at the unlock is tried again at the next read, and the new token is used meanwhile', async () => {
    const t = await setup();
    t.vault.lock();
    t.tokens.set('mcp:s1/oauth/tokens', 'new');
    t.d.db.exec("CREATE TRIGGER full BEFORE INSERT ON vault_system BEGIN SELECT RAISE(ABORT, 'disk full'); END; CREATE TRIGGER full2 BEFORE UPDATE ON vault_system BEGIN SELECT RAISE(ABORT, 'disk full'); END;");
    await t.vault.unlock(PASS);
    t.tokens.vaultChanged();
    expect(t.logged[0]).toContain('it stays in memory');
    expect(t.tokens.get('mcp:s1/oauth/tokens')).toBe('new');
    expect(t.vault.readSystem('mcp:s1').values['/oauth/tokens']).toBe('old');
    t.d.db.exec('DROP TRIGGER full; DROP TRIGGER full2');
    expect(t.tokens.get('mcp:s1/oauth/tokens')).toBe('new');
    expect(t.vault.readSystem('mcp:s1').values['/oauth/tokens']).toBe('new');
  });

  it('a program that deletes the rows of the locked vault does not get a refreshed token outside it', async () => {
    const t = await setup();
    lock(t);
    t.d.db.exec("DELETE FROM vault_system WHERE id LIKE 'mcp:%' OR id LIKE 'moved:%'");
    expect(t.vault.hasMoved('mcp-tokens')).toBe(false);
    t.tokens.set('mcp:s1/oauth/tokens', 'new');
    t.tokens.set('mcp:s9/oauth/tokens', 'of a server without an entry');
    expect(t.secrets.keys('mcp:')).toEqual([]);
    // Nor is one it plants used: the agents still wait.
    t.secrets.set('mcp:s1/header', 'planted');
    expect([t.tokens.savesTo(), t.tokens.isLocked('s1')]).toEqual(['vault', true]);
    expect(() => t.tokens.get('mcp:s1/header')).toThrow(SecretsLockedError);
    await t.unlock();
    expect(t.tokens.get('mcp:s1/header')).toBeUndefined();
  });

  it('the vault is taken away during a refresh: the new token goes nowhere, and a new sign-in works', async () => {
    for (const how of ['removed', 'header deleted'] as const) {
      const t = await setup();
      lock(t);
      if (how === 'removed') t.vault.removeAll();
      else t.d.db.exec('DELETE FROM vault_header');
      t.tokens.set('mcp:s1/oauth/tokens', 'new');
      t.tokens.set('mcp:s1/origin', 'https://a.example');
      expect(t.secrets.keys('mcp:'), how).toEqual([]);
      t.tokens.set('mcp:s1/oauth/discovery', '{}');
      t.tokens.set('mcp:s1/oauth/tokens', 'signed in again');
      expect(t.tokens.get('mcp:s1/oauth/tokens'), how).toBe('signed in again');
    }
  });

  it('what was kept never replaces something newer', async () => {
    const t = await setup();
    t.vault.lock();
    t.tokens.set('mcp:s1/oauth/tokens', 'T1');
    // The write at the unlock fails, and once more inside the next save, which then works itself.
    let failures = 2;
    const { putSystem } = t.vault;
    t.vault.putSystem = (...args) => {
      if (failures-- > 0) throw new Error('disk full');
      putSystem.apply(t.vault, args);
    };
    await t.unlock();
    t.tokens.set('mcp:s1/oauth/tokens', 'T2');
    expect(failures).toBeLessThan(0);
    expect(t.tokens.get('mcp:s1/oauth/tokens')).toBe('T2');
    expect(t.vault.readSystem('mcp:s1').values['/oauth/tokens']).toBe('T2');
  });

  it('a damaged entry is nothing to use, and a refreshed token alone does not mend it; a new sign-in does', async () => {
    const t = await setup();
    t.d.db.prepare("UPDATE vault_system SET data = x'00' WHERE id = 'mcp:s1'").run();
    expect(t.tokens.get('mcp:s1/oauth/tokens')).toBeUndefined();
    expect(() => t.tokens.startedWith('s1', { id: 'a', name: 'A' })).not.toThrow();
    expect(t.vault.log.list({ entryId: 'mcp:s1' }).rows.some((r) => 'action' in r.event && r.event.action === 'used')).toBe(false);
    t.vault.lock();
    t.tokens.set('mcp:s1/oauth/tokens', 'new');
    await t.unlock();
    expect(t.tokens.get('mcp:s1/oauth/tokens')).toBeUndefined();
    t.tokens.set('mcp:s1/oauth/discovery', '{}');
    t.tokens.set('mcp:s1/oauth/tokens', 'signed in again');
    expect(t.tokens.get('mcp:s1/oauth/tokens')).toBe('signed in again');
  });

  it('taking out the last secret removes the entry; the address alone is none', async () => {
    const t = await setup();
    t.tokens.delete('mcp:s1/oauth/tokens');
    expect(t.vault.hasSystem('mcp:s1')).toBe(true);
    t.tokens.delete('mcp:s1/oauth/client');
    expect(t.vault.hasSystem('mcp:s1')).toBe(false);
  });

  it('logs the use once per agent start, not per read, and tells of each change', async () => {
    const t = await setup();
    const before = t.changes();
    t.tokens.startedWith('s1', { id: 'agt-1', name: 'Fix the login' });
    t.tokens.startedWith('s3', { id: 'agt-1', name: 'Fix the login' });
    for (let i = 0; i < 3; i++) t.tokens.get('mcp:s1/oauth/tokens');
    const used = t.vault.log.list().rows.map((r) => r.event).filter((e) => e.kind === 'system' && e.action === 'used');
    expect(used).toEqual([{ kind: 'system', action: 'used', entry: { id: 'mcp:s1', name: 'Tracker' }, agent: { id: 'agt-1', name: 'Fix the login' } }]);
    expect(t.changes()).toBe(before);
    t.tokens.set('mcp:s1/oauth/tokens', 'old');
    expect(t.changes()).toBe(before);
    t.tokens.set('mcp:s1/oauth/tokens', 'new');
    expect(t.changes()).toBe(before + 1);
  });

  it('the whole vault is removed: nothing is kept, and new tokens go to the secrets store', async () => {
    const t = await setup();
    t.vault.lock();
    t.tokens.set('mcp:s1/oauth/tokens', 'new');
    t.vault.removeAll();
    t.tokens.vaultChanged();
    expect([t.tokens.has('s1'), t.tokens.isLocked('s1'), t.tokens.get('mcp:s1/oauth/tokens'), t.tokens.savesTo()]).toEqual([false, false, undefined, 'secrets']);
    t.tokens.set('mcp:s1/header', 'h');
    expect(t.secrets.keys('mcp:')).toEqual(['mcp:s1/header']);
  });
});
