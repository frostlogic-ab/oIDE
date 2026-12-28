import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { Commands, Events, VAULT_PASSPHRASE_LIMITS, type VaultCreated, type VaultStatus } from '@oide/protocol';
import { openDatabase, VaultStore, type Database } from '@oide/store';
import { IpcRouter, type InvokeMeta } from '../ipc/router.js';
import { CrashReports } from '../reliability/crash-reports.js';
import { LogManager } from '../reliability/logger.js';
import { Redactor } from '../reliability/redact.js';
import type { Services } from '../services/index.js';
import { VaultPerson } from '../services/vault/person.js';
import { VaultService } from '../services/vault/vault.js';
import { registerVaultHandlers } from './vault.js';

const PASS = 'MARKER-first passphrase';
const NEXT = 'MARKER-second passphrase';
const WRONG = 'MARKER-wrong passphrase';
const WRONG_CODE = 'MARKER-wrong code';
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };

const databases: Database[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const d of databases.splice(0)) d.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Writes what it is given as it is, so a log line cannot pass here only because the redactor caught it. */
class NoRedaction extends Redactor {
  override string = (s: string) => s;
  override format = (args: unknown[]) => args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 10 }))).join(' ');
}

/** The real handlers, router, service and store; the logs are real files, at the level that logs most. */
function setup(opts: { enabled?: boolean; web?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-vault-'));
  dirs.push(dir);
  const redactor = new NoRedaction();
  const logs = new LogManager({ dir: join(dir, 'logs'), level: 'debug', redactor });
  const crashes = new CrashReports({ dir: join(dir, 'crash-reports'), userDataDir: dir, enabled: true, redactor, appVersion: '0' });
  const d = openDatabase(':memory:');
  databases.push(d);
  const told: VaultStatus[] = [];
  const failures: unknown[] = [];
  /** oIDE starts, again when called a second time. */
  const start = () => {
    const store = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
    const vault = new VaultService({ store, enabled: opts.enabled ?? true, changed: (s) => void told.push(Events['vault.changed'].parse(s)), log: logs.main });
    const router = new IpcRouter({ log: logs.main, observeFailure: (_c, f) => void failures.push(f) });
    registerVaultHandlers(router, { vault, vaultPerson: new VaultPerson({ vault, web: opts.web ?? false }) } as unknown as Services);
    return { vault, run: (command: string, input?: unknown, meta = desktop) => router.dispatch({ command, input }, meta) };
  };
  const files = () => {
    logs.flush();
    return readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .map((f) => join(dir, f))
      .filter((f) => statSync(f).isFile())
      .map((f) => readFileSync(f, 'utf8'));
  };
  return { d, told, failures, logs, crashes, redactor, files, start, ...start() };
}

const ok = async <T>(answer: Promise<{ ok: boolean }>): Promise<T> => {
  const r = (await answer) as { ok: true; value: T };
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.value;
};

describe('the vault.* commands', () => {
  it('make, lock, unlock and recover the Vault, and replace its recovery code', async () => {
    const t = setup();
    expect(await ok(t.run('vault.status'))).toMatchObject({ state: 'none' });
    const { recoveryCode, status } = await ok<VaultCreated>(t.run('vault.create', { passphrase: PASS }));
    expect(status.state).toBe('unlocked');
    expect(await ok(t.run('vault.lock'))).toMatchObject({ state: 'locked' });
    expect(await ok(t.run('vault.unlock', { passphrase: PASS }))).toMatchObject({ state: 'unlocked' });
    const replaced = await ok<{ recoveryCode: string }>(t.run('vault.replaceRecoveryCode', { passphrase: PASS }));
    await ok(t.run('vault.lock'));
    expect(await t.run('vault.recover', { code: recoveryCode, passphrase: NEXT })).toMatchObject({ ok: false, error: { code: 'wrong_code' } });
    expect(await ok(t.run('vault.recover', { code: replaced.recoveryCode, passphrase: NEXT }))).toMatchObject({ state: 'unlocked' });
    expect(t.told.map((s) => s.state)).toEqual(['unlocked', 'locked', 'unlocked', 'locked', 'unlocked']);
  });

  it('are locked again after a restart', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    t.vault.dispose();
    const again = t.start();
    expect(await ok(again.run('vault.status'))).toMatchObject({ state: 'locked' });
    expect(await ok(again.run('vault.unlock', { passphrase: PASS }))).toMatchObject({ state: 'unlocked' });
  });

  it('wait after wrong tries', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    for (let i = 0; i < 3; i++) expect(await t.run('vault.unlock', { passphrase: WRONG })).toMatchObject({ ok: false, error: { code: 'wrong_passphrase' } });
    expect(await t.run('vault.unlock', { passphrase: PASS })).toMatchObject({ ok: false, error: { code: 'wait', message: 'Too many wrong tries. Try again in 5 seconds.' } });
    expect(await ok(t.run('vault.status'))).toMatchObject({ state: 'unlocked', retryAt: expect.any(Number) });
  });

  it('refuse a new passphrase that is too short, not an old one', async () => {
    const t = setup();
    const short = 'x'.repeat(VAULT_PASSPHRASE_LIMITS.min - 1);
    for (const passphrase of [short, `  ${short}  `]) {
      expect(await t.run('vault.create', { passphrase })).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('Use at least 12 characters.') } });
      expect(await t.run('vault.recover', { code: 'x', passphrase })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    }
    await ok(t.run('vault.create', { passphrase: `${short}x` }));
    expect(await t.run('vault.unlock', { passphrase: short })).toMatchObject({ ok: false, error: { code: 'wrong_passphrase' } });
  });

  it('are refused while the Vault is off, except the status, which says so', async () => {
    const t = setup({ enabled: false });
    expect(await ok(t.run('vault.status'))).toMatchObject({ state: 'off' });
    const inputs: Record<string, unknown> = {
      'vault.create': { passphrase: PASS },
      'vault.unlock': { passphrase: PASS },
      'vault.lock': undefined,
      'vault.recover': { code: 'x', passphrase: PASS },
      'vault.replaceRecoveryCode': { passphrase: PASS },
    };
    for (const [command, input] of Object.entries(inputs)) expect(await t.run(command, input), command).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(t.d.db.prepare('SELECT count(*) AS n FROM vault_header').get()).toEqual({ n: 0 });
  });
});

