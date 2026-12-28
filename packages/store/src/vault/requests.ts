import { VaultLogTarget } from '@oide/protocol';
import { z } from 'zod';

/** What a row's blob holds, as JSON: an agent's request that is still open. `name`: of the entry, when it was asked for. */
export const StoredVaultRequest = z.object({
  at: z.number(),
  agent: z.string(),
  project: z.string(),
  entry: z.string(),
  name: z.string(),
  use: VaultLogTarget,
  reason: z.string(),
});

export type VaultOpenRequest = z.infer<typeof StoredVaultRequest> & { id: string };
