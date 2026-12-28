import type { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/**
 * The `vault.*` commands (ADR 0068, wiki vault.md). The router never logs an input or an answer, and the errors of the
 * Vault hold no passphrase, code or value. The orchestrator is refused all of them (`ORCHESTRATOR_LEFT_OUT`).
 */
export function registerVaultHandlers(router: IpcRouter, { vault, vaultEntries: entries }: Services): void {
  router.register('vault.status', () => vault.status());
  router.register('vault.create', ({ passphrase }) => vault.create(passphrase));
  router.register('vault.unlock', ({ passphrase }) => vault.unlock(passphrase));
  router.register('vault.lock', () => vault.lock());
  router.register('vault.recover', ({ code, passphrase }) => vault.recover(code, passphrase));
  router.register('vault.replaceRecoveryCode', ({ passphrase }) => vault.replaceRecoveryCode(passphrase));
  router.register('vault.listEntries', () => entries.list());
  router.register('vault.readEntry', ({ id }) => entries.read(id));
  router.register('vault.addEntry', (input) => entries.add(input));
  router.register('vault.makeSshKey', (input) => entries.makeSshKey(input));
  router.register('vault.editEntry', (input) => entries.edit(input));
  router.register('vault.replaceValue', (input) => entries.replaceValue(input));
  router.register('vault.removeEntry', ({ id }) => {
    entries.remove(id);
    return { ok: true as const };
  });
  router.register('vault.reveal', (input) => entries.reveal(input));
}
