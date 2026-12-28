import type { VaultAccessRevoked, VaultCreated, VaultEntrySummary, VaultGiveAccessInput, VaultLogCheck, VaultRequestAnswered, VaultMoved, VaultMoveInput, VaultRevealInput, VaultStatus } from '@oide/protocol';
import { countBucket } from '@oide/protocol';
import type { ObserverContext, ObserverSection } from './state.js';

/** The Vault: made, opened with what, removed, which kinds of entries it gets and what is done with them, how requests for them are answered, access given in advance and revoked, how many keys oIDE itself uses were moved into it, and whether its log was looked at and is whole. Of a command's input only whether a value was shown or copied, and to whom in kind access was given, is read here; never a recovery code or an entry's or a request's text. */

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
    'vault.remove': (ctx) => ctx.emit('vault_removed', {}),
    'vault.addEntry': (ctx, { output }) => ctx.emit('vault_entry_added', { kind: (output as VaultEntrySummary).kind, made: false }),
    'vault.makeSshKey': (ctx) => ctx.emit('vault_entry_added', { kind: 'ssh-key', made: true }),
    'vault.editEntry': (ctx) => ctx.emit('vault_entry_managed', { action: 'edit' }),
    'vault.replaceValue': (ctx) => ctx.emit('vault_entry_managed', { action: 'replace' }),
    'vault.replaceSshKey': (ctx) => ctx.emit('vault_entry_managed', { action: 'new-key' }),
    'vault.removeEntry': (ctx) => ctx.emit('vault_entry_managed', { action: 'remove' }),
    'vault.reveal': (ctx, { input }) => ctx.emit('vault_entry_managed', { action: (input as VaultRevealInput).how }),
    'vault.moveIn': (ctx, { input, output }) => ctx.emit('vault_system_moved', { what: (input as VaultMoveInput).kind, moved: countBucket((output as VaultMoved).moved) }),
    'vault.checkLog': (ctx, { output }) => ctx.emit('vault_log_checked', { damaged: (output as VaultLogCheck).problems.length > 0 }),
    'vault.answerRequest': (ctx, { output }) => {
      const { request, decision } = output as VaultRequestAnswered;
      ctx.emit('vault_request_decided', { kind: request.entry.kind, decision, attended: !request.unattended });
    },
    'vault.giveAccess': (ctx, { input }) => {
      const given = input as VaultGiveAccessInput;
      const to = given.how === 'always' ? given.to : { kind: 'agent' as const };
      ctx.emit('vault_access_given', { to: to.kind, how: given.how, unattended: to.kind === 'project' && to.unattended });
    },
    'vault.revokeAccess': (ctx, { output }) => ctx.emit('vault_access_revoked', { inUse: (output as VaultAccessRevoked).closed > 0 }),
  },
};
