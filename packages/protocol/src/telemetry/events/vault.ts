import { z } from 'zod';
import { VaultEntryKind } from '../../vault.js';
import { def } from '../define.js';

/** The Vault (ADR 0068). Never a passphrase, a code, an entry's name, note, host, command or value, or how often a try was wrong. */
export const VAULT_EVENTS = {
  vault_created: def({
    from: 'main',
    question: 'Do people make a Vault? One per Vault made.',
    props: z.object({}),
  }),
  vault_unlocked: def({
    from: 'main',
    question: 'Do people who have a Vault go on using it, and how often do they need the recovery code because the passphrase is forgotten? One each time a locked Vault opens; never for the one just made.',
    props: z.object({ how: z.enum(['passphrase', 'code']) }),
  }),
  vault_entry_added: def({
    from: 'main',
    question: 'What do people keep in the Vault, and do they let oIDE make an SSH key or paste their own? One per entry added.',
    props: z.object({ kind: VaultEntryKind, made: z.boolean() }),
  }),
} as const;
