import { SecretsLockedError, type SecretStore as HostSecretStore } from '@oide/extension-host';
import type { CustomServer, VaultSystemKind } from '@oide/protocol';
import { VaultError, type SecretStore, type VaultStore, type VaultSystemUser } from '@oide/store';
import { IpcError } from '../ipc/router.js';
import type { VaultMoveItem, VaultSystemSource } from '../services/vault/move.js';

/**
 * What the person's own MCP servers need: OAuth tokens and the registered client, a header token, and secret variables. This
 * is the only file that knows where they are (`test/model-keys-one-place.test.ts`): in `SecretStore`, or, once the person
 * moved them, in the Vault (wiki vault.md › System entries). Everything of one server is one entry there. From then on
 * `SecretStore` is not read any more for them, as with the model keys.
 *
 * `packages/extension-host` reads and writes through `HostSecretStore` and cannot tell the two apart. Keys here are
 * `mcp:<server id>/<part>`; `hostSecretAdapter` makes them out of the package's `custom/<server id>/<part>`.
 */
const PREFIX = 'mcp:';
const entryId = (serverId: string) => `${PREFIX}${serverId}`;

/** The entry, and the part in it with what separates the two, so that no key is changed on its way. */
function split(key: string): { id: string; part: string } {
  const known = /^(mcp:.+?)(\/(?:oauth\/(?:tokens|client|discovery)|header|origin|env\/[^/]+))$/.exec(key) ?? /^(mcp:[^/:]*)(.*)$/s.exec(key);
  return { id: known?.[1] ?? key, part: known?.[2] ?? '' };
}

/** Of no use to anyone without a token: which address it is for, and what the server says about its sign-in. */
const NO_SECRET = /^\/(?:origin|oauth\/discovery)$/;
/** A server gives these only once, so they are kept until the unlock. What the person types they can type again. */
const FROM_SERVER = /^\/(?:origin|oauth\/.+)$/;
/**
 * A sign-in begins with these. The others only add to an entry: when there is none, the person removed the server or its
 * token while a refresh or a sign-in was under way, and it must not come back.
 */
const BEGINS = /^\/(?:oauth\/discovery|header|env\/.+)$/;

export interface McpTokensOptions {
  secrets: SecretStore;
  vault: VaultStore;
  servers: () => readonly Pick<CustomServer, 'id' | 'name'>[];
  /** Each value that was read from the Vault, for the log redactor; `SecretStore` does it itself. */
  onRead?: (value: string) => void;
  /** Something was saved or deleted. */
  changed?: () => void;
  log?: (message: string, detail: unknown) => void;
}

type Values = Record<string, string>;

export class McpTokens implements VaultSystemSource, HostSecretStore {
  readonly kind: VaultSystemKind = 'mcp-tokens';
  /**
   * What a server gave while the Vault was locked, by entry and part. Only in memory: there is no key to encrypt it with.
   * It is written at the unlock, and lost when oIDE stops before that.
   */
  private readonly kept = new Map<string, Values>();
  /**
   * What the Vault was last seen to have. While it is locked any program can delete the rows that say so, and a token that is
   * being refreshed must not go to `SecretStore` then.
   */
  private readonly entries = new Set<string>();
  private moved = false;
  /** Had an entry in a Vault that is gone: a refresh that began with it saves nothing. A new sign-in does. */
  private readonly ended = new Set<string>();

  constructor(private readonly o: McpTokensOptions) {}

  // ---------------------------------------------------------------- the host package's side (`HostSecretStore`)

  get(key: string): string | undefined {
    const { id, part } = split(key);
    if (!this.inVault(id)) return this.savesTo() === 'vault' ? undefined : this.o.secrets.get(key);
    this.requireOpen(id);
    const value = this.read(id)?.[part];
    if (value !== undefined) this.o.onRead?.(value);
    return value;
  }

