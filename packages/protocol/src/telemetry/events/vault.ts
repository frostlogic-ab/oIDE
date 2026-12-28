import { z } from 'zod';
import { def } from '../define.js';

/** The Vault (ADR 0068). Never a passphrase, a code, an entry, a name or how often a try was wrong. */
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
} as const;
