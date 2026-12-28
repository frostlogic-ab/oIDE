import type { VaultCreated, VaultEntrySummary, VaultRequestAnswered, VaultStatus } from '@oide/protocol';
import type { ObserverContext, ObserverSection } from './state.js';

/** The Vault: made, opened with what, which kinds of entries it gets, and how requests for them are answered. A command's input, a recovery code and an entry's or a request's text are never read here. */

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
    'vault.answerRequest': (ctx, { output }) => {
      const { request, decision } = output as VaultRequestAnswered;
      ctx.emit('vault_request_decided', { kind: request.entry.kind, decision, attended: !request.unattended });
    },
  },
};
