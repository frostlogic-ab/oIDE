import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VaultAddEntryInput, VaultValue } from '@oide/protocol';
import { openDatabase, VAULT_VALUE_MAX_BYTES, VaultStore, type Database } from '@oide/store';
import { ORCHESTRATOR_SENDER, type InvokeMeta } from '../../ipc/router.js';
import { VaultEntries } from './entries.js';
import { VaultPerson } from './person.js';
import { allowsCommand, allowsHost, readCommand, readHost } from './places.js';
import { generateSshKey, readSshPrivateKey } from './ssh/keys.js';
import { VaultService } from './vault.js';

const PASS = 'correct horse battery staple';
const WRONG = 'not the passphrase';
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };

const open: Database[] = [];
afterEach(() => {
  for (const d of open.splice(0)) d.close();
});

async function setup() {
  const d = openDatabase(':memory:');
  open.push(d);
  const store = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const vault = new VaultService({ store, enabled: true, changed: () => {}, log: { warn: vi.fn() } });
  await vault.create(PASS);
  const changed: string[] = [];
  const entries = new VaultEntries({ store, vault, person: new VaultPerson({ vault, web: false }), changed: (id) => void changed.push(id) });
  /** The log's rows about entries, oldest first. */
  const logged = () =>
    store.log
      .list({ limit: 200 })
      .rows.map((r) => r.event)
      .filter((e) => 'entry' in e)
      .reverse();
  return { d, store, vault, entries, changed, logged };
}

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as { code: string }).code;
  }
  return 'nothing was thrown';
};
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });

const pasted = generateSshKey();
const input = (value: VaultValue, over: Partial<VaultAddEntryInput> = {}): VaultAddEntryInput => ({
  name: 'Mine',
  note: 'For the tests',
  hosts: value.kind === 'file' ? [] : ['github.com'],
  commands: value.kind === 'file' ? ['gcloud storage cp'] : [],
  value,
  ...over,
});
const token = (over: Partial<VaultAddEntryInput> = {}) => input({ kind: 'token', token: 'the-value' }, over);
const VALUES: VaultValue[] = [
  { kind: 'token', token: 'the-value' },
  { kind: 'login', username: 'smoke', password: ' with spaces ' },
  { kind: 'ssh-key', privateKey: pasted.privateKeyText },
  { kind: 'file', content: '{"a":1}\n' },
];

