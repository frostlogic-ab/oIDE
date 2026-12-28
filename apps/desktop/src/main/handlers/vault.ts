import type { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/**
 * The `vault.*` commands (ADR 0068, wiki vault.md). The router never logs an input or an answer, and the errors of the
 * Vault hold no passphrase or code. The orchestrator is refused all of them (`ORCHESTRATOR_LEFT_OUT`).
 */
export function registerVaultHandlers(router: IpcRouter, { vault }: Services): void {
  router.register('vault.status', () => vault.status());
  router.register('vault.create', ({ passphrase }) => vault.create(passphrase));
  router.register('vault.unlock', ({ passphrase }) => vault.unlock(passphrase));
  router.register('vault.lock', () => vault.lock());
  router.register('vault.recover', ({ code, passphrase }) => vault.recover(code, passphrase));
  router.register('vault.replaceRecoveryCode', ({ passphrase }) => vault.replaceRecoveryCode(passphrase));
}
