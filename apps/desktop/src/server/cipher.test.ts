import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileKeyCipher } from './cipher.js';

let dir: string;
let keyFile: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oide-cipher-test-'));
  keyFile = join(dir, 'nested', 'web-secrets.key');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('fileKeyCipher', () => {
  it('round-trips text, including unicode and the empty string', () => {
    const c = fileKeyCipher(keyFile);
    for (const text of ['hello', '', 'héllo wörld ✓ 日本語 🔑', 'a'.repeat(100_000), 'line1\nline2\0end']) {
      expect(c.decrypt(c.encrypt(text))).toBe(text);
    }
  });

  it('uses a fresh IV for every encryption', () => {
    const c = fileKeyCipher(keyFile);
    const a = Buffer.from(c.encrypt('same'));
    const b = Buffer.from(c.encrypt('same'));
    expect(a.equals(b)).toBe(false);
    expect(a.subarray(1, 13).equals(b.subarray(1, 13))).toBe(false);
    expect(c.decrypt(a)).toBe('same');
    expect(c.decrypt(b)).toBe('same');
  });

  it('does not contain the plain text in the ciphertext', () => {
    const c = fileKeyCipher(keyFile);
    expect(Buffer.from(c.encrypt('super-secret-value')).includes(Buffer.from('super-secret-value'))).toBe(false);
  });

  it('throws on tampered ciphertext, tag or IV', () => {
    const c = fileKeyCipher(keyFile);
    const good = Buffer.from(c.encrypt('secret value'));
    for (const index of [good.length - 1, 1 + 12 + 3, 1 + 2]) {
      const bad = Buffer.from(good);
      bad[index] = bad[index]! ^ 0xff;
      expect(() => c.decrypt(bad), `byte ${index}`).toThrow();
    }
  });

  it('throws on truncated data and on an unknown version', () => {
    const c = fileKeyCipher(keyFile);
    const good = Buffer.from(c.encrypt('x'));
    expect(() => c.decrypt(good.subarray(0, 20))).toThrow('Not a web-mode secret');
    expect(() => c.decrypt(Buffer.alloc(0))).toThrow();
    const v2 = Buffer.from(good);
    v2[0] = 2;
    expect(() => c.decrypt(v2)).toThrow('Not a web-mode secret');
  });

  it('creates the key file once (32 bytes, parent folder included) and reuses it', () => {
    expect(existsSync(keyFile)).toBe(false);
    const first = fileKeyCipher(keyFile);
    expect(first.available?.()).toBe(true);
    expect(existsSync(keyFile)).toBe(true);
    const key = readFileSync(keyFile);
    expect(key).toHaveLength(32);
    if (process.platform !== 'win32') expect(statSync(keyFile).mode & 0o777).toBe(0o600);

    const second = fileKeyCipher(keyFile);
    expect(second.decrypt(first.encrypt('shared'))).toBe('shared');
    expect(first.decrypt(second.encrypt('back'))).toBe('back');
    expect(readFileSync(keyFile).equals(key)).toBe(true);
  });

  it('does not read or create the key before it is used', () => {
    fileKeyCipher(keyFile);
    expect(existsSync(keyFile)).toBe(false);
  });

  it('cannot decrypt with a different key', () => {
    const a = fileKeyCipher(join(dir, 'a.key'));
    const b = fileKeyCipher(join(dir, 'b.key'));
    expect(() => b.decrypt(a.encrypt('x'))).toThrow();
  });

  it('is not available when the key file has the wrong length', () => {
    const bad = join(dir, 'bad.key');
    writeFileSync(bad, Buffer.alloc(16, 1));
    const c = fileKeyCipher(bad);
    expect(c.available?.()).toBe(false);
    expect(c.available?.()).toBe(false);
    expect(() => c.encrypt('x')).toThrow('32-byte');
    // The file is left alone.
    expect(readFileSync(bad)).toHaveLength(16);
  });

  it('is not available when the key cannot be created', () => {
    // The parent "folder" is a file.
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'x');
    expect(fileKeyCipher(join(blocker, 'k.key')).available?.()).toBe(false);
  });
});
