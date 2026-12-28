import { generateKeyPairSync, verify, createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { generateSshKey, readSshPrivateKey, signSsh, SshKeyError } from './keys.js';
import { openssh, run } from './openssh.fixtures.js';
import { readHostKey, verifySshSignature } from './public-key.js';

const dir = mkdtempSync(join(tmpdir(), 'oide-keys-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const pkcs8 = { type: 'pkcs8', format: 'pem' } as const;
const spki = { type: 'spki', format: 'pem' } as const;
const ecPem = (namedCurve: string) => generateKeyPairSync('ec', { namedCurve, privateKeyEncoding: { type: 'sec1', format: 'pem' }, publicKeyEncoding: spki }).privateKey;
const rsaPem = (modulusLength: number) => generateKeyPairSync('rsa', { modulusLength, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: spki }).privateKey;
const edPem = () => generateKeyPairSync('ed25519', { privateKeyEncoding: pkcs8, publicKeyEncoding: spki }).privateKey;

function refusal(text: string): SshKeyError {
  try {
    readSshPrivateKey(text);
  } catch (e) {
    expect(e).toBeInstanceOf(SshKeyError);
    // Nothing of the paste, in the message or anywhere else on the error.
    const shown = inspect(e, { depth: 9, showHidden: true });
    for (const line of text.split('\n').filter((l) => l.length > 20 && !l.startsWith('-----'))) expect(shown).not.toContain(line);
    expect((e as Error).cause).toBeUndefined();
    return e as SshKeyError;
  }
  throw new Error('the key was accepted');
}

describe('SSH keys against the real ssh-keygen', () => {
  beforeEach((ctx) => ctx.skip(!openssh.keygen, 'OpenSSH (ssh-keygen) is not installed'));

  const kinds: Array<[name: string, args: string[], formats: string[]]> = [
    ['ed25519', ['-t', 'ed25519'], ['RFC4716']],
    ['ecdsa P-256', ['-t', 'ecdsa', '-b', '256'], ['RFC4716', 'PEM', 'PKCS8']],
    ['ecdsa P-384', ['-t', 'ecdsa', '-b', '384'], ['RFC4716', 'PEM', 'PKCS8']],
    ['ecdsa P-521', ['-t', 'ecdsa', '-b', '521'], ['RFC4716', 'PEM', 'PKCS8']],
    ['rsa 2048', ['-t', 'rsa', '-b', '2048'], ['RFC4716', 'PEM', 'PKCS8']],
    ['rsa 3072', ['-t', 'rsa', '-b', '3072'], ['RFC4716']],
  ];
  // ssh-keygen calls its own format RFC4716 when it writes a private key.
  const cases = kinds.flatMap(([name, args, formats]) => formats.map((format) => ({ name, args, format })));

  it.each(cases)('reads $name in $format and gives the public half ssh-keygen -y gives', async ({ name, args, format }) => {
    const file = join(dir, `${name}-${format}`.replace(/ /g, '-'));
    expect((await run(openssh.keygen!, [...args, '-m', format, '-N', '', '-C', 'somebody@somewhere', '-f', file])).code).toBe(0);
    const real = (await run(openssh.keygen!, ['-y', '-f', file])).stdout.trim().split(' ');
    const key = readSshPrivateKey(readFileSync(file, 'utf8'));
    expect(key.publicLine).toBe(`${real[0]} ${real[1]} oide-vault`);
    const shown = (await run(openssh.keygen!, ['-l', '-f', file])).stdout;
    expect(shown).toContain(`${key.bits} ${key.fingerprint} `);
  });

  it('writes a new key as a file that ssh-keygen -y reads', async () => {
    const { key, privateKeyText } = generateSshKey();
    const file = join(dir, 'generated');
    writeFileSync(file, privateKeyText, { mode: 0o600 });
    const real = await run(openssh.keygen!, ['-y', '-f', file]);
    expect(real.stdout.trim()).toBe(key.publicLine);
  });

  it.each(['RFC4716', 'PEM', 'PKCS8'])('refuses a key with its own passphrase (%s)', async (format) => {
    const file = join(dir, `locked-${format}`);
    await run(openssh.keygen!, ['-t', 'ecdsa', '-m', format, '-N', 'a passphrase', '-f', file]);
    const e = refusal(readFileSync(file, 'utf8'));
    expect(e.code).toBe('has_passphrase');
    expect(e.message).toMatch(/passphrase/);
  });
});

describe('SSH keys', () => {
  it('generates an ed25519 key that reads back the same', () => {
    const { key, privateKeyText } = generateSshKey();
    expect(key.type).toBe('ssh-ed25519');
    expect(key.publicLine).toMatch(/^ssh-ed25519 [A-Za-z0-9+/]+=* oide-vault$/);
    expect(readSshPrivateKey(privateKeyText).publicLine).toBe(key.publicLine);
    expect(generateSshKey().key.publicLine).not.toBe(key.publicLine);
  });

  it.each([
    ['ed25519 PKCS#8', edPem, 'ssh-ed25519', 256],
    ['P-256 SEC1', () => ecPem('P-256'), 'ecdsa-sha2-nistp256', 256],
    ['P-384 SEC1', () => ecPem('P-384'), 'ecdsa-sha2-nistp384', 384],
    ['P-521 SEC1', () => ecPem('P-521'), 'ecdsa-sha2-nistp521', 521],
    ['RSA 2048 PKCS#1', () => rsaPem(2048), 'ssh-rsa', 2048],
  ])('reads %s, and its signatures check out', async (_name, make, type, bits) => {
    const key = readSshPrivateKey(make());
    expect(key).toMatchObject({ type, bits });
    const data = Buffer.from('some data');
    const flags = type === 'ssh-rsa' ? [2, 4] : [0];
    // More than once: a number in the signature that starts with a zero or a high bit is written differently.
    for (let i = 0; i < 40; i++) {
      const signature = (await signSsh(key, data, flags[i % flags.length]!))!;
      expect(verifySshSignature(readHostKey(key.blob), signature, data)).toBe(true);
      expect(verifySshSignature(readHostKey(key.blob), signature, Buffer.from('other data'))).toBe(false);
    }
  });

  it('signs with SHA-2 only for RSA, and takes no flags for other keys', async () => {
    const rsa = readSshPrivateKey(rsaPem(2048));
    const data = Buffer.from('x');
    for (const flags of [0, 1, 8, 2 | 8]) expect(await signSsh(rsa, data, flags)).toBeUndefined();
    const signature = (await signSsh(rsa, data, 4))!;
    expect(signature.subarray(4, 16).toString()).toBe('rsa-sha2-512');
    expect(verify('sha512', data, createPublicKey(rsa.privateKey), signature.subarray(20))).toBe(true);
    expect(await signSsh(generateSshKey().key, data, 2)).toBeUndefined();
  });

  it('forgives the line breaks and spaces of a paste', () => {
    const { key, privateKeyText } = generateSshKey();
    const lines = privateKeyText.trim().split('\n');
    const oneLine = `${lines[0]} ${lines.slice(1, -1).join(' ')} ${lines.at(-1)}`;
    for (const text of [privateKeyText.replace(/\n/g, '\r\n'), `\n\n  ${lines.join('\n  ')}\n`, oneLine]) {
      expect(readSshPrivateKey(text).publicLine).toBe(key.publicLine);
    }
    expect(readSshPrivateKey(edPem().replace(/\n/g, '\r\n')).type).toBe('ssh-ed25519');
  });

  it('refuses what is not a usable private key, with the reason', () => {
    const { key, privateKeyText } = generateSshKey();
    const locked = generateKeyPairSync('ed25519', { privateKeyEncoding: { ...pkcs8, cipher: 'aes-256-cbc', passphrase: 'pw' }, publicKeyEncoding: spki });
    const block = (label: string, body: string) => `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
    const cases: Array<[text: string, code: string]> = [
      ['', 'not_a_key'],
      ['hunter2', 'not_a_key'],
      ['x'.repeat(100_000), 'not_a_key'],
      [privateKeyText + edPem(), 'not_a_key'],
      [key.publicLine, 'public_key'],
      [locked.publicKey, 'public_key'],
      [locked.privateKey, 'has_passphrase'],
      [rsaPem(1024), 'rsa_too_small'],
      ['PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\n', 'unsupported'],
      [block('DSA PRIVATE KEY', 'AAAA'), 'unsupported'],
      [ecPem('secp256k1'), 'unsupported'],
      [generateKeyPairSync('x25519', { privateKeyEncoding: pkcs8, publicKeyEncoding: spki }).privateKey, 'unsupported'],
      [privateKeyText.slice(0, 200), 'damaged'],
      [block('OPENSSH PRIVATE KEY', '!!!'), 'damaged'],
      [block('PRIVATE KEY', 'AAAA'), 'damaged'],
    ];
    for (const [text, code] of cases) expect([refusal(text).code, text.slice(0, 40)]).toEqual([code, text.slice(0, 40)]);
  });

  it('refuses a damaged OpenSSH key, whichever byte is wrong', () => {
    const { key, privateKeyText } = generateSshKey();
    const [first, ...rest] = privateKeyText.trim().split('\n');
    const last = rest.pop()!;
    const file = Buffer.from(rest.join(''), 'base64');
    const text = (b: Buffer) => `${first}\n${b.toString('base64')}\n${last}\n`;
    const comment = file.lastIndexOf('oide-vault');
    for (let i = 0; i < file.length; i++) {
      if (i >= comment && i < comment + 10) continue; // the comment may be anything
      const bad = Buffer.from(file);
      bad[i]! ^= 1;
      expect(() => readSshPrivateKey(text(bad))).toThrow(SshKeyError);
    }
    for (let n = 0; n < file.length; n += 7) expect(() => readSshPrivateKey(text(file.subarray(0, n)))).toThrow(SshKeyError);
    expect(readSshPrivateKey(text(file)).publicLine).toBe(key.publicLine);
  });

  it('does not print the private half', () => {
    const { key, privateKeyText } = generateSshKey();
    const jwk = key.privateKey.export({ format: 'jwk' });
    for (const shown of [inspect(key, { depth: 9, showHidden: true }), JSON.stringify(key), String(key.privateKey)]) {
      expect(shown).not.toContain(jwk.d);
      expect(shown).not.toContain(privateKeyText.split('\n')[3]);
    }
  });
});