describe('entries', () => {
  it.each(VALUES)('keeps a $kind, gives its value only to reveal, replaces and removes it, and logs each step', async (value) => {
    const { entries, changed, logged } = await setup();
    const added = entries.add(input(value));
    const { id } = added;
    expect(Object.keys(added).sort()).toEqual(
      ['id', 'kind', 'name', 'note', 'hosts', 'commands', 'createdAt', 'updatedAt', ...(value.kind === 'ssh-key' ? ['publicKey'] : [])].sort(),
    );
    expect(entries.list().entries).toEqual([added]);
    expect(entries.read(id)).toEqual(added);
    expect(await entries.reveal({ id, how: 'show', passphrase: PASS }, desktop)).toEqual(value);
    expect(await entries.reveal({ id, how: 'copy', passphrase: PASS }, desktop)).toEqual(value);
    expect(entries.replaceValue({ id, value })).toMatchObject({ id, hosts: added.hosts, commands: added.commands });
    entries.remove(id);
    expect(codeOf(() => entries.read(id))).toBe('not_found');
    expect(codeOf(() => entries.remove(id))).toBe('not_found');
    expect(changed).toEqual([id, id, id]);
    const entry = { id, name: 'Mine' };
    expect(logged()).toEqual(['add', 'show', 'copy', 'replace', 'remove'].map((action) => ({ kind: 'person', action, entry })));
  });

  it('takes 64 KB and not one byte more', async () => {
    const { entries, changed } = await setup();
    const file = (content: string) => input({ kind: 'file', content });
    const most = 'é'.repeat(VAULT_VALUE_MAX_BYTES / 2);
    const { id } = entries.add(file(most));
    expect(await entries.reveal({ id, how: 'show', passphrase: PASS }, desktop)).toEqual({ kind: 'file', content: most });
    expect(codeOf(() => entries.add(file(`${most}x`)))).toBe('invalid');
    expect(codeOf(() => entries.replaceValue({ id, value: { kind: 'file', content: `${most}x` } }))).toBe('invalid');
    expect(changed).toEqual([id]);
  });

  it.each(VALUES)('refuses a $kind without a host or command, also by an edit', async (value) => {
    const { entries, store } = await setup();
    expect(codeOf(() => entries.add(input(value, { hosts: [], commands: [] })))).toBe('no_place');
    expect(store.listEntries().entries).toEqual([]);
    const { id } = entries.add(input(value));
    await refused(entries.edit({ id, hosts: [], commands: [] }, desktop), 'no_place');
  });

  it('takes hosts for an SSH key, commands for a file, and either or both for the rest', async () => {
    const { entries } = await setup();
    const both = { hosts: ['github.com'], commands: ['npm publish'] };
    const codes = VALUES.map((v) => [v.kind, codeOf(() => entries.add(input(v, both)))]);
    expect(codes).toEqual([['token', 'nothing was thrown'], ['login', 'nothing was thrown'], ['ssh-key', 'wrong_kind'], ['file', 'wrong_kind']]);
    expect(entries.add(token({ hosts: [], commands: ['npm publish'] })).commands).toEqual(['npm publish']);
  });

  it('refuses a new value of another kind', async () => {
    const { entries } = await setup();
    const { id } = entries.add(token());
    expect(codeOf(() => entries.replaceValue({ id, value: VALUES[3]! }))).toBe('wrong_kind');
    expect(await entries.reveal({ id, how: 'show', passphrase: PASS }, desktop)).toEqual(VALUES[0]);
  });

  it('makes a new SSH key for the same entry, and gives only its public half', async () => {
    const { entries, logged } = await setup();
    const made = entries.makeSshKey({ name: 'Mine', note: 'N', hosts: ['github.com'] });
    const next = entries.replaceSshKey(made.id);
    expect(next).toMatchObject({ id: made.id, name: 'Mine', note: 'N', hosts: ['github.com'], publicKey: expect.stringMatching(/^ssh-ed25519 /) });
    expect(next.publicKey).not.toBe(made.publicKey);
    expect(JSON.stringify(next)).not.toContain('PRIVATE');
    expect(logged().at(-1)).toMatchObject({ action: 'replace', entry: { id: made.id } });
    expect(codeOf(() => entries.replaceSshKey(entries.add(token()).id))).toBe('wrong_kind');
  });

  it('are out of reach while the Vault is locked', async () => {
    const { entries, vault } = await setup();
    const { id } = entries.add(token());
    vault.lock();
    for (const fn of [() => entries.list(), () => entries.read(id), () => entries.add(token()), () => entries.replaceValue({ id, value: VALUES[0]! }), () => entries.remove(id)]) {
      expect(codeOf(fn)).toBe('locked');
    }
    await refused(entries.edit({ id, name: 'x' }, desktop), 'locked');
    await refused(entries.reveal({ id, how: 'show', passphrase: PASS }, desktop), 'locked');
  });

  it('removes a damaged one, without a name in the log', async () => {
    const { d, entries, logged } = await setup();
    const { id } = entries.add(token());
    d.db.prepare('UPDATE vault_entries SET data = ?').run(Buffer.from('damaged'));
    expect(entries.list()).toEqual({ entries: [], damaged: [id] });
    entries.remove(id);
    expect(entries.list()).toEqual({ entries: [], damaged: [] });
    expect(logged().at(-1)).toEqual({ kind: 'person', action: 'remove', entry: { id } });
  });

  it('changes nothing and gives no value when the log cannot be written', async () => {
    const { store, entries, changed } = await setup();
    const { id } = entries.add(token());
    vi.spyOn(store.log, 'append').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => entries.add(token())).toThrow('disk full');
    expect(() => entries.replaceValue({ id, value: { kind: 'token', token: 'other' } })).toThrow('disk full');
    expect(() => entries.remove(id)).toThrow('disk full');
    await expect(entries.edit({ id, name: 'Other' }, desktop)).rejects.toThrow('disk full');
    await expect(entries.reveal({ id, how: 'show', passphrase: PASS }, desktop)).rejects.toThrow('disk full');
    expect(store.listEntries().entries).toHaveLength(1);
    expect(store.readEntry(id)).toMatchObject({ name: 'Mine', secret: { value: 'the-value' } });
    expect(changed).toEqual([id]);
  });
});

