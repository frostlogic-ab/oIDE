import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findHostKeys, readKnownHosts } from './host-keys.js';
import { generateSshKey } from './keys.js';
import { whyNotSsh } from './openssh.js';

const dir = mkdtempSync(join(tmpdir(), 'oide-hosts-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const [one, two] = [generateSshKey().key, generateSshKey().key];
const line = (names: string, key = one) => `${names} ${key.type} ${key.blob.toString('base64')} a comment`;
const hashed = (name: string) => `|1|${Buffer.from('salt').toString('base64')}|${createHmac('sha1', 'salt').update(name).digest('base64')}`;
const found = (text: string, host = 'github.com') => readKnownHosts(text, host).keys.map((k) => k.fingerprint);

describe('known_hosts', () => {
  it.each([
    ['a name', 'github.com', 'github.com', true],
    ['one of several names, in capitals', 'gitlab.com,GitHub.com,140.82.121.4', 'github.com', true],
    ['another name', 'github.com.evil.example', 'github.com', false],
    ['a hashed name', hashed('github.com'), 'github.com', true],
    ['another hashed name', hashed('gitlab.com'), 'github.com', false],
    ['a pattern', '*.example.com', 'git.example.com', true],
    ['a pattern with one character', 'git?.example.com', 'git1.example.com', true],
    ['a pattern that does not fit', '*.example.com', 'example.com', false],
    ['a name taken out of a pattern', '*.example.com,!git.example.com', 'git.example.com', false],
    ['a port', '[git.example.com]:2222', 'git.example.com:2222', true],
    ['a hashed name with a port', hashed('[git.example.com]:2222'), 'git.example.com:2222', true],
    ['the name without the port', 'git.example.com', 'git.example.com:2222', false],
    ['the port when none is asked for', '[git.example.com]:2222', 'git.example.com', false],
    ['many stars', `${'*a'.repeat(200)}b`, 'a'.repeat(250), false],
  ])('%s', (_what, names, host, yes) => {
    expect(found(line(names), host)).toEqual(yes ? [one.fingerprint] : []);
  });

  it('passes over comments, broken lines, other kinds of keys, and certificate authorities', () => {
    const text = ['', '# github.com ssh-ed25519 AAAA', 'github.com', 'github.com ssh-ed25519 !!!!', 'github.com ssh-dss AAAAB3NzaC1kc3M=', `@cert-authority ${line('github.com', two)}`, `github.com ssh-rsa ${two.blob.toString('base64')}`, line('github.com')];
    expect(found(text.join('\r\n'))).toEqual([one.fingerprint]);
  });
});

describe('the keys of a host', () => {
  const file = (name: string, ...lines: string[]) => {
    writeFileSync(join(dir, name), lines.join('\n'));
    return join(dir, name);
  };

  it('are those in known_hosts, else those the server gives', async () => {
    const files = [join(dir, 'missing'), file('user', line('github.com')), file('system', line('github.com'), line('github.com', two))];
    const scan = async () => [two];
    expect((await findHostKeys('github.com', { files, scan })).map((k) => [k.fingerprint, k.known])).toEqual([[one.fingerprint, true], [two.fingerprint, true]]);
    expect(await findHostKeys('gitlab.com', { files, scan })).toEqual([{ host: 'gitlab.com', type: 'ssh-ed25519', key: two.blob.toString('base64'), fingerprint: two.fingerprint, known: false }]);
  });

  it('are never one that known_hosts says is revoked', async () => {
    const files = [file('revoked', `@revoked ${line('*', two)}`)];
    expect(await findHostKeys('github.com', { files, scan: async () => [two] })).toEqual([]);
  });
});

it('says which OpenSSH is needed', () => {
  for (const good of ['OpenSSH_8.9p1 Ubuntu-3', 'OpenSSH_9.6p1, OpenSSL', 'OpenSSH_10.0p2', 'OpenSSH_for_Windows_9.5p1, LibreSSL']) expect(whyNotSsh(good)).toBeUndefined();
  expect(whyNotSsh('OpenSSH_for_Windows_8.6p1, LibreSSL 3.4.3')).toMatch(/OpenSSH 8\.9 or later.*has 8\.6\.$/);
  expect(whyNotSsh('')).toMatch(/OpenSSH 8\.9 or later.*found no OpenSSH/);
});
