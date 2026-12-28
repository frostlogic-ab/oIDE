import type { VaultCreated, VaultStatus } from '@oide/protocol';
import type { ObserverContext, ObserverSection } from './state.js';

/** The Vault: made, and opened with what. A command's input and the recovery code in an answer are never read here. */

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
  },
};
