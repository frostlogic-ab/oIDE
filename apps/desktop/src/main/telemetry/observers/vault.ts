import type { VaultCreated, VaultEntrySummary, VaultLogCheck, VaultRequestAnswered, VaultRevealInput, VaultStatus } from '@oide/protocol';
import type { ObserverContext, ObserverSection } from './state.js';

/** The Vault: made, opened with what, which kinds of entries it gets and what is done with them, how requests for them are answered, and whether its log was looked at and is whole. A command's input (but whether a value was shown or copied), a recovery code and an entry's or a request's text are never read here. */

/** True when `status` is an opening of the Vault not seen before. */
function openedNow({ state }: ObserverContext, status: VaultStatus): boolean {
  const since = status.state === 'unlocked' ? status.unlockedSince : undefined;
  if (since === undefined || since === state.vaultUnlockedSince) return false;
  state.vaultUnlockedSince = since;
  return true;
}

export const vault: ObserverSection = {
  name: 'vault',
  commands: {
    'vault.create': (ctx, { output }) => {
      openedNow(ctx, (output as VaultCreated).status);
      ctx.emit('vault_created', {});
    },
    'vault.unlock': (ctx, { output }) => {
      if (openedNow(ctx, output as VaultStatus)) ctx.emit('vault_unlocked', { how: 'passphrase' });
    },
    'vault.recover': (ctx, { output }) => {
      if (openedNow(ctx, output as VaultStatus)) ctx.emit('vault_unlocked', { how: 'code' });
    },
    'vault.addEntry': (ctx, { output }) => ctx.emit('vault_entry_added', { kind: (output as VaultEntrySummary).kind, made: false }),
    'vault.makeSshKey': (ctx) => ctx.emit('vault_entry_added', { kind: 'ssh-key', made: true }),
    'vault.editEntry': (ctx) => ctx.emit('vault_entry_managed', { action: 'edit' }),
    'vault.replaceValue': (ctx) => ctx.emit('vault_entry_managed', { action: 'replace' }),
    'vault.replaceSshKey': (ctx) => ctx.emit('vault_entry_managed', { action: 'new-key' }),
    'vault.removeEntry': (ctx) => ctx.emit('vault_entry_managed', { action: 'remove' }),
    'vault.reveal': (ctx, { input }) => ctx.emit('vault_entry_managed', { action: (input as VaultRevealInput).how }),
    'vault.checkLog': (ctx, { output }) => ctx.emit('vault_log_checked', { damaged: (output as VaultLogCheck).problems.length > 0 }),
    'vault.answerRequest': (ctx, { output }) => {
      const { request, decision } = output as VaultRequestAnswered;
      ctx.emit('vault_request_decided', { kind: request.entry.kind, decision, attended: !request.unattended });
    },
  },
};