  set(key: string, value: string): void {
    const { id, part } = split(key);
    if (!this.savesToVault(id)) {
      if (this.ended.has(id) && !BEGINS.test(part)) return;
      this.ended.delete(id);
      return this.o.secrets.set(key, value);
    }
    if (!BEGINS.test(part) && !this.inVault(id)) return;
    if (this.o.vault.state() !== 'open') {
      if (!FROM_SERVER.test(part)) throw this.locked(id);
      this.kept.set(id, { ...this.kept.get(id), [part]: value });
      return;
    }
    const values = this.read(id) ?? {};
    if (values[part] !== value) this.write(id, { ...values, [part]: value });
  }

  delete(key: string): void {
    const { id, part } = split(key);
    if (this.inVault(id)) {
      this.requireOpen(id);
      const { [part]: gone, ...rest } = this.read(id) ?? {};
      if (gone !== undefined) {
        if (Object.keys(rest).some((p) => !NO_SECRET.test(p))) this.write(id, rest);
        else this.forget(id);
      }
    }
    this.o.secrets.delete(key);
  }

  /** Wherever it is. Also while the Vault is locked. */
  deleteServer(serverId: string): void {
    this.forget(entryId(serverId));
  }

  // ---------------------------------------------------------------- for the rest of main

  /** Where the next token that is entered goes. */
  savesTo(): 'secrets' | 'vault' {
    const state = this.o.vault.state();
    if (state === 'none') this.vaultGone();
    // Open, the Vault's log knows. Locked, only a row says so.
    else this.moved = this.o.vault.hasMoved(this.kind) || (state === 'locked' && this.moved);
    return this.moved ? 'vault' : 'secrets';
  }

  /** Whether a token or variable of this server is written to the Vault. */
  savesToVaultFor(serverId: string): boolean {
    return this.savesToVault(entryId(serverId));
  }

  /** The Vault has something of this server. Also while it is locked. */
  has(serverId: string): boolean {
    return this.inVault(entryId(serverId));
  }

  /** The Vault has something of this server, and nobody can read it before the unlock. */
  isLocked(serverId: string): boolean {
    return this.o.vault.state() === 'locked' && this.has(serverId);
  }

  /** An agent starts with this server: the Vault logs it. A damaged entry holds nothing to use, so the agent goes without. */
  startedWith(serverId: string, agent: VaultSystemUser): void {
    const id = entryId(serverId);
    if (!this.inVault(id)) return;
    this.requireOpen(id);
    if (this.read(id)) this.o.vault.useSystem(id, agent);
  }

  /** The Vault was unlocked, locked or removed. Now what was kept is written, or it is of no use any more. */
  vaultChanged(): void {
    this.savesTo();
    for (const { id } of this.o.servers()) this.inVault(entryId(id));
    if (this.o.vault.state() !== 'open') return;
    for (const id of [...this.kept.keys()]) this.settle(id);
  }

  // ---------------------------------------------------------------- the Vault's side (`VaultSystem`)

  owns(systemId: string): boolean {
    return systemId.startsWith(PREFIX);
  }

  /** The server's name now, which may have changed since its token was saved. */
  nameOf(systemId: string): string | undefined {
    return this.o.servers().find((s) => entryId(s.id) === systemId)?.name;
  }

  remove(systemId: string): void {
    this.forget(systemId);
  }

  /** What is still in `SecretStore`: also of a server that is gone, which nothing else would ever delete. */
  toMove(): Array<{ id: string; name: string }> {
    return [...this.outside()].filter(([, parts]) => parts.some((p) => !NO_SECRET.test(p))).map(([id]) => ({ id, name: this.nameOf(id) ?? id.slice(PREFIX.length) }));
  }

