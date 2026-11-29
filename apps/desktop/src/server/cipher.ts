import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Cipher } from '@oide/store';

/**
 * Web mode stand-in for Electron `safeStorage` (ADR 0025): AES-256-GCM with a random key kept in a
 * file of the profile folder (`<userData>/web-secrets.key`, mode 0600). It encrypts oIDE's own
 * secrets (extension settings, custom model keys) at rest in the database. It is weaker than the OS
 * keychain (anyone who can read the profile folder can read the key), which the docs say plainly.
 * It never sees Claude credentials: those stay with the CLI in its own config folder.
 */

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 1;

const isCode = (err: unknown, code: string) => (err as NodeJS.ErrnoException)?.code === code;

function readKey(file: string): Buffer {
  const key = readFileSync(file);
  if (key.length !== KEY_BYTES) throw new Error(`${file} is not a ${KEY_BYTES}-byte key`);
  return key;
}

/**
 * Read the key, or create it. No check-then-use: the read either succeeds or fails with ENOENT, and the
 * create is exclusive (`wx`, mode 0600 from the start), so a second server starting at the same moment
 * gets EEXIST and reads the key the first one wrote.
 */
function loadKey(file: string): Buffer {
  try {
    return readKey(file);
  } catch (err) {
    if (!isCode(err, 'ENOENT')) throw err;
  }
  mkdirSync(dirname(file), { recursive: true });
  const key = randomBytes(KEY_BYTES);
  let fd: number;
  try {
    fd = openSync(file, 'wx', 0o600);
  } catch (err) {
    if (isCode(err, 'EEXIST')) return readKey(file);
    throw err;
  }
  try {
    writeSync(fd, key);
  } finally {
    closeSync(fd);
  }
  return key;
}

export function fileKeyCipher(keyFile: string): Cipher {
  let key: Buffer | null = null;
  let failed = false;
  const getKey = (): Buffer => {
    if (!key) key = loadKey(keyFile);
    return key;
  };
  return {
    available: () => {
      if (failed) return false;
      try {
        getKey();
        return true;
      } catch {
        failed = true;
        return false;
      }
    },
    encrypt(plain) {
      const iv = randomBytes(IV_BYTES);
      const c = createCipheriv('aes-256-gcm', getKey(), iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), body]);
    },
    decrypt(data) {
      const b = Buffer.from(data);
      if (b.length < 1 + IV_BYTES + TAG_BYTES || b[0] !== VERSION) throw new Error('Not a web-mode secret');
      const iv = b.subarray(1, 1 + IV_BYTES);
      const tag = b.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
      const d = createDecipheriv('aes-256-gcm', getKey(), iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(b.subarray(1 + IV_BYTES + TAG_BYTES)), d.final()]).toString('utf8');
    },
  };
}
