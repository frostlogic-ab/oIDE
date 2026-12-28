import type { InvokeMeta, IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/**
 * The `vault.*` commands (ADR 0068, wiki vault.md). The router never logs an input or an answer, and the errors of the
 * Vault hold no passphrase or code. The orchestrator is refused all of them (`ORCHESTRATOR_LEFT_OUT`).
 */
export function registerVaultHandlers(router: IpcRouter, { vault, vaultPerson: person }: Services): void {
  /** Every command but the status: refused for a page that came over plain HTTP, before anything is looked at. */
  const secure =
    <I, O>(run: (input: I, meta: InvokeMeta) => O) =>
    (input: I, meta: InvokeMeta): O => {
      person.requireSecure(meta);
      return run(input, meta);
    };
  router.register('vault.status', (_input, meta) => ({ ...vault.status(), ...(person.isSecure(meta) ? {} : { refused: 'insecure' as const }) }));
  router.register('vault.create', secure(({ passphrase }) => vault.create(passphrase)));
  router.register('vault.unlock', secure(({ passphrase }) => vault.unlock(passphrase)));
  router.register('vault.lock', secure(() => vault.lock()));
  router.register('vault.recover', secure(({ code, passphrase }) => vault.recover(code, passphrase)));
  router.register('vault.replaceRecoveryCode', secure(({ passphrase }) => vault.replaceRecoveryCode(passphrase)));
  router.register('vault.confirmTab', secure(({ passphrase }, meta) => person.confirmTab(meta, passphrase)));
}
