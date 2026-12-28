import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scrypt } from 'node:crypto';
import { VaultError } from './errors.js';

/**
 * The Vault's cryptography (ADR 0068), all from `node:crypto`. Buffers that held a key or plain text are overwritten
 * after use. JavaScript strings cannot be, so a passphrase or value may stay in memory until it is collected.
 */

/** Version of the blob layout and of what the associated data names. Kept in each blob's first byte. */
export const VAULT_FORMAT = 1;
export const KEY_BYTES = 32;
export const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEAD_BYTES = 1 + NONCE_BYTES + TAG_BYTES;

/** The row a blob belongs to. A blob opens only in the place it was sealed for. */
export interface BlobPlace {
  table: 'vault_header' | 'vault_entries' | 'vault_grants' | 'vault_requests' | 'vault_system' | 'vault_log';
  id: string;
}

const associatedData = (place: BlobPlace): Buffer => Buffer.from(JSON.stringify(['oide-vault', VAULT_FORMAT, place.table, place.id]), 'utf8');

/** AES-256-GCM with a fresh random nonce: format (1 byte), nonce (12), tag (16), ciphertext. */
export function seal(key: Uint8Array, place: BlobPlace, plain: Uint8Array): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(associatedData(place));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.of(VAULT_FORMAT), nonce, cipher.getAuthTag(), body]);
}

/** What names one sealed blob: its nonce. Undefined for what is no blob. */
export const nonceOf = (blob: unknown): string | undefined =>
  blob instanceof Uint8Array && blob.length >= HEAD_BYTES ? Buffer.from(blob.subarray(1, 1 + NONCE_BYTES)).toString('base64') : undefined;

/** The plain bytes; the caller overwrites them after use. Throws `damaged` for anything not sealed with this key for this place. */
export function unseal(key: Uint8Array, place: BlobPlace, blob: Uint8Array): Buffer {
  let plain: Buffer | undefined;
  try {
    if (blob.length < HEAD_BYTES || blob[0] !== VAULT_FORMAT) throw new Error('format');
    const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 1 + NONCE_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(associatedData(place));
    decipher.setAuthTag(blob.subarray(1 + NONCE_BYTES, HEAD_BYTES));
    // GCM is a stream mode: `update` gives every byte and `final` none, it only checks the tag.
    plain = decipher.update(blob.subarray(HEAD_BYTES));
    decipher.final();
    return plain;
  } catch {
    plain?.fill(0);
    throw new VaultError('damaged', 'This part of the Vault was changed or is damaged. It cannot be read.');
  }
}

export interface ScryptCost {
  N: number;
  r: number;
  p: number;
}

/** For new passphrases (128 MB, a few tenths of a second). What a stored one used is kept beside it, so this can be raised. */
export const SCRYPT_COST: ScryptCost = { N: 2 ** 17, r: 8, p: 1 };

/** The key a passphrase makes. The same text typed on another keyboard may be composed differently, hence NFC. */
export async function keyFromPassphrase(passphrase: string, salt: Uint8Array, { N, r, p }: ScryptCost): Promise<Buffer> {
  const text = Buffer.from(passphrase.normalize('NFC'), 'utf8');
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      // Node's default `maxmem` (32 MB) is below what these costs need: 128 * N * r, and a little more.
      scrypt(text, salt, KEY_BYTES, { N, r, p, maxmem: 256 * N * r + 256 * r * p }, (err, key) => (err ? reject(err) : resolve(key)));
    });
  } finally {
    text.fill(0);
  }
}

/** 32 characters, 5 bits each. Without 0, 1, I and O, which are easily misread. */
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_GROUPS = 8;
const CODE_LENGTH = CODE_GROUPS * 4;

/** A new recovery code: 160 random bits as `XXXX-XXXX-…`, eight groups. */
export function newRecoveryCode(): string {
  // 256 is a multiple of 32, so the remainder is not biased.
  const chars = Array.from(randomBytes(CODE_LENGTH), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]!).join('');
  return chars.match(/.{4}/g)!.join('-');
}

/** The code's bare characters, without regard to case, spaces and dashes; undefined when it cannot be a code. */
export function readRecoveryCode(text: string): string | undefined {
  // Phones like to turn "-" into a longer dash.
  const bare = text.replace(/[\s\p{Pd}]/gu, '').toUpperCase();
  return bare.length === CODE_LENGTH && [...bare].every((c) => CODE_ALPHABET.includes(c)) ? bare : undefined;
}

/** The key a recovery code makes. The code is 160 random bits, which nobody can guess, so it needs no slow function. */
export function keyFromCode(bareCode: string, salt: Uint8Array): Buffer {
  const text = Buffer.from(bareCode, 'utf8');
  try {
    return Buffer.from(hkdfSync('sha256', text, salt, 'oide-vault recovery code', KEY_BYTES));
  } finally {
    text.fill(0);
  }
}