describe('the passphrase', () => {
  it('is needed to add a host or a command, not to take one away', async () => {
    const { entries, logged } = await setup();
    const { id } = entries.add(token({ hosts: ['github.com', 'api.github.com'], commands: ['npm publish'] }));
    await refused(entries.edit({ id, hosts: ['github.com', 'api.github.com', 'evil.example'] }, desktop), 'needs_passphrase');
    await refused(entries.edit({ id, commands: ['npm'] }, desktop), 'needs_passphrase');
    // One for another is an addition too, and so is another port.
    await refused(entries.edit({ id, hosts: ['evil.example'] }, desktop), 'needs_passphrase');
    await refused(entries.edit({ id, hosts: ['github.com:8443'] }, desktop), 'needs_passphrase');
    await refused(entries.edit({ id, hosts: ['evil.example'], passphrase: WRONG }, desktop), 'wrong_passphrase');
    expect(entries.read(id)).toMatchObject({ hosts: ['github.com', 'api.github.com'], commands: ['npm publish'] });

    expect(await entries.edit({ id, hosts: ['github.com'] }, desktop)).toMatchObject({ hosts: ['github.com'], commands: ['npm publish'] });
    expect(await entries.edit({ id, commands: [] }, desktop)).toMatchObject({ commands: [] });
    expect(await entries.edit({ id, hosts: ['ghe.example'], commands: ['gh'], passphrase: PASS }, desktop)).toMatchObject({ hosts: ['ghe.example'], commands: ['gh'] });
    expect(logged().flatMap((e) => ('changed' in e ? [e.changed] : []))).toEqual([['hosts-removed'], ['commands-removed'], ['hosts-added', 'hosts-removed', 'commands-added']]);
  });

  it('is not needed for a name, a note or the same hosts written another way, and an edit that changes nothing is no row', async () => {
    const { entries, logged, changed } = await setup();
    const { id } = entries.add(token());
    expect(await entries.edit({ id, name: 'Other', note: '' }, desktop)).toMatchObject({ name: 'Other', note: '' });
    await entries.edit({ id, name: 'Other', hosts: ['GitHub.com:443', 'github.com.'] }, desktop);
    expect(changed).toEqual([id, id]);
    expect(logged().slice(1)).toEqual([{ kind: 'person', action: 'edit', entry: { id, name: 'Other' }, changed: ['name', 'note'] }]);
    expect(JSON.stringify(logged())).not.toContain('For the tests');
  });

  it('is needed each time a value is shown or copied, and wrong ones make it wait', async () => {
    const { entries, logged } = await setup();
    const { id } = entries.add(token());
    await entries.reveal({ id, how: 'show', passphrase: PASS }, desktop);
    for (let i = 0; i < 3; i++) await refused(entries.reveal({ id, how: 'show', passphrase: WRONG }, desktop), 'wrong_passphrase');
    await refused(entries.reveal({ id, how: 'copy', passphrase: PASS }, desktop), 'wait');
    expect(logged().map((e) => 'action' in e && e.action)).toEqual(['add', 'show']);
  });
});

it('the orchestrator gets no value and adds no host, even with the passphrase', async () => {
  const { entries, logged } = await setup();
  const { id } = entries.add(token());
  await refused(entries.reveal({ id, how: 'show', passphrase: PASS }, ORCHESTRATOR_SENDER), 'forbidden');
  await refused(entries.edit({ id, hosts: ['evil.example'], passphrase: PASS }, ORCHESTRATOR_SENDER), 'forbidden');
  expect(logged()).toHaveLength(1);
});

