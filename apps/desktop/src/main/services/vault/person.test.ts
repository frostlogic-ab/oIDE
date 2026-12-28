import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, openStore, VaultStore, type Database } from '@oide/store';
import { IpcRouter, ORCHESTRATOR_SENDER, type InvokeMeta } from '../../ipc/router.js';
import { registerVaultHandlers } from '../../handlers/vault.js';
import type { Services } from '../index.js';
import { ConfirmationService } from '../orchestrator-approvals.js';
import { TAB_PROOF, VaultPerson, type PersonLevel } from './person.js';
import { VAULT_WAIT, VaultService } from './vault.js';

const PASS = 'correct horse battery staple';
const WRONG = 'not the passphrase';
const START = 1_800_000_000_000;
const A = 'tab-aaaaaaaa';
const B = 'tab-bbbbbbbb';
const HOUR = 60 * 60_000;

const open: Database[] = [];
afterEach(() => {
  for (const d of open.splice(0)) d.close();
});

/** A command from a page of the server. The router got it, so its session token was right. */
const from = (tab: string | undefined, vaultProof?: string, secure = true): InvokeMeta => ({
  senderId: 1,
  frameUrl: 'oide-web:',
  secure,
  ...(tab ? { tab } : {}),
  ...(vaultProof ? { vaultProof } : {}),
});
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };

/** The real service and store, unlocked, with two tabs connected. */
async function setup(opts: { web?: boolean } = {}) {
  const d = openDatabase(':memory:');
  open.push(d);
  const clock = { now: START };
  const now = () => clock.now;
  const store = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 }, now });
  const vault = new VaultService({ store, enabled: true, changed: () => {}, log: { warn: () => {} }, now });
  const person = new VaultPerson({ vault, web: opts.web ?? true, now });
  await vault.create(PASS);
  if (opts.web ?? true) for (const t of [A, B]) person.tab(t, true);
  const may = (meta: InvokeMeta, level: PersonLevel = 'approve', passphrase?: string) =>
    person.requirePerson(meta, level, passphrase).then(
      () => 'yes',
      (e: { code: string }) => e.code,
    );
  const confirm = async (tab: string) => (await person.confirmTab(from(tab), PASS)).proof;
  return { clock, vault, person, may, confirm };
}

describe('on a server, approve', () => {
  it("needs this tab's own proof: the session token, a tab id and another tab's proof are not enough", async () => {
    const t = await setup();
    const a = await t.confirm(A);
    const b = await t.confirm(B);
    expect(a).not.toBe(b);
    expect(await t.may(from(A, a))).toBe('yes');
    expect(await t.may(from(B, b))).toBe('yes');
    expect(await t.may(from(A))).toBe('needs_proof');
    expect(await t.may(from(A, b))).toBe('needs_proof');
    expect(await t.may(from(undefined, a))).toBe('needs_proof');
    for (const made of ['x', a.slice(0, -4), `${a}AAAA`, 'A'.repeat(a.length)]) expect(await t.may(from(A, made)), made).toBe('needs_proof');
  });

  it('is refused with a proof older than 12 hours', async () => {
    const t = await setup();
    const { proof, validUntil } = await t.person.confirmTab(from(A), PASS);
    expect(validUntil).toBe(START + 12 * HOUR);
    t.clock.now = validUntil - 1;
    expect(await t.may(from(A, proof))).toBe('yes');
    t.clock.now = validUntil;
    expect(await t.may(from(A, proof))).toBe('needs_proof');
  });

  it('is refused once the tab is gone, not after a short reconnect', async () => {
    const t = await setup();
    const proof = await t.confirm(A);
    // Twice, together longer than one absence may be.
    for (let i = 0; i < 2; i++) {
      t.person.tab(A, false);
      t.clock.now += TAB_PROOF.awayMs;
      // Its command can come before its event stream.
      expect(await t.may(from(A, proof))).toBe('yes');
      t.person.tab(A, true);
      expect(await t.may(from(A, proof))).toBe('yes');
    }
    t.person.tab(A, false);
    t.clock.now += TAB_PROOF.awayMs + 1;
    // Coming back this late does not bring it back.
    t.person.tab(A, true);
    expect(await t.may(from(A, proof))).toBe('needs_proof');
  });

  it('is refused when the tab went away and never came back', async () => {
    const t = await setup();
    const proof = await t.confirm(A);
    t.person.tab(A, false);
    t.clock.now += TAB_PROOF.awayMs + 1;
    expect(await t.may(from(A, proof))).toBe('needs_proof');
  });

  it('counts a tab without an event stream as away from the start', async () => {
    const t = await setup();
    const proof = await t.confirm('tab-cccccccc');
    expect(await t.may(from('tab-cccccccc', proof))).toBe('yes');
    t.clock.now += TAB_PROOF.awayMs + 1;
    expect(await t.may(from('tab-cccccccc', proof))).toBe('needs_proof');
  });

  it('is refused after a lock, also once the Vault is unlocked again', async () => {
    const t = await setup();
    const proof = await t.confirm(A);
    t.vault.lock();
    expect(await t.may(from(A, proof))).toBe('needs_proof');
    await t.vault.unlock(PASS);
    expect(await t.may(from(A, proof))).toBe('needs_proof');
  });

  it('a new proof replaces the old one', async () => {
    const t = await setup();
    const first = await t.confirm(A);
    const second = await t.confirm(A);
    expect(await t.may(from(A, first))).toBe('needs_proof');
    expect(await t.may(from(A, second))).toBe('yes');
  });
});

