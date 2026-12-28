import type { InvokeMeta, IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/**
 * The `vault.*` commands (ADR 0068, wiki vault.md). The router never logs an input or an answer, and the errors of the
 * Vault hold no passphrase, code or value. The orchestrator is refused all of them (`ORCHESTRATOR_LEFT_OUT`).
 */
export function registerVaultHandlers(router: IpcRouter, { vault, vaultPerson: person, vaultEntries: entries, vaultClipboard: clipboard, vaultAccess: access, vaultAsks: asks }: Services): void {
  /** Every command but the status: refused for a page that came over plain HTTP, before anything is looked at. */
  const secure =
    <I, O>(run: (input: I, meta: InvokeMeta) => O) =>
    (input: I, meta: InvokeMeta): O => {
      person.requireSecure(meta);
      return run(input, meta);
    };
  router.register('vault.status', (_input, meta) => ({ ...vault.status(), ...(person.isSecure(meta) ? {} : { refused: 'insecure' as const }) }));
  router.register('vault.create', secure(({ passphrase }) => vault.create(passphrase)));
  router.register('vault.unlock', secure(async ({ passphrase }) => asks.unlocked(await vault.unlock(passphrase))));
  router.register('vault.lock', secure(() => vault.lock()));
  router.register('vault.recover', secure(async ({ code, passphrase }) => asks.unlocked(await vault.recover(code, passphrase))));
  router.register('vault.replaceRecoveryCode', secure(({ passphrase }) => vault.replaceRecoveryCode(passphrase)));
  router.register('vault.confirmTab', secure(({ passphrase }, meta) => person.confirmTab(meta, passphrase)));
  router.register('vault.listEntries', secure(() => entries.list()));
  router.register('vault.readEntry', secure(({ id }) => entries.read(id)));
  router.register('vault.addEntry', secure((input) => entries.add(input)));
  router.register('vault.makeSshKey', secure((input) => entries.makeSshKey(input)));
  router.register('vault.editEntry', secure((input, meta) => entries.edit(input, meta)));
  router.register('vault.replaceValue', secure((input) => entries.replaceValue(input)));
  router.register('vault.replaceSshKey', secure(({ id }) => entries.replaceSshKey(id)));
  router.register(
    'vault.removeEntry',
    secure(({ id }) => {
      entries.remove(id);
      return { ok: true as const };
    }),
  );
  router.register('vault.reveal', secure((input, meta) => entries.reveal(input, meta)));
  router.register(
    'vault.clearCopied',
    secure(({ text }) => {
      vault.requireOn();
      return clipboard.clearLater(text);
    }),
  );
  router.register('vault.listRequests', secure((_input, meta) => access.listRequests(meta)));
  router.register('vault.listReasons', secure((_input, meta) => (access.requireLook(meta), asks.reasons())));
  router.register('vault.answerRequest', secure((input, meta) => access.answer(input, meta)));
  router.register('vault.listAccess', secure((_input, meta) => access.listWithOpen(meta)));
  router.register('vault.giveAccess', secure((input, meta) => access.give(input, meta)));
  router.register('vault.revokeAccess', secure(({ id }, meta) => access.revoke(id, meta)));
  router.register('vault.listUses', secure((_input, meta) => access.lastUses(meta)));
  router.register('vault.readLog', secure((query, meta) => access.readLog(query, meta)));
  router.register('vault.checkLog', secure((_input, meta) => access.checkLog(meta)));
}