  items(): VaultMoveItem[] {
    const outside = this.outside();
    return this.toMove().map(({ id, name }) => {
      const values: Values = {};
      for (const part of outside.get(id)!) {
        let value: string | undefined;
        try {
          value = this.o.secrets.get(id + part);
        } catch {
          // Not what went wrong: it could quote the store.
        }
        if (value === undefined) throw new IpcError(`What oIDE keeps for the MCP server ${name} cannot be read. Remove the server in the Marketplace and add it again, then move the tokens.`, 'unreadable');
        values[part] = value;
      }
      return { id, name, values };
    });
  }

  leftovers(): string[] {
    return this.o.secrets.keys(PREFIX);
  }

  // ---------------------------------------------------------------- inside

  private outside(): Map<string, string[]> {
    const parts = new Map<string, string[]>();
    for (const key of this.leftovers()) {
      const { id, part } = split(key);
      parts.set(id, [...(parts.get(id) ?? []), part]);
    }
    return parts;
  }

  private inVault(id: string): boolean {
    const state = this.o.vault.state();
    if (state === 'none') this.vaultGone();
    else if (this.o.vault.hasSystem(id)) this.entries.add(id);
    else if (state === 'open') this.entries.delete(id);
    return this.kept.has(id) || this.entries.has(id);
  }

  private vaultGone(): void {
    for (const id of [...this.entries, ...this.kept.keys()]) this.ended.add(id);
    this.entries.clear();
    this.kept.clear();
    this.moved = false;
  }

  private savesToVault(id: string): boolean {
    return this.savesTo() === 'vault' || this.inVault(id);
  }

  private locked(id: string): SecretsLockedError {
    const name = this.nameOf(id);
    return new SecretsLockedError(`${name === undefined ? 'What this MCP server needs' : `What the MCP server ${name} needs`} is kept in oIDE's Vault, which is locked. The person has to unlock the Vault in oIDE first.`);
  }

  private requireOpen(id: string): void {
    if (this.o.vault.state() !== 'open') throw this.locked(id);
  }

  /** With what was kept for it, which is newer. Undefined when there is nothing that can be read: the person has to sign in or enter it again. */
  private read(id: string): Values | undefined {
    this.settle(id);
    const [stored, kept] = [this.stored(id), this.kept.get(id)];
    return stored || kept ? { ...stored, ...kept } : undefined;
  }

  /** Undefined for a damaged one too. */
  private stored(id: string): Values | undefined {
    if (!this.o.vault.hasSystem(id)) return undefined;
    try {
      return this.o.vault.readSystem(id).values;
    } catch (e) {
      if (e instanceof VaultError && e.code === 'damaged') return undefined;
      throw e;
    }
  }

  /** Writes what was kept, if the Vault is open. When that fails it stays in memory, where `read` finds it. */
  private settle(id: string): void {
    const kept = this.kept.get(id);
    if (!kept || this.o.vault.state() !== 'open') return;
    try {
      const stored = this.stored(id);
      // A refreshed token alone does not mend an entry that got damaged meanwhile: without its address it is never sent.
      if (!stored && !Object.keys(kept).some((p) => BEGINS.test(p))) this.kept.delete(id);
      else this.write(id, { ...stored, ...kept });
    } catch (e) {
      this.o.log?.('a new MCP token could not be written to the Vault; it stays in memory', (e as Error).message);
    }
  }

  /** `values` has what was kept too (`read`), so that is done with: later it would replace something newer. */
  private write(id: string, values: Values): void {
    this.o.vault.change(() => {
      this.o.vault.putSystem(id, { name: this.nameOf(id) ?? id.slice(PREFIX.length), values });
      this.deleteSecrets(id);
    });
    this.kept.delete(id);
    this.o.changed?.();
  }

  private forget(id: string): void {
    this.kept.delete(id);
    this.entries.delete(id);
    this.o.vault.removeSystem(id);
    this.deleteSecrets(id);
    this.o.changed?.();
  }

  private deleteSecrets(id: string): void {
    for (const key of this.leftovers()) if (split(key).id === id) this.o.secrets.delete(key);
  }
}
