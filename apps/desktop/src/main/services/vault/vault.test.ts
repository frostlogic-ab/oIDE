import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { VaultStatus } from '@oide/protocol';
import { openDatabase, VaultStore, type Database } from '@oide/store';
import { VAULT_WAIT, VaultService } from './vault.js';

const PASS = 'correct horse battery staple';
const NEXT = 'another four random words';
/** The real cost takes a few tenths of a second and 128 MB for each try. */
const CHEAP = { N: 2 ** 10, r: 8, p: 1 };
const START = 1_800_000_000_000;

const open: Database[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const d of open.splice(0)) d.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'oide-vault-'));
  dirs.push(dir);
  const d = openDatabase(':memory:', { backupDir: dir });
  open.push(d);
  const clock = { now: START };
  const now = () => clock.now;
  const told: VaultStatus[] = [];
  const warn = vi.fn();
  /** oIDE starts: a new store and service on the same database, with nothing left in memory. */
  const start = () => {
    const store = new VaultStore(d, { scryptCost: CHEAP, now });
    return { store, vault: new VaultService({ store, changed: (s) => void told.push(s), log: { warn }, now }) };
  };
  return { d, clock, told, warn, start, ...start() };
}

const actions = (store: VaultStore) =>
  store.log
    .list()
    .rows.map((r) => ('action' in r.event ? r.event.action : r.event.kind))
    .reverse();
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
async function wrongTries(vault: VaultService, n: number) {
  for (let i = 0; i < n; i++) await refused(vault.unlock('not the passphrase'), 'wrong_passphrase');
}

describe('opening and locking', () => {
  it('has no Vault, makes one and leaves it unlocked, locks and unlocks it, and tells every window', async () => {
    const t = setup();
    expect(t.vault.status()).toEqual({ state: 'none', runningSince: START });
    t.clock.now += 10;
    const { recoveryCode, status } = await t.vault.create(PASS);
    expect(recoveryCode).toMatch(/^(\w{4}-){7}\w{4}$/);
    expect(status).toEqual({ state: 'unlocked', unlockedSince: START + 10, runningSince: START });
    await refused(t.vault.create(NEXT), 'exists');
    expect(t.vault.lock()).toEqual({ state: 'locked', runningSince: START });
    t.clock.now += 10;
    expect(await t.vault.unlock(PASS)).toEqual({ state: 'unlocked', unlockedSince: START + 20, runningSince: START });
    expect(t.told.map((s) => s.state)).toEqual(['unlocked', 'locked', 'unlocked']);
    expect(JSON.stringify(t.told)).not.toContain(recoveryCode);
    expect(actions(t.store)).toEqual(['create', 'lock', 'unlock']);
  });

  it('stays unlocked with no time limit', async () => {
    const t = setup();
    await t.vault.create(PASS);
    t.clock.now += 400 * 24 * 60 * 60_000;
    expect(t.vault.status()).toMatchObject({ state: 'unlocked', unlockedSince: START });
  });

  it('checks the passphrase given while it is unlocked, and changes and logs nothing', async () => {
    const t = setup();
    await t.vault.create(PASS);
    t.clock.now += 10;
    await refused(t.vault.unlock(NEXT), 'wrong_passphrase');
    expect(await t.vault.unlock(PASS)).toMatchObject({ state: 'unlocked', unlockedSince: START });
    expect(t.told).toHaveLength(1);
    expect(actions(t.store)).toEqual(['create']);
  });

  it('a lock ends an unlock under way, and one that waits for its turn', async () => {
    const t = setup();
    await t.vault.create(PASS);
    t.vault.lock();
    const both = [refused(t.vault.unlock(PASS), 'locked'), refused(t.vault.unlock(PASS), 'locked')];
    // The first one has begun by now.
    await Promise.resolve();
    t.vault.lock();
    await Promise.all(both);
    expect(t.vault.status().state).toBe('locked');
    // A lock of a locked Vault is no row.
    await t.vault.unlock(PASS);
    expect(actions(t.store)).toEqual(['create', 'lock', 'unlock']);
  });

  it('does not stay unlocked when the log cannot say so', async () => {
    const t = setup();
    await t.vault.create(PASS);
    t.vault.lock();
    vi.spyOn(t.store.log, 'append').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(t.vault.unlock(PASS)).rejects.toThrow('disk full');
    expect(t.vault.status().state).toBe('locked');
  });

  it('gives the new recovery code also when the log fails: it is given only once', async () => {
    const t = setup();
    vi.spyOn(t.store.log, 'append').mockImplementation(() => {
      throw new Error('disk full');
    });
    const { recoveryCode } = await t.vault.create(PASS);
    expect((await t.vault.replaceRecoveryCode(PASS)).recoveryCode).not.toBe(recoveryCode);
    expect(t.warn).toHaveBeenCalledTimes(2);
  });
});

describe('after a restart', () => {
  it('is locked again, and the next unlock logs that oIDE restarted, with the time of the start', async () => {
    const t = setup();
    await t.vault.create(PASS);
    t.vault.dispose();
    expect(t.store.state()).toBe('locked');
    t.clock.now += 1000;
    const again = t.start();
    expect(again.vault.status()).toEqual({ state: 'locked', runningSince: START + 1000 });
    t.clock.now += 1000;
    await again.vault.unlock(PASS);
    expect(actions(again.store)).toEqual(['create', 'restarted', 'unlock']);
    expect(again.store.log.list().rows.map((r) => r.at)).toEqual([START + 2000, START + 1000, START]);
    expect(again.store.log.check()).toEqual([]);
  });

  it('logs no restart when there was no Vault', async () => {
    const t = setup();
    const again = t.start();
    await again.vault.create(PASS);
    expect(actions(again.store)).toEqual(['create']);
  });
});

