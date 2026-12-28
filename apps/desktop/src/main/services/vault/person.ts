import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { VaultTabConfirmed } from '@oide/protocol';
import { IpcError, ORCHESTRATOR_SENDER, type InvokeMeta } from '../../ipc/router.js';
import type { VaultService } from './vault.js';

/** `awayMs`: how long a tab may be without its event stream (a phone that lost its network) and keep its proof. */
export const TAB_PROOF = { validMs: 12 * 60 * 60_000, awayMs: 2 * 60_000 } as const;

/** `approve`: let an agent use an entry once or this session. `always`: what lasts, or shows a value. */
export type PersonLevel = 'approve' | 'always';

interface TabProof {
  proof: Buffer;
  validUntil: number;
  /** Since when the tab has no event stream; undefined while it has one. */
  awaySince?: number;
}

export interface VaultPersonOptions {
  vault: Pick<VaultService, 'checkPassphrase' | 'onLock'>;
  /** The web server, where any program on the machine can send commands as if it were the page (ADR 0025). */
  web: boolean;
  now?: () => number;
}

/**
 * Whether a command comes from the person (wiki vault.md › Is it the person?). On the desktop only oIDE's own window can
 * send one. On a server the session token and the tab id prove nothing, since a program can read the one and choose the
 * other: there the passphrase does, given once per tab (`confirmTab`) or with the command.
 *
 * Not `confirmNative`: in web mode it asks every tab and takes the first answer, whoever gives it.
 */
export class VaultPerson {
  private readonly now: () => number;
  private readonly connected = new Set<string>();
  /** By tab id. Only in memory, so a restart ends them all. */
  private readonly proofs = new Map<string, TabProof>();
  /** Goes up at each lock, so a passphrase checked before it gives no proof after it. */
  private locks = 0;

  constructor(private readonly o: VaultPersonOptions) {
    this.now = o.now ?? Date.now;
    o.vault.onLock(() => {
      this.locks++;
      this.proofs.clear();
    });
  }

  /** False on a server for a page that came over plain HTTP: others on the network can read what it sends and gets. */
  isSecure(meta: InvokeMeta): boolean {
    return !this.o.web || meta.secure === true;
  }

  requireSecure(meta: InvokeMeta): void {
    if (!this.isSecure(meta)) throw new IpcError('The Vault opens only over HTTPS or on localhost. This page came over plain HTTP.', 'insecure');
  }

  /** Throws unless the person sent this. `passphrase`: the one given with this very command. */
  async requirePerson(meta: InvokeMeta, level: PersonLevel, passphrase?: string): Promise<void> {
    this.refuseOrchestrator(meta);
    this.requireSecure(meta);
    if (level === 'approve') {
      if (this.o.web && !this.hasProof(meta)) throw new IpcError("Enter the Vault's passphrase in this tab first.", 'needs_proof');
      return;
    }
    if (!passphrase) throw new IpcError("This needs the Vault's passphrase.", 'needs_passphrase');
    await this.o.vault.checkPassphrase(passphrase);
  }

  /** Checks the passphrase and gives the tab that sent it a new proof, which replaces the one it had. */
  async confirmTab(meta: InvokeMeta, passphrase: string): Promise<VaultTabConfirmed> {
    this.refuseOrchestrator(meta);
    this.requireSecure(meta);
    const { tab } = meta;
    if (!this.o.web || !tab) throw new IpcError('Only a browser tab on an oIDE server needs this.', 'unavailable');
    const { locks } = this;
    await this.o.vault.checkPassphrase(passphrase);
    if (locks !== this.locks) throw new IpcError('The Vault was locked in the meantime.', 'locked');
    const proof = randomBytes(32);
    const now = this.now();
    const validUntil = now + TAB_PROOF.validMs;
    this.proofs.set(tab, { proof, validUntil, ...(this.connected.has(tab) ? {} : { awaySince: now }) });
    return { proof: proof.toString('base64url'), validUntil };
  }

  /** The web server: this tab has its event stream now, or lost it. */
  tab(id: string, connected: boolean): void {
    // First, so that one that was away too long does not get its proof back.
    const known = this.current(id);
    if (connected) this.connected.add(id);
    else this.connected.delete(id);
    if (known) known.awaySince = connected ? undefined : this.now();
  }

  /** For what needs no passphrase either: looking at requests and access, denying and revoking. */
  refuseOrchestrator(meta: InvokeMeta): void {
    if (meta.senderId === ORCHESTRATOR_SENDER.senderId || meta.frameUrl === ORCHESTRATOR_SENDER.frameUrl) {
      throw new IpcError("The Vault is the person's alone: the orchestrator cannot do this.", 'forbidden');
    }
  }

  private hasProof({ tab, vaultProof }: InvokeMeta): boolean {
    const known = tab ? this.current(tab) : undefined;
    if (!known || !vaultProof) return false;
    const given = Buffer.from(vaultProof, 'base64url');
    return given.length === known.proof.length && timingSafeEqual(given, known.proof);
  }

  /** The tab's proof while it counts; one that is over is dropped. */
  private current(tab: string): TabProof | undefined {
    const known = this.proofs.get(tab);
    if (!known) return undefined;
    const now = this.now();
    if (now < known.validUntil && (known.awaySince === undefined || now - known.awaySince <= TAB_PROOF.awayMs)) return known;
    this.proofs.delete(tab);
    return undefined;
  }
}
