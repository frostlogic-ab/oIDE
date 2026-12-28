import { VaultAccessHolder } from '@oide/protocol';
import { z } from 'zod';

/** What a row's blob holds, as JSON: access that lasts until it is revoked. */
export const StoredVaultGrant = z.object({ at: z.number(), entry: z.string(), holder: VaultAccessHolder });
export type StoredVaultGrant = z.infer<typeof StoredVaultGrant>;

export type VaultGrant = StoredVaultGrant & { id: string };