describe('the recovery code', () => {
  it('opens a locked Vault and sets a new passphrase; the old one stops working, the code stays', async () => {
    const t = setup();
    const { recoveryCode } = await t.vault.create(PASS);
    t.vault.lock();
    expect(await t.vault.recover(recoveryCode.toLowerCase(), NEXT)).toMatchObject({ state: 'unlocked' });
    t.vault.lock();
    await refused(t.vault.unlock(PASS), 'wrong_passphrase');
    await t.vault.unlock(NEXT);
    t.vault.lock();
    await t.vault.recover(recoveryCode, PASS);
    expect(actions(t.store)).toEqual(['create', 'lock', 'recovery-code-used', 'lock', 'unlock', 'lock', 'recovery-code-used']);
  });

  it('refuses a wrong code, and leaves the Vault locked and its passphrase as it was', async () => {
    const t = setup();
    await t.vault.create(PASS);
    t.vault.lock();
    await refused(t.vault.recover('2222-2222-2222-2222-2222-2222-2222-2222', NEXT), 'wrong_code');
    expect(t.vault.status().state).toBe('locked');
    await t.vault.unlock(PASS);
  });

  it('locks the Vault again when the new passphrase cannot be set', async () => {
    const t = setup();
    const { recoveryCode } = await t.vault.create(PASS);
    t.vault.lock();
    await refused(t.vault.recover(recoveryCode, '   '), 'invalid');
    expect(t.vault.status().state).toBe('locked');
    expect(t.told.at(-1)?.state).toBe('locked');
  });

  it('is replaced with the passphrase while the Vault is unlocked; the old code stops working', async () => {
    const t = setup();
    const first = await t.vault.create(PASS);
    await refused(t.vault.replaceRecoveryCode(NEXT), 'wrong_passphrase');
    const { recoveryCode } = await t.vault.replaceRecoveryCode(PASS);
    t.vault.lock();
    await refused(t.vault.replaceRecoveryCode(PASS), 'locked');
    await refused(t.vault.recover(first.recoveryCode, NEXT), 'wrong_code');
    await t.vault.recover(recoveryCode, NEXT);
    expect(actions(t.store)).toEqual(['create', 'recovery-code-replaced', 'lock', 'recovery-code-used']);
  });
});

describe('removing it', () => {
  it('needs no passphrase and it locked, tells every window and ends the wait after wrong tries', async () => {
    const t = setup();
    await t.vault.create(PASS);
    await refused(t.vault.remove(), 'unlocked');
    t.vault.lock();
    await wrongTries(t.vault, 3);
    const locks = vi.fn();
    t.vault.onLock(locks);
    const { status, copy } = await t.vault.remove();
    expect(status).toEqual({ state: 'none', runningSince: START });
    expect(t.told.at(-1)).toEqual(status);
    expect(copy).toMatch(/^[^/\\]*removed-vault-\d+\.bak$/);
    expect(locks).toHaveBeenCalledOnce();
    expect(t.warn).toHaveBeenCalledWith(expect.stringContaining('removed'), copy);
    await refused(t.vault.remove(), 'none');
    expect((await t.vault.create(NEXT)).status.state).toBe('unlocked');
    expect(actions(t.store)).toEqual(['create']);
  });
});

describe('the wait after wrong tries', () => {
  it('begins after a few, refuses the right passphrase too, doubles with each wrong one and has a longest', async () => {
    const t = setup();
    await t.vault.create(PASS);
    t.vault.lock();
    await wrongTries(t.vault, VAULT_WAIT.freeTries - 1);
    expect(t.vault.status()).not.toHaveProperty('retryAt');

    const waits: number[] = [];
    for (let i = 0; i < 9; i++) {
      await wrongTries(t.vault, 1);
      const s = t.vault.status();
      const retryAt = (s.state === 'locked' && s.retryAt) || 0;
      waits.push((retryAt - t.clock.now) / 1000);
      await expect(t.vault.unlock(PASS)).rejects.toMatchObject({ code: 'wait', message: expect.stringMatching(/^Too many wrong tries\. Try again in \d+ (seconds|minutes?)\.$/) });
      t.clock.now = retryAt;
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 300, 300, 300]);
    // Every window hears of a wait, with the time it ends.
    expect(t.told.filter((s) => s.state === 'locked' && s.retryAt)).toHaveLength(9);
    expect(await t.vault.unlock(PASS)).not.toHaveProperty('retryAt');
  });

  it('counts passphrases and codes of all commands together, also tries sent at once', async () => {
    const t = setup();
    const { recoveryCode } = await t.vault.create(PASS);
    const wrong = [t.vault.unlock(NEXT), t.vault.recover('no code', NEXT), t.vault.replaceRecoveryCode(NEXT), t.vault.unlock(NEXT), t.vault.recover(recoveryCode, NEXT), t.vault.replaceRecoveryCode(PASS)];
    const codes = (await Promise.allSettled(wrong)).map((r) => (r.status === 'rejected' ? (r.reason as { code: string }).code : 'ok'));
    expect(codes).toEqual(['wrong_passphrase', 'wrong_code', 'wrong_passphrase', 'wait', 'wait', 'wait']);
  });

  it('starts over after a right one, and a lock does not end it', async () => {
    const t = setup();
    await t.vault.create(PASS);
    await wrongTries(t.vault, 2);
    await t.vault.unlock(PASS);
    await wrongTries(t.vault, 3);
    t.vault.lock();
    await refused(t.vault.unlock(PASS), 'wait');
  });
});