describe('SSH keys', () => {
  it('made by oIDE: the answer holds the public half only, and the key signs', async () => {
    const { entries, store, logged } = await setup();
    const made = entries.makeSshKey({ name: 'Deploy key', note: '', hosts: ['github.com'] });
    expect(made).toMatchObject({ kind: 'ssh-key', hosts: ['github.com'], publicKey: expect.stringMatching(/^ssh-ed25519 \S+ oide-vault$/) });
    const { secret } = store.readEntry(made.id);
    const { privateKey } = secret as { privateKey: string };
    expect(readSshPrivateKey(privateKey).publicLine).toBe(made.publicKey);
    expect(JSON.stringify(made)).not.toContain('PRIVATE');
    expect(logged()).toEqual([{ kind: 'person', action: 'add', entry: { id: made.id, name: 'Deploy key' } }]);
    expect(codeOf(() => entries.makeSshKey({ name: 'x', note: '', hosts: [] }))).toBe('no_place');
  });

  it('pasted: get their public half, also a new one, and say what is wrong with a bad paste', async () => {
    const { entries } = await setup();
    const { id, publicKey } = entries.add(input(VALUES[2]!));
    expect(publicKey).toBe(pasted.key.publicLine);
    const next = generateSshKey();
    expect(entries.replaceValue({ id, value: { kind: 'ssh-key', privateKey: next.privateKeyText } }).publicKey).toBe(next.key.publicLine);
    const small = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const bad = { public_key: next.key.publicLine, not_a_key: 'hello', rsa_too_small: small };
    for (const [code, privateKey] of Object.entries(bad)) expect(codeOf(() => entries.add(input({ kind: 'ssh-key', privateKey })))).toBe(code);
  });
});