describe('confirming a tab', () => {
  it('needs the right passphrase, and wrong ones count like every other try', async () => {
    const t = await setup();
    for (let i = 0; i < VAULT_WAIT.freeTries; i++) await expect(t.person.confirmTab(from(A), WRONG)).rejects.toMatchObject({ code: 'wrong_passphrase' });
    await expect(t.person.confirmTab(from(A), PASS)).rejects.toMatchObject({ code: 'wait' });
    await expect(t.vault.unlock(PASS)).rejects.toMatchObject({ code: 'wait' });
  });

  it('gives no proof while the Vault is locked, or when it is locked meanwhile', async () => {
    const t = await setup();
    const under = t.person.confirmTab(from(A), PASS);
    await Promise.resolve();
    t.vault.lock();
    await expect(under).rejects.toMatchObject({ code: 'locked' });
    await expect(t.person.confirmTab(from(A), PASS)).rejects.toMatchObject({ code: 'locked' });
    expect(t.vault.status().state).toBe('locked');
  });

  it('is for a browser tab that says which one it is', async () => {
    await expect((await setup()).person.confirmTab(from(undefined), PASS)).rejects.toMatchObject({ code: 'unavailable' });
    await expect((await setup({ web: false })).person.confirmTab(desktop, PASS)).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('always', () => {
  it('needs the passphrase in the same call, on the desktop and on a server, also with a proof', async () => {
    const t = await setup();
    const server = from(A, await t.confirm(A));
    const d = await setup({ web: false });
    for (const [may, meta] of [[t.may, server], [d.may, desktop]] as const) {
      expect(await may(meta, 'always')).toBe('needs_passphrase');
      expect(await may(meta, 'always', WRONG)).toBe('wrong_passphrase');
      expect(await may(meta, 'always', PASS)).toBe('yes');
      expect(await may(meta, 'always')).toBe('needs_passphrase');
    }
  });
});

it('on the desktop, approve passes', async () => {
  expect(await (await setup({ web: false })).may(desktop)).toBe('yes');
});

it('over plain HTTP nothing passes, and no passphrase is checked', async () => {
  const t = await setup();
  const proof = await t.confirm(A);
  const { secure: _, ...unknown } = from(A, proof);
  for (const meta of [from(A, proof, false), unknown]) {
    expect(await t.may(meta)).toBe('insecure');
    for (let i = 0; i <= VAULT_WAIT.freeTries; i++) expect(await t.may(meta, 'always', WRONG)).toBe('insecure');
    await expect(t.person.confirmTab(meta, PASS)).rejects.toMatchObject({ code: 'insecure' });
  }
  expect(t.vault.status()).not.toHaveProperty('retryAt');
});

it('the orchestrator never passes, with Bypass all permissions on', async () => {
  const db = openStore(':memory:');
  open.push(db.database);
  db.settings.update({ orchestrator: { bypassApprovals: true } });
  // Bypass really is on: what asks the person elsewhere is allowed at once, with no window open.
  const confirmations = new ConfirmationService({ emit: () => {}, seconds: () => 15, hasWindow: () => false, bypass: () => db.settings.get().orchestrator.bypassApprovals });
  expect(await confirmations.confirm({ for: 'command', label: 'Approve' })).toBe('allowed');

  for (const web of [false, true]) {
    const t = await setup({ web });
    // Through the router with the orchestrator's sender, as `ctx.invoke` does, past its own list of refused commands.
    const router = new IpcRouter();
    registerVaultHandlers(router, { vault: t.vault, vaultPerson: t.person } as unknown as Services);
    router.override('vault.lock', async (_input, meta) => {
      await t.person.requirePerson(meta, 'approve');
      return t.vault.lock();
    });
    expect(await router.dispatch({ command: 'vault.lock' }, ORCHESTRATOR_SENDER)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await t.may(ORCHESTRATOR_SENDER, 'always', PASS)).toBe('forbidden');
    if (web) {
      // Not even with everything a tab has.
      const all = { ...from(A, await t.confirm(A)), ...ORCHESTRATOR_SENDER };
      expect(await t.may(all)).toBe('forbidden');
      await expect(t.person.confirmTab(all, PASS)).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(t.vault.status().state).toBe('unlocked');
  }
});
