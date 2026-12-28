import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { keyFromCode, keyFromPassphrase, SALT_BYTES, seal, VAULT_FORMAT, type ScryptCost } from './crypto.js';

/**
 * The Vault's header: the only readable part. It holds the vault key twice, wrapped with the passphrase's key and with
 * the recovery code's key, and what is needed to make those keys again. Binary fields are base64.
 */
const Bytes = z.base64().min(1);

const StoredScryptCost = z
  .object({ N: z.number().int().min(2), r: z.number().int().min(1), p: z.number().int().min(1).max(16) })
  // Anyone who can write to the file can write here: never let it ask for more than 1 GB of memory.
  .refine((c) => Number.isInteger(Math.log2(c.N)) && c.N * c.r <= 2 ** 23, 'Bad scrypt cost');

export const VaultHeader = z.object({
  format: z.literal(VAULT_FORMAT),
  createdAt: z.number(),
  passphrase: z.object({ kdf: z.literal('scrypt'), cost: StoredScryptCost, salt: Bytes, wrappedKey: Bytes }),
  recovery: z.object({ kdf: z.literal('hkdf-sha256'), salt: Bytes, wrappedKey: Bytes }),
});
export type VaultHeader = z.infer<typeof VaultHeader>;

const wrap = (vaultKey: Uint8Array, slot: 'passphrase' | 'recovery', key: Buffer): string => {
  try {
    return seal(key, { table: 'vault_header', id: slot }, vaultKey).toString('base64');
  } finally {
    key.fill(0);
  }
};

/** Makes the passphrase's key first, so the vault key is asked for only after the wait. */
export async function passphraseSlot(getVaultKey: () => Uint8Array, passphrase: string, cost: ScryptCost): Promise<VaultHeader['passphrase']> {
  const salt = randomBytes(SALT_BYTES);
  const key = await keyFromPassphrase(passphrase, salt, cost);
  return { kdf: 'scrypt', cost: { ...cost }, salt: salt.toString('base64'), wrappedKey: wrap(getVaultKey(), 'passphrase', key) };
}

export function recoverySlot(vaultKey: Uint8Array, bareCode: string): VaultHeader['recovery'] {
  const salt = randomBytes(SALT_BYTES);
  return { kdf: 'hkdf-sha256', salt: salt.toString('base64'), wrappedKey: wrap(vaultKey, 'recovery', keyFromCode(bareCode, salt)) };
}