describe('on a server', () => {
  const tab: InvokeMeta = { senderId: 1, frameUrl: 'oide-web:', tab: 'tab-aaaaaaaa', secure: true };
  const plain = { ...tab, secure: false };

  it('every command but the status is refused over plain HTTP, and the status says why', async () => {
    const t = setup({ web: true });
    await ok(t.run('vault.create', { passphrase: PASS }, tab));
    expect(await ok(t.run('vault.status', undefined, tab))).not.toHaveProperty('refused');
    expect(await ok(t.run('vault.status', undefined, plain))).toMatchObject({ state: 'unlocked', refused: 'insecure' });
    // All of them, so a new one cannot be forgotten.
    for (const command of Object.keys(Commands).filter((c) => c.startsWith('vault.') && c !== 'vault.status')) {
      const input = command === 'vault.lock' ? undefined : { passphrase: PASS, code: 'x' };
      expect(await t.run(command, input, plain), command).toMatchObject({ ok: false, error: { code: 'insecure' } });
    }
    expect(t.vault.status().state).toBe('unlocked');
    expect(t.told).toHaveLength(1);
  });

  it('a tab gets its proof, which no log holds', async () => {
    const t = setup({ web: true });
    await ok(t.run('vault.create', { passphrase: PASS }, tab));
    const { proof } = await ok<{ proof: string }>(t.run('vault.confirmTab', { passphrase: PASS }, tab));
    expect(proof).toMatch(/^[\w-]{43}$/);
    expect(await t.run('vault.confirmTab', { passphrase: WRONG }, tab)).toMatchObject({ ok: false, error: { code: 'wrong_passphrase' } });
    for (const text of [...t.files(), JSON.stringify(t.told)]) for (const secret of ['MARKER', proof]) expect(text).not.toContain(secret);
  });
});

describe('passphrases and recovery codes', () => {
  it('are in no log file, error, event or crash report, also when a command fails', async () => {
    const t = setup();
    const errors: unknown[] = [];
    const fails = async (command: string, input: unknown) => {
      const r = await t.run(command, input);
      expect(r.ok, command).toBe(false);
      errors.push(r);
      // As if the failure had also reached the crash reports.
      if (!r.ok) t.crashes.record('unhandled-rejection', { error: new Error(r.error.message), reason: r.error.message });
    };
    const { recoveryCode } = await ok<VaultCreated>(t.run('vault.create', { passphrase: PASS }));
    await fails('vault.create', { passphrase: NEXT });
    await fails('vault.unlock', { passphrase: WRONG });
    await fails('vault.recover', { code: WRONG_CODE, passphrase: NEXT });
    await ok(t.run('vault.unlock', { passphrase: PASS }));
    const replaced = await ok<{ recoveryCode: string }>(t.run('vault.replaceRecoveryCode', { passphrase: PASS }));
    await ok(t.run('vault.lock'));
    await ok(t.run('vault.recover', { code: replaced.recoveryCode, passphrase: NEXT }));
    // Refused by the schema: too long, the wrong type, too short, and in the wrong place.
    await fails('vault.unlock', { passphrase: WRONG.repeat(100) });
    await fails('vault.unlock', { passphrase: [WRONG] });
    await fails('vault.create', { passphrase: 'MARKER' });
    await fails('vault.recover', { code: { [WRONG_CODE]: WRONG_CODE }, passphrase: NEXT });
    await fails('vault.unlock', WRONG);
    for (let i = 0; i < 3; i++) await fails('vault.unlock', { passphrase: WRONG });
    await fails('vault.replaceRecoveryCode', { passphrase: NEXT });
    // An error nobody expects, which the router logs with its stack.
    const broken = t.start();
    t.d.db.exec('DROP TABLE vault_header');
    for (const [command, input] of [
      ['vault.create', { passphrase: PASS }],
      ['vault.unlock', { passphrase: PASS }],
      ['vault.recover', { code: recoveryCode, passphrase: PASS }],
    ] as const) {
      const r = await broken.run(command, input);
      expect(r.ok).toBe(false);
      errors.push(r);
    }

    const files = t.files();
    // The logs and crash reports were really written, and searched.
    expect(files.join('\n')).toMatch(/\[ipc\] vault\.unlock/);
    expect(files.join('\n')).toMatch(/unhandled-rejection/);
    for (const text of [...files, JSON.stringify(errors), JSON.stringify(t.told), JSON.stringify(t.failures)]) {
      for (const secret of ['MARKER', recoveryCode, replaced.recoveryCode]) expect(text).not.toContain(secret);
    }
    // Nor does the redactor know them: it could never forget one.
    expect([...(t.redactor as unknown as { secrets: Set<string> }).secrets]).toEqual([]);
  });
});
