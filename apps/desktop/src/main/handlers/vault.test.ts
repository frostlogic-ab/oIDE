import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { Commands, Events, VAULT_ENTRY_LIMITS, VAULT_PASSPHRASE_LIMITS, type CustomModel, type VaultCreated, type VaultEntrySummary, type VaultLogRead, type VaultStatus, type VaultValue } from '@oide/protocol';
import { openDatabase, SqliteSecretStore, VaultStore, type Database } from '@oide/store';
import { IpcRouter, ORCHESTRATOR_SENDER, type InvokeMeta } from '../ipc/router.js';
import { CrashReports } from '../reliability/crash-reports.js';
import { LogManager } from '../reliability/logger.js';
import { Redactor } from '../reliability/redact.js';
import { ModelKeys } from '../security/model-keys.js';
import type { Services } from '../services/index.js';
import { VaultPerson } from '../services/vault/person.js';
import { VaultAccess } from '../services/vault/access.js';
import { VaultClipboard } from '../services/vault/clipboard.js';
import { VaultAsks } from '../services/vault/ask.js';
import { VaultEntries } from '../services/vault/entries.js';
import { VaultSystem } from '../services/vault/move.js';
import { generateSshKey } from '../services/vault/ssh/keys.js';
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
function setup(opts: { web?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-vault-'));
  dirs.push(dir);
  const redactor = new NoRedaction();
  const logs = new LogManager({ dir: join(dir, 'logs'), level: 'debug', redactor });
  const crashes = new CrashReports({ dir: join(dir, 'crash-reports'), userDataDir: dir, enabled: true, redactor, appVersion: '0' });
  const d = openDatabase(':memory:', { backupDir: join(dir, 'backups') });
  databases.push(d);
  const told: VaultStatus[] = [];
  const failures: unknown[] = [];
  /** Which entries the windows were told to read again. */
  const entryEvents: unknown[] = [];
  const accessEvents: unknown[] = [];
  /** oIDE starts, again when called a second time. */
  const start = () => {
    const store = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
    const vault: VaultService = new VaultService({ store, changed: (s) => (told.push(Events['vault.changed'].parse(s)), vaultAsks.vaultChanged()), log: logs.main });
    const router = new IpcRouter({ log: logs.main, observeFailure: (_c, f) => void failures.push(f) });
    const vaultPerson = new VaultPerson({ vault, web: opts.web ?? false });
    const vaultEntries = new VaultEntries({ store, person: vaultPerson, changed: (id) => void entryEvents.push(Events['vault.entryChanged'].parse({ id })) });
    const vaultClipboard = new VaultClipboard({ clipboard: undefined, log: logs.main });
    const vaultAccess = new VaultAccess({
      store,
      person: vaultPerson,
      agent: (id) => (id === 'agt-1' ? { title: 'Agent', live: true, spec: { projectId: 'p1' } } : undefined),
      projectName: () => 'Project',
      scheduleName: () => undefined,
      changed: (entry) => void accessEvents.push(Events['vault.accessChanged'].parse({ entry })),
      log: logs.main,
    });
    const vaultAsks: VaultAsks = new VaultAsks({ store, vault, access: vaultAccess, agent: () => undefined, setWait: () => {}, wake: () => undefined, log: logs.main });
    const secrets = new SqliteSecretStore(d, { encrypt: (s) => Buffer.from(s, 'utf8').reverse(), decrypt: (b) => Buffer.from(b).reverse().toString('utf8') });
    const modelKeys = new ModelKeys({ secrets, vault: store, models: () => [MODEL] });
    const vaultSystem = new VaultSystem({ store, secrets, sources: [modelKeys], changed: () => {} });
    registerVaultHandlers(router, { vault, vaultPerson, vaultEntries, vaultClipboard, vaultAccess, vaultAsks, vaultSystem } as unknown as Services);
    return { modelKeys, secrets, vault, vaultAccess, store, run: (command: string, input?: unknown, meta = desktop) => router.dispatch({ command, input }, meta) };
  };
  const files = () => {
    logs.flush();
    return readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .map((f) => join(dir, f))
      .filter((f) => statSync(f).isFile())
      .map((f) => readFileSync(f, 'utf8'));
  };
  return { d, told, entryEvents, accessEvents, failures, logs, crashes, redactor, files, start, ...start() };
}

/** An input the schema takes, for every command but the status, so a new one cannot be forgotten. */
const INPUTS: Record<string, unknown> = {
  'vault.create': { passphrase: PASS },
  'vault.unlock': { passphrase: PASS },
  'vault.lock': undefined,
  'vault.remove': { confirm: 'remove' },
  'vault.recover': { code: 'x', passphrase: PASS },
  'vault.replaceRecoveryCode': { passphrase: PASS },
  'vault.confirmTab': { passphrase: PASS },
  'vault.listEntries': undefined,
  'vault.readEntry': { id: 'x' },
  'vault.addEntry': { name: 'x', hosts: ['a.example'], value: { kind: 'token', token: 'x' } },
  'vault.makeSshKey': { name: 'x', hosts: ['a.example'] },
  'vault.editEntry': { id: 'x', name: 'y' },
  'vault.replaceValue': { id: 'x', value: { kind: 'token', token: 'x' } },
  'vault.replaceSshKey': { id: 'x' },
  'vault.removeEntry': { id: 'x' },
  'vault.reveal': { id: 'x', how: 'show', passphrase: PASS },
  'vault.clearCopied': { text: 'x' },
  'vault.listRequests': undefined,
  'vault.listReasons': undefined,
  'vault.answerRequest': { id: 'x', decision: 'denied' },
  'vault.listAccess': undefined,
  'vault.giveAccess': { how: 'session', entry: 'x', agent: 'x' },
  'vault.revokeAccess': { id: 'x' },
  'vault.listUses': undefined,
  'vault.readLog': {},
  'vault.checkLog': undefined,
  'vault.listSystem': undefined,
  'vault.moveIn': { kind: 'model-keys' },
  'vault.removeSystem': { id: 'model:m1' },
};
const MODEL: CustomModel = { id: 'm1', name: 'Work gateway', provider: 'compatible-api', baseUrl: 'https://llm.example.invalid/v1', model: 'm', hasKey: true, extraEnv: {} };


it('every vault.* command has an input here', () => {
  expect(Object.keys(INPUTS).sort()).toEqual(Object.keys(Commands).filter((c) => c.startsWith('vault.') && c !== 'vault.status').sort());
});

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
    expect(await ok(t.run('vault.unlock', { passphrase: PASS }))).toMatchObject({ state: 'unlocked', agents: { carryOn: 0, needAnswer: 0 } });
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

  it('remove a locked Vault for the typed word, and nothing for another', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    expect(await t.run('vault.remove', { confirm: 'remove' })).toMatchObject({ ok: false, error: { code: 'unlocked' } });
    await ok(t.run('vault.lock'));
    for (const input of [undefined, {}, { confirm: 'yes' }]) expect(await t.run('vault.remove', input)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await t.run('vault.remove', { confirm: 'remove' }, ORCHESTRATOR_SENDER)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(t.vault.status().state).toBe('locked');
    expect(await ok(t.run('vault.remove', { confirm: 'remove' }))).toMatchObject({ status: { state: 'none' }, copy: expect.stringContaining('removed-vault') });
    expect(await t.run('vault.unlock', { passphrase: PASS })).toMatchObject({ ok: false, error: { code: 'none' } });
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
});

describe('on a server', () => {
  const tab: InvokeMeta = { senderId: 1, frameUrl: 'oide-web:', tab: 'tab-aaaaaaaa', secure: true };
  const plain = { ...tab, secure: false };

  it('every command but the status is refused over plain HTTP, and the status says why', async () => {
    const t = setup({ web: true });
    await ok(t.run('vault.create', { passphrase: PASS }, tab));
    expect(await ok(t.run('vault.status', undefined, tab))).not.toHaveProperty('refused');
    expect(await ok(t.run('vault.status', undefined, plain))).toMatchObject({ state: 'unlocked', refused: 'insecure' });
    for (const [command, input] of Object.entries(INPUTS)) {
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

const pasted = generateSshKey();
/** One of each kind, with a value nothing else holds. */
const VALUES: VaultValue[] = [
  { kind: 'token', token: 'MARKER-token' },
  { kind: 'login', username: 'MARKER-user', password: 'MARKER-password' },
  { kind: 'ssh-key', privateKey: pasted.privateKeyText },
  { kind: 'file', content: '{"private":"MARKER-file"}\n' },
];
const placesOf = (kind: string) => (kind === 'file' ? { commands: ['gcloud storage cp'] } : { hosts: ['a.example'] });

describe('the commands for entries', () => {
  it.each(VALUES)('add, read, edit, replace, reveal and remove a $kind', async (value) => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    const added = await ok<VaultEntrySummary>(t.run('vault.addEntry', { name: ' Mine ', ...placesOf(value.kind), value }));
    expect(added).toMatchObject({ kind: value.kind, name: 'Mine', note: '', hosts: [], commands: [], ...placesOf(value.kind) });
    const { id } = added;
    expect(await ok(t.run('vault.listEntries'))).toEqual({ entries: [added], damaged: [] });
    expect(await ok(t.run('vault.readEntry', { id }))).toEqual(added);
    expect(await ok(t.run('vault.editEntry', { id, note: 'For tests' }))).toMatchObject({ name: 'Mine', note: 'For tests' });
    expect(await ok(t.run('vault.reveal', { id, how: 'show', passphrase: PASS }))).toEqual(value);
    expect(await ok(t.run('vault.replaceValue', { id, value }))).toMatchObject({ id, note: 'For tests' });
    expect(await ok(t.run('vault.removeEntry', { id }))).toEqual({ ok: true });
    expect(await t.run('vault.readEntry', { id })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(t.entryEvents).toEqual([{ id }, { id }, { id }, { id }]);
  });

  it('refuse more than 64 KB, and an entry without a host or command', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    const file = (content: string) => ({ name: 'Big', commands: ['x'], value: { kind: 'file', content } });
    const most = 'é'.repeat(VAULT_ENTRY_LIMITS.valueBytes / 2);
    await ok(t.run('vault.addEntry', file(most)));
    expect(await t.run('vault.addEntry', file(`${most}x`))).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('At most 64 KB.') } });
    for (const value of VALUES) expect(await t.run('vault.addEntry', { name: 'x', value }), value.kind).toMatchObject({ ok: false, error: { code: 'no_place' } });
    expect(await t.run('vault.makeSshKey', { name: 'x', hosts: [] })).toMatchObject({ ok: false, error: { code: 'no_place' } });
  });
});

describe('the commands for access', () => {
  it('list and answer a request, give access, list it and revoke it, and tell the windows', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    const { id: entry } = await ok<VaultEntrySummary>(t.run('vault.addEntry', { name: 'Mine', hosts: ['a.example'], value: VALUES[0] }));
    const ask = () => t.vaultAccess.request({ agent: 'agt-1', entry, use: { host: 'a.example' }, reason: 'For a test' });
    ask();
    const [request] = await ok<Array<{ id: string }>>(t.run('vault.listRequests'));
    expect(await t.run('vault.answerRequest', { id: request!.id, decision: 'always', to: { kind: 'project' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await ok(t.run('vault.answerRequest', { id: request!.id, decision: 'always', to: { kind: 'project' }, passphrase: PASS }))).toEqual({ request, decision: 'always' });
    expect(ask().state).toBe('allowed');
    const given = await ok<{ id: string }>(t.run('vault.giveAccess', { how: 'session', entry, agent: 'agt-1' }));
    const { access } = await ok<{ access: Array<{ id: string }> }>(t.run('vault.listAccess'));
    expect(access).toMatchObject([{ how: 'always', holder: { kind: 'project', id: 'p1', unattended: false } }, given]);
    for (const { id } of access) expect(await ok(t.run('vault.revokeAccess', { id }))).toEqual({ closed: 0 });
    expect(ask().state).toBe('waiting');
    expect(new Set(t.accessEvents.map((e) => JSON.stringify(e)))).toEqual(new Set([JSON.stringify({ entry })]));
  });
});

describe('the value of an entry', () => {
  it('is in no answer but the one to reveal, and in no event, log or error, also when a command fails', async () => {
    const t = setup();
    const answers: unknown[] = [];
    const run = async (command: string, input: unknown, works: boolean) => {
      const r = await t.run(command, input);
      expect(r.ok, `${command} ${JSON.stringify(r)}`).toBe(works);
      answers.push(r);
      if (!r.ok) t.crashes.record('unhandled-rejection', { error: new Error(r.error.message), reason: r.error.message });
      return r.ok ? (r.value as VaultEntrySummary) : undefined;
    };
    await ok(t.run('vault.create', { passphrase: PASS }));
    const ids: string[] = [];
    const secrets = ['MARKER'];
    /** Any line of a private key is one: its first is the same in every key. */
    const keyLines = (text: string) => text.split('\n').slice(2, -2);
    secrets.push(...keyLines(pasted.privateKeyText));

    for (const value of VALUES) {
      const { id } = (await run('vault.addEntry', { name: 'Mine', ...placesOf(value.kind), value }, true))!;
      ids.push(id);
      await run('vault.replaceValue', { id, value }, true);
      // Of another kind, and one the schema does not take.
      await run('vault.replaceValue', { id, value: VALUES[(VALUES.indexOf(value) + 1) % VALUES.length] }, false);
      await run('vault.replaceValue', { id, value: { ...value, kind: 'MARKER' } }, false);
      await run('vault.addEntry', { name: 'Mine', value }, false);
      await run('vault.addEntry', { name: 'Mine', ...placesOf(value.kind), value: Object.values(value) }, false);
      await run('vault.editEntry', { id, name: 'Renamed' }, true);
    }
    const made = (await run('vault.makeSshKey', { name: 'Made', hosts: ['github.com'] }, true))!;
    ids.push(made.id);
    expect((await run('vault.replaceSshKey', { id: made.id }, true))!.publicKey).not.toBe(made.publicKey);
    await run('vault.replaceSshKey', { id: ids[0] }, false);
    await run('vault.clearCopied', { text: 'MARKER' }, true);
    // A value pasted in the wrong field.
    await run('vault.editEntry', { id: ids[0], hosts: ['MARKER/token'] }, false);
    await run('vault.editEntry', { id: ids[0], commands: ['MARKER;'] }, false);
    await run('vault.addEntry', { name: 'x', hosts: ['a.example'], value: { kind: 'ssh-key', privateKey: '-----BEGIN PRIVATE KEY-----\nMARKER\n-----END PRIVATE KEY-----' } }, false);
    await run('vault.addEntry', { name: 'x', hosts: ['a.example'], value: { kind: 'token', token: `sk-ant-${'oat01'}-MARKER` } }, false);
    await run('vault.addEntry', { name: 'x', commands: ['x'], value: { kind: 'file', content: 'MARKER'.repeat(20_000) } }, false);
    await run('vault.reveal', { id: ids[0], how: 'show', passphrase: WRONG }, false);
    await run('vault.reveal', { id: ids[0], how: 'MARKER', passphrase: PASS }, false);
    await run('vault.listEntries', undefined, true);

    for (const [i, id] of ids.entries()) {
      for (const how of ['show', 'copy']) {
        const value = await ok<VaultValue>(t.run('vault.reveal', { id, how, passphrase: PASS }));
        if (i < VALUES.length) expect(value).toEqual(VALUES[i]);
        else secrets.push(...keyLines((value as Extract<VaultValue, { kind: 'ssh-key' }>).privateKey));
      }
      await run('vault.readEntry', { id }, true);
    }
    const log = t.store.log.list({ limit: 200 });
    for (const id of ids) await run('vault.removeEntry', { id }, true);
    // An error of the database.
    t.d.db.exec('DROP TABLE vault_entries');
    await run('vault.addEntry', { name: 'x', hosts: ['a.example'], value: VALUES[0] }, false);
    await run('vault.replaceValue', { id: ids[0], value: VALUES[0] }, false);

    const files = t.files();
    expect(files.join('\n')).toMatch(/\[ipc\] vault\.addEntry → ERR_SQLITE_ERROR/);
    // Two lines of the pasted key and of the made one at the least.
    expect(secrets.length).toBeGreaterThan(4);
    for (const text of [...files, ...[answers, t.told, t.entryEvents, t.failures, log].map((x) => JSON.stringify(x))]) {
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
  });
});

describe('the audit log', () => {
  const read = (t: ReturnType<typeof setup>, query: object = {}) => ok<VaultLogRead>(t.run('vault.readLog', query));
  const use = (t: ReturnType<typeof setup>, entry: string) => {
    const r = t.vaultAccess.request({ agent: 'agt-1', entry, use: { host: 'a.example' }, reason: 'To test' });
    if (r.state === 'allowed') r.done({ ok: true, code: 200 });
    return r;
  };

  it('gives what the person did and what agents asked and used, by page and filter, also of a removed entry', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    const add = (name: string) => ok<VaultEntrySummary>(t.run('vault.addEntry', { name, hosts: ['a.example'], value: { kind: 'token', token: 'x' } }));
    const [kept, gone] = [await add('Kept'), await add('Gone')];
    const asked = use(t, gone.id);
    await ok(t.run('vault.answerRequest', { id: asked.state === 'waiting' ? asked.request : '', decision: 'once' }));
    use(t, gone.id);
    await ok(t.run('vault.removeEntry', { id: gone.id }));

    const all = await read(t);
    const kinds = all.rows.map(({ event: e }) => (e.kind === 'access' ? `${e.decision ?? 'asked'}${e.result ? ` ${e.result.code}` : ''}` : e.action));
    expect(kinds).toEqual(['remove', 'once 200', 'once', 'once', 'asked', 'add', 'add', 'create']);
    expect(all).toMatchObject({ existing: ['agt-1'], agents: [{ id: 'agt-1', name: 'Agent' }], projects: [{ id: 'p1', name: 'Project' }] });
    expect(all).not.toHaveProperty('next');
    expect((await read(t, { entryId: gone.id })).rows).toHaveLength(6);
    expect((await read(t, { entryId: kept.id })).rows).toHaveLength(1);
    expect((await read(t, { agentId: 'agt-1', projectId: 'p1' })).rows).toHaveLength(4);
    expect((await read(t, { projectId: 'p2' })).rows).toEqual([]);
    const first = await read(t, { limit: 5 });
    expect((await read(t, { limit: 5, before: first.next })).rows).toEqual(all.rows.slice(5));
    expect(await t.run('vault.readLog', { limit: 1000 })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await ok(t.run('vault.checkLog'))).toEqual({ problems: [] });
  });

  it('5,000 rows come a page at a time', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    t.d.transaction(() => {
      for (let i = 0; i < 4999; i++) t.store.log.append({ kind: 'person', action: 'lock' });
    });
    const first = await read(t, { limit: 100 });
    expect([first.rows.length, first.rows[0]!.seq, first.next]).toEqual([100, 5000, 4901]);
    const second = await read(t, { limit: 100, before: first.next });
    expect([second.rows.length, second.rows[0]!.seq]).toEqual([100, 4900]);
  });

  it('says between which times a row was changed or removed', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    for (const name of ['One', 'Two', 'Three']) await ok(t.run('vault.addEntry', { name, hosts: ['a.example'], value: { kind: 'token', token: 'x' } }));
    const { rows } = await read(t);
    t.d.db.prepare('DELETE FROM vault_log WHERE seq = ?').run(rows[1]!.seq);
    expect(await ok(t.run('vault.checkLog'))).toEqual({ problems: [{ from: rows[2]!.at, to: rows[0]!.at }] });
    // What is left can still be read.
    expect((await read(t)).rows).toHaveLength(3);
  });

  it('is refused while the Vault is locked', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    await ok(t.run('vault.lock'));
    for (const command of ['vault.readLog', 'vault.checkLog']) expect(await t.run(command, INPUTS[command])).toMatchObject({ ok: false, error: { code: 'locked' } });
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

describe('changing entries on a server', () => {
  const tab: InvokeMeta = { senderId: 1, frameUrl: 'oide-web:', secure: true, tab: 'tab-aaaaaaaa' };

  it("needs the tab's proof, or the passphrase with the edit itself; while locked it says that", async () => {
    const t = setup({ web: true });
    await ok(t.run('vault.create', { passphrase: PASS }, tab));
    const add = (meta: InvokeMeta) => t.run('vault.addEntry', { name: 'x', hosts: ['a.example'], value: { kind: 'token', token: 'x' } }, meta);
    expect(await add(tab)).toMatchObject({ ok: false, error: { code: 'needs_proof' } });
    const { proof } = await ok<{ proof: string }>(t.run('vault.confirmTab', { passphrase: PASS }, tab));
    const { id } = await ok<VaultEntrySummary>(add({ ...tab, vaultProof: proof }));
    expect(await t.run('vault.editEntry', { id, name: 'y' }, tab)).toMatchObject({ ok: false, error: { code: 'needs_proof' } });
    expect(await t.run('vault.editEntry', { id, name: 'y', hosts: ['b.example'], passphrase: PASS }, tab)).toMatchObject({ ok: true, value: { name: 'y', hosts: ['b.example'] } });
    await ok(t.run('vault.lock', undefined, tab));
    expect(await add({ ...tab, vaultProof: proof })).toMatchObject({ ok: false, error: { code: 'locked' } });
  });

  it('the desktop asks for nothing more', async () => {
    const t = setup();
    await ok(t.run('vault.create', { passphrase: PASS }));
    await ok(t.run('vault.addEntry', { name: 'x', hosts: ['a.example'], value: { kind: 'token', token: 'x' } }));
  });
});

describe('what oIDE keeps for itself', () => {
  it('moves the model keys after a yes, lists them without a value, and removes one', async () => {
    const t = setup();
    await t.run('vault.create', { passphrase: PASS });
    t.modelKeys.save(MODEL, 'key-of-the-gateway');
    expect(await t.run('vault.listSystem')).toEqual({ ok: true, value: { entries: [], damaged: [], movable: [{ kind: 'model-keys', names: ['Work gateway'] }] } });
    expect(await t.run('vault.moveIn', { kind: 'model-keys' })).toEqual({ ok: true, value: { moved: 1 } });
    const list = await t.run('vault.listSystem');
    expect(list).toMatchObject({ ok: true, value: { entries: [{ id: 'model:m1', kind: 'model-keys', name: 'Work gateway' }], movable: [] } });
    expect(JSON.stringify(list)).not.toContain('key-of-the-gateway');
    expect(await t.run('vault.readLog', { entryId: 'model:m1' })).toMatchObject({ ok: true, value: { rows: [{ event: { kind: 'system', action: 'added' } }] } });
    expect(await t.run('vault.removeSystem', { id: 'model:m1' })).toEqual({ ok: true, value: { ok: true } });
    expect(t.modelKeys.has(MODEL)).toBe(false);
    expect(await t.run('vault.removeSystem', { id: 'model:m1' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('moves nothing while the vault is locked', async () => {
    const t = setup();
    await t.run('vault.create', { passphrase: PASS });
    t.modelKeys.save(MODEL, 'key-of-the-gateway');
    await t.run('vault.lock');
    expect(await t.run('vault.moveIn', { kind: 'model-keys' })).toMatchObject({ ok: false, error: { code: 'locked' } });
    expect(t.modelKeys.use(MODEL)).toBe('key-of-the-gateway');
  });
});