describe('Claude sign-in credentials', () => {
  // Made up. Built from parts, so no scan for real tokens stops at this file.
  const claude = (kind: string) => `sk-ant-${kind}-${'Ab1_'.repeat(20)}`;
  const signIn = (tokens: { accessToken: string; refreshToken: string }) => ({ ...tokens, expiresAt: 1, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' });

  it('are refused with the reason: the tokens, wherever they are typed', async () => {
    const { entries, store } = await setup();
    const { id } = entries.add(token());
    for (const kind of ['oat01', 'ort01', 'sid01']) {
      const t = claude(kind);
      for (const text of [t, `export TOKEN="${t}"`, `${t.slice(0, 9)}\n  ${t.slice(9)}`]) {
        expect(() => entries.add(input({ kind: 'token', token: text }))).toThrow(/This is a Claude sign-in, which oIDE never stores/);
        expect(codeOf(() => entries.add(input({ kind: 'file', content: text })))).toBe('claude_sign_in');
        expect(codeOf(() => entries.add(input({ kind: 'login', username: 'x', password: text })))).toBe('claude_sign_in');
        expect(codeOf(() => entries.add(token({ note: text })))).toBe('claude_sign_in');
        expect(codeOf(() => entries.replaceValue({ id, value: { kind: 'token', token: text } }))).toBe('claude_sign_in');
        await refused(entries.edit({ id, note: text }, desktop), 'claude_sign_in');
      }
    }
    expect(store.listEntries().entries).toHaveLength(1);
  });

  it('are refused as JSON, also when the tokens in it look different', async () => {
    const { entries } = await setup();
    const block = signIn({ accessToken: 'new-kind-1', refreshToken: 'new-kind-2' });
    const inside = { anyName: block };
    for (const text of [JSON.stringify(block), JSON.stringify(inside, null, 2), JSON.stringify(JSON.stringify(inside)), JSON.stringify(inside).slice(1, -1)]) {
      expect(codeOf(() => entries.add(input({ kind: 'file', content: text })))).toBe('claude_sign_in');
      expect(codeOf(() => entries.add(input({ kind: 'token', token: text })))).toBe('claude_sign_in');
    }
  });

  it('are not mixed up with an API key or the sign-in of another service', async () => {
    const { entries } = await setup();
    for (const t of [claude('api03'), claude('admin01')]) entries.add(input({ kind: 'token', token: t }));
    entries.add(input({ kind: 'file', content: JSON.stringify({ accessToken: 'a', refreshToken: 'b', scopes: ['user:email'] }) }));
    expect(entries.list().entries).toHaveLength(3);
  });
});

describe('hosts', () => {
  it('are saved once, in lower case and ASCII, without the usual port', async () => {
    const { entries } = await setup();
    const hosts = [' GitHub.com', 'github.com:443', 'github.com.', 'github.com:22', 'bücher.example', 'localhost:3000', '10.0.0.5:8443'];
    expect(entries.add(token({ hosts })).hosts).toEqual(['github.com', 'github.com:22', 'xn--bcher-kva.example', 'localhost:3000', '10.0.0.5:8443']);
    // The usual port of an SSH key is another one.
    expect(entries.add(input(VALUES[2]!, { hosts: ['github.com:22', 'github.com:443'] })).hosts).toEqual(['github.com', 'github.com:443']);
  });

  it.each([
    ...['*.github.com', '*', '.github.com', 'github', 'github..com', 'https://github.com', 'github.com/oide', 'git@github.com', 'git@github.com:oide/oide.git', 'user:pw@a.example'],
    ...['github.com:', 'github.com:0', 'github.com:65536', 'github.com:ssh', 'a.example b.example', 'a.example,b.example', '-a.example', 'a%2eexample.com', '[::1]', '0x7f.1', '2130706433', '1.2.3', ' '],
  ])('refuses "%s"', async (host) => {
    const { entries } = await setup();
    expect(codeOf(() => entries.add(token({ hosts: ['github.com', host] })))).toBe('invalid_host');
  });

  it('match the very same host and port only', () => {
    const at = (hosts: string[], host: string, kind: 'token' | 'ssh-key' = 'token') => allowsHost({ kind, hosts }, host);
    for (const same of ['github.com', 'GITHUB.COM', 'github.com:443', 'github.com.']) expect(at(['github.com'], same), same).toBe(true);
    for (const other of ['github.com.evil.example', 'evil-github.com', 'github.com:8443', 'github.com:22', 'api.github.com', 'com', 'gіthub.com', 'github.com@evil.example', 'github.com/', '']) {
      expect(at(['github.com'], other), other).toBe(false);
    }
    expect(at(['github.com:8443'], 'github.com')).toBe(false);
    expect(at(['github.com:8443'], 'github.com:8443')).toBe(true);
    expect([at(['github.com'], 'github.com:22', 'ssh-key'), at(['github.com'], 'github.com:443', 'ssh-key')]).toEqual([true, false]);
    expect(at([], 'github.com')).toBe(false);
    expect(readHost('BÜCHER.example', 'token')).toBe(readHost('xn--bcher-kva.example', 'token'));
  });
});

describe('commands', () => {
  it('are a program and its first words, saved with one space between them', async () => {
    const { entries } = await setup();
    expect(entries.add(token({ hosts: [], commands: ['  npm   publish ', 'npm publish', 'gh'] })).commands).toEqual(['npm publish', 'gh']);
    for (const bad of [' ', 'npm publish; env', 'npm publish && env', 'npm *', 'npm "publish"', 'echo $TOKEN', 'npm\npublish', 'TOKEN=1 npm', '--access', 'npm\u200b publish', '`env`']) {
      expect(readCommand(bad), bad).toBeUndefined();
    }
    expect(codeOf(() => entries.add(token({ commands: ['npm publish', 'npm *'] })))).toBe('invalid_command');
  });

  it('match whole words from the start', () => {
    const may = (command: string, commands = ['npm publish']) => allowsCommand({ commands }, command);
    for (const yes of ['npm publish', 'npm publish --access public', ' npm  publish --tag "next one"']) expect(may(yes), yes).toBe(true);
    for (const no of ['npm publish-all', 'npm', 'npm run publish', 'npx npm publish', 'NPM publish', 'A=1 npm publish', '']) expect(may(no), no).toBe(false);
    expect(may('npm publish', [])).toBe(false);
  });

  it('never match a line that could run something else too', () => {
    for (const sign of ['; env', '&& env', '| env', '& env', '\nenv', '$(env)', '`env`', '> /tmp/x', '<(env)']) {
      expect(allowsCommand({ commands: ['npm publish'] }, `npm publish ${sign}`), sign).toBe(false);
    }
  });
});
