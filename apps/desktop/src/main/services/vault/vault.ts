import { basename } from 'node:path';
import type { VaultCreated, VaultLogVaultAction, VaultRecoveryCodeReplaced, VaultRemoved, VaultStatus } from '@oide/protocol';
import { VaultError, type VaultStore } from '@oide/store';
import { IpcError, type Logger } from '../../ipc/router.js';

/** Wrong tries before the first wait; each one after them doubles it, up to the longest. */
export const VAULT_WAIT = { freeTries: 3, firstMs: 5_000, longestMs: 5 * 60_000 } as const;

export interface VaultServiceOptions {
  store: VaultStore;
  /** Tells every window and tab. */
  changed: (status: VaultStatus) => void;
  log: Pick<Logger, 'warn'>;
  now?: () => number;
}

/**
 * Opens and closes the Vault for the person (ADR 0068, wiki vault.md): the store under `store.vault` with one count of
 * wrong tries for all callers, a row in the audit log for each step, and the status every window shows. The key stays
 * inside `VaultStore`. Passphrases and codes pass through as arguments: none is kept, logged, put in an error or given
 * to the log redactor, which could not forget it.
 *
 * It starts locked, since the key is on disk only wrapped, and once unlocked stays so until `lock` or `dispose`.
 */
export class VaultService {
  private readonly now: () => number;
  private readonly runningSince: number;
  private unlockedSince: number | undefined;
  private wrongTries = 0;
  private retryAt = 0;
  /** Goes up at each lock, so what was asked before it does not open the Vault after it. */
  private locks = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly lockListeners: Array<() => void> = [];

  constructor(private readonly o: VaultServiceOptions) {
    this.now = o.now ?? Date.now;
    this.runningSince = this.now();
    // Waits in memory: the next unlock writes it, with the time of now.
    if (o.store.state() === 'locked') o.store.log.append({ kind: 'oide', action: 'restarted' });
  }

  status(): VaultStatus {
    const { runningSince } = this;
    const state = this.o.store.state();
    if (state === 'none') return { state, runningSince };
    const wait = this.retryAt > this.now() ? { retryAt: this.retryAt } : {};
    if (state === 'locked') return { state, runningSince, ...wait };
    return { state: 'unlocked', unlockedSince: this.unlockedSince ?? this.now(), runningSince, ...wait };
  }

  create(passphrase: string): Promise<VaultCreated> {
    return this.inTurn(async () => {
      const { recoveryCode } = await this.o.store.create(passphrase);
      this.unlockedSince = this.now();
      this.logDone('create');
      return { recoveryCode, status: this.tell() };
    });
  }

  /** While it is open already, this only checks the passphrase. */
  unlock(passphrase: string): Promise<VaultStatus> {
    return this.inTurn(async () => {
      const wasOpen = this.o.store.state() === 'open';
      await this.attempt(() => this.o.store.unlock(passphrase));
      if (wasOpen) return this.status();
      this.opened('unlock');
      return this.tell();
    });
  }

  /** At once, also while something else is under way: that then fails instead of opening the Vault again. */
  lock(): VaultStatus {
    try {
      if (this.o.store.state() === 'open') this.logAction('lock');
    } finally {
      this.close();
    }
    return this.tell();
  }

  recover(code: string, passphrase: string): Promise<VaultStatus> {
    return this.inTurn(async () => {
      await this.attempt(() => this.o.store.unlockWithCode(code));
      this.opened('recovery-code-used');
      try {
        await this.o.store.setPassphrase(passphrase);
      } catch (e) {
        // Not left open by a recovery that failed: the person would not know.
        this.close();
        this.tell();
        throw e;
      }
      return this.tell();
    });
  }

  /**
   * For a Vault nobody can open: takes a locked one away for good, with no passphrase, after a copy of the database. The
   * wait after wrong tries goes with it. The Vault's own log goes too, so oIDE's log says it.
   */
  remove(): Promise<VaultRemoved> {
    return this.inTurn(async () => {
      const copy = basename(this.o.store.removeAll());
      this.wrongTries = 0;
      this.retryAt = 0;
      this.close();
      this.o.log.warn('[vault] the Vault was removed; a copy of the database is in the backups folder', copy);
      return { status: this.tell(), copy };
    });
  }

  replaceRecoveryCode(passphrase: string): Promise<VaultRecoveryCodeReplaced> {
    return this.inTurn(async () => {
      const replaced = await this.attempt(() => this.o.store.replaceRecoveryCode(passphrase));
      this.logDone('recovery-code-replaced');
      return replaced;
    });
  }

  /** Only checks it, and counts a wrong one like every other try. Fails while the Vault is locked. */
  checkPassphrase(passphrase: string): Promise<void> {
    return this.inTurn(() =>
      this.attempt(async () => {
        if (!(await this.o.store.checkPassphrase(passphrase))) throw new VaultError('wrong_passphrase', 'That is not the passphrase.');
      }),
    );
  }

  /** Runs `fn` each time the Vault is locked, whatever the reason. */
  onLock(fn: () => void): void {
    this.lockListeners.push(fn);
  }

  /** At quit. The next start logs that oIDE restarted. */
  dispose(): void {
    this.close();
  }

  /** One after another, so tries sent together are counted one by one and none slips past the wait. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const { locks } = this;
    const run = this.queue.then(() => {
      if (locks !== this.locks) throw new IpcError('The Vault was locked in the meantime.', 'locked');
      return work();
    });
    // Not `run.catch`: that would keep the answer, and a recovery code in it, until the next command.
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Runs one check of a passphrase or code, unless there is a wait, which the right one does not end either. */
  private async attempt<T>(check: () => Promise<T>): Promise<T> {
    const wait = this.retryAt - this.now();
    if (wait > 0) throw new IpcError(`Too many wrong tries. Try again in ${waitText(wait)}.`, 'wait');
    try {
      const result = await check();
      this.wrongTries = 0;
      return result;
    } catch (e) {
      if (e instanceof VaultError && (e.code === 'wrong_passphrase' || e.code === 'wrong_code')) this.countWrong();
      throw e;
    }
  }

  private countWrong(): void {
    this.wrongTries++;
    const over = this.wrongTries - VAULT_WAIT.freeTries;
    if (over < 0) return;
    this.retryAt = this.now() + Math.min(VAULT_WAIT.firstMs * 2 ** over, VAULT_WAIT.longestMs);
    this.tell();
  }

  /** The Vault is open: nothing may use it unless the log says who opened it. */
  private opened(action: VaultLogVaultAction): void {
    if (this.o.store.state() !== 'open') throw new IpcError('The Vault was locked in the meantime.', 'locked');
    this.unlockedSince ??= this.now();
    try {
      this.logAction(action);
    } catch (e) {
      this.close();
      throw e;
    }
  }

  private close(): void {
    this.locks++;
    this.unlockedSince = undefined;
    this.o.store.lock();
    for (const fn of this.lockListeners) fn();
  }

  private logAction(action: VaultLogVaultAction): void {
    this.o.store.log.append({ kind: 'person', action });
  }

  /** For what cannot be undone and answers with a new recovery code: failing here would lose that code. */
  private logDone(action: VaultLogVaultAction): void {
    try {
      this.logAction(action);
    } catch (e) {
      this.o.log.warn(`[vault] could not log "${action}"`, (e as { code?: unknown }).code ?? 'unknown');
    }
  }

  private tell(): VaultStatus {
    const status = this.status();
    this.o.changed(status);
    return status;
  }
}

function waitText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return seconds === 1 ? '1 second' : `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}
