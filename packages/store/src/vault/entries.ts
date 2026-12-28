import { VAULT_ENTRY_LIMITS, VaultHostKey, type VaultEntrySummary } from '@oide/protocol';
import { z } from 'zod';

/** A file entry's most, and the most of any other value. */
export const VAULT_VALUE_MAX_BYTES = VAULT_ENTRY_LIMITS.valueBytes;

const Value = z
  .string()
  .min(1)
  .refine((v) => Buffer.byteLength(v, 'utf8') <= VAULT_VALUE_MAX_BYTES, 'At most 64 KB');

const Places = z.array(z.string().min(1).max(VAULT_ENTRY_LIMITS.place)).max(VAULT_ENTRY_LIMITS.places);

const about = {
  name: z.string().trim().min(1).max(VAULT_ENTRY_LIMITS.name),
  /** Agents can read the name and the note, never the value. */
  note: z.string().max(VAULT_ENTRY_LIMITS.note).default(''),
  /** Where the entry may be used. None means nowhere. What a host or command may look like is checked by the caller. */
  hosts: Places.default([]),
  commands: Places.default([]),
};

export const VaultEntryContent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('token'), ...about, secret: z.object({ value: Value }) }),
  z.object({ kind: z.literal('login'), ...about, secret: z.object({ username: Value, password: Value }) }),
  /** The public half sits beside the private one, so replacing the key cannot leave an old public half. */
  z.object({
    kind: z.literal('ssh-key'),
    ...about,
    secret: z.object({ privateKey: Value, publicKey: Value.optional() }),
    /** Of the servers at `hosts`; one without any is not trusted yet. */
    hostKeys: z.array(VaultHostKey).default([]),
  }),
  z.object({ kind: z.literal('file'), ...about, secret: z.object({ content: Value }) }),
]);
export type VaultEntryContent = z.infer<typeof VaultEntryContent>;
/** What `add` takes. */
export type VaultEntryInput = z.input<typeof VaultEntryContent>;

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

/** What `update` changes. A new `secret` replaces the old one whole and must fit the entry's kind, which stays. */
export interface VaultEntryPatch {
  name?: string;
  note?: string;
  hosts?: string[];
  commands?: string[];
  secret?: VaultEntryContent['secret'];
  /** Only an SSH key has them. Those of a host that is not in `hosts` any more go. */
  hostKeys?: VaultHostKey[];
}

/** The entry without its secret. */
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
    ...(e.kind === 'ssh-key' && e.hostKeys.length ? { hostKeys: e.hostKeys } : {}),
  };
}
