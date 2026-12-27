import { z } from 'zod';

/** A file entry's most, and the most of any other value. */
export const VAULT_VALUE_MAX_BYTES = 64 * 1024;

const Value = z
  .string()
  .min(1)
  .refine((v) => Buffer.byteLength(v, 'utf8') <= VAULT_VALUE_MAX_BYTES, 'At most 64 KB');

const about = {
  name: z.string().trim().min(1).max(200),
  /** Agents can read the name and the note, never the value. */
  note: z.string().max(4000).default(''),
  /** Where the entry may be used. None means nowhere. What a host or command may look like is checked by the caller. */
  hosts: z.array(z.string().min(1).max(500)).max(100).default([]),
  commands: z.array(z.string().min(1).max(500)).max(100).default([]),
};

export const VaultEntryContent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('token'), ...about, secret: z.object({ value: Value }) }),
  z.object({ kind: z.literal('login'), ...about, secret: z.object({ username: Value, password: Value }) }),
  /** The public half sits beside the private one, so replacing the key cannot leave an old public half. */
  z.object({ kind: z.literal('ssh-key'), ...about, secret: z.object({ privateKey: Value, publicKey: Value.optional() }) }),
  z.object({ kind: z.literal('file'), ...about, secret: z.object({ content: Value }) }),
]);
export type VaultEntryContent = z.infer<typeof VaultEntryContent>;
/** What `add` takes. */
export type VaultEntryInput = z.input<typeof VaultEntryContent>;
export type VaultEntryKind = VaultEntryContent['kind'];

/** What a row's blob holds, as JSON. */
export const StoredVaultEntry = z.object({ createdAt: z.number(), updatedAt: z.number(), entry: VaultEntryContent });
export type StoredVaultEntry = z.infer<typeof StoredVaultEntry>;

interface RowFacts {
  id: string;
  createdAt: number;
  updatedAt: number;
}

/** An entry with its secret. */
export type VaultEntry = VaultEntryContent & RowFacts;

/** An entry without its secret; an SSH key's public half is not secret. */
export interface VaultEntrySummary extends RowFacts {
  kind: VaultEntryKind;
  name: string;
  note: string;
  hosts: string[];
  commands: string[];
  publicKey?: string;
}

/** What `update` changes. A new `secret` replaces the old one whole and must fit the entry's kind, which stays. */
export interface VaultEntryPatch {
  name?: string;
  note?: string;
  hosts?: string[];
  commands?: string[];
  secret?: VaultEntryContent['secret'];
}

export function summaryOf(e: VaultEntry): VaultEntrySummary {
  return {
    id: e.id,
    kind: e.kind,
    name: e.name,
    note: e.note,
    hosts: e.hosts,
    commands: e.commands,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    ...(e.kind === 'ssh-key' && e.secret.publicKey !== undefined ? { publicKey: e.secret.publicKey } : {}),
  };
}
