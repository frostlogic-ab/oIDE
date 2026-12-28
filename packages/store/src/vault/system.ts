import type { VaultLogEvent, VaultSystemKind } from '@oide/protocol';
import { z } from 'zod';

/** What a row's blob holds, as JSON. `rev`: new at each write, and in the log row about it. */
export const StoredVaultSystem = z.object({ rev: z.string().min(1), at: z.number(), name: z.string().min(1), values: z.record(z.string(), z.string()) });

/** Something oIDE keeps in the Vault for itself, with its secret values. */
export interface VaultSystemRow {
  id: string;
  /** When it was last written. */
  at: number;
  name: string;
  values: Record<string, string>;
}

/** The row that says, also while the Vault is locked, that the person moved this kind into it. */
export const movedRow = (kind: VaultSystemKind): string => `moved:${kind}`;
export const isMovedRow = (id: string): boolean => id.startsWith('moved:');

export type VaultSystemUser = Extract<VaultLogEvent, { kind: 'system'; action: 'used' }>['agent'];
