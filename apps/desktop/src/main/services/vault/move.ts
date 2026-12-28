import { isDeepStrictEqual } from 'node:util';
import type { VaultMoved, VaultSystemEntry, VaultSystemKind, VaultSystemList } from '@oide/protocol';
import { VaultError, type SecretStore, type VaultStore } from '@oide/store';
import { IpcError } from '../../ipc/router.js';

/** One thing to move: the id and the name of its system entry in the Vault, and the secret values it will hold. */
export interface VaultMoveItem {
  id: string;
  name: string;
  values: Record<string, string>;
}

/** One kind of secret that oIDE keeps for itself: the module that alone knows where those secrets are. */
export interface VaultSystemSource {
  readonly kind: VaultSystemKind;
  /** Whether this system entry is one of its own. */
  owns(systemId: string): boolean;
  /** The name now; undefined when what it was for is gone. */
  nameOf(systemId: string): string | undefined;
  /** What is still outside the Vault, without reading a value. */
  toMove(): Array<{ id: string; name: string }>;
  /** The same, with the values. Throws when one cannot be read: then nothing is moved. */
  items(): VaultMoveItem[];
  /** Every key of this kind in `SecretStore`, also of what is no secret itself. All are deleted by the move. */
  leftovers(): string[];
  remove(systemId: string): void;
}

export interface VaultSystemOptions {
  store: VaultStore;
  secrets: SecretStore;
  sources: readonly VaultSystemSource[];
  /** Tells every window and tab to read the list again. */
  changed: () => void;
}

/**
 * What oIDE keeps in the Vault for itself (wiki vault.md › System entries): the list for the person, and the move into the
 * Vault, which only they start. No agent reaches any of this: `VaultAccess` and `VaultAsks` know the person's entries only.
 */
export class VaultSystem {
  constructor(private readonly o: VaultSystemOptions) {}

  list(): VaultSystemList {
    const { entries, damaged } = this.o.store.listSystem();
    const { systemUses } = this.o.store.log.seen();
    return {
      entries: entries.flatMap(({ id, name, at }): VaultSystemEntry[] => {
        const source = this.sourceOf(id);
        const lastUse = systemUses.get(id)?.at;
        return source ? [{ id, kind: source.kind, name: source.nameOf(id) ?? name, at, ...(lastUse === undefined ? {} : { lastUse }) }] : [];
      }),
      damaged: damaged.flatMap((id) => {
        const source = this.sourceOf(id);
        const name = source?.nameOf(id);
        return source ? [{ id, ...(name === undefined ? {} : { name }) }] : [];
      }),
      movable: this.o.sources.flatMap((s) => {
        const names = s.toMove().map((i) => i.name);
        return names.length ? [{ kind: s.kind, names }] : [];
      }),
    };
  }

  moveIn(kind: VaultSystemKind): VaultMoved {
    const source = this.o.sources.find((s) => s.kind === kind);
    if (!source) throw new IpcError('There is nothing of this kind to move.', 'not_found');
    const moved = moveIntoVault(this.o.store, this.o.secrets, source);
    this.o.changed();
    return { moved };
  }

  remove(id: string): void {
    const source = this.sourceOf(id);
    const { entries, damaged } = this.o.store.listSystem();
    if (!source || !(damaged.includes(id) || entries.some((e) => e.id === id))) throw new IpcError('There is no such entry in the Vault.', 'not_found');
    source.remove(id);
    this.o.changed();
  }

  private sourceOf(id: string): VaultSystemSource | undefined {
    return this.o.sources.find((s) => s.owns(id));
  }
}

/**
 * Moves every secret of a kind from `SecretStore` into the Vault: write, read back and compare, then delete. Both are
 * tables of one database, so it is one transaction: when oIDE stops at any point, or a step fails, either every secret is
 * still where it was or every one is in the Vault. From then on new ones go there too (`hasMoved`).
 *
 * An entry the Vault has already stays as it is, and only the copy outside it goes; but a damaged one is written anew.
 */
export function moveIntoVault(store: VaultStore, secrets: SecretStore, source: VaultSystemSource): number {
  // Before anything is read: a locked Vault or none.
  store.listSystem();
  return store.change(() => {
    const items = source.items();
    const written = items.filter(({ id }) => !readable(store, id));
    for (const { id, name, values } of written) store.putSystem(id, { name, values });
    for (const { id, values } of written) {
      if (!isDeepStrictEqual(store.readSystem(id).values, values)) throw new IpcError('A key could not be read back from the Vault. Nothing was moved.', 'damaged');
    }
    for (const key of source.leftovers()) secrets.delete(key);
    if (source.leftovers().length) throw new IpcError('The old copies could not be deleted. Nothing was moved.', 'damaged');
    store.setMoved(source.kind);
    return items.length;
  });
}

function readable(store: VaultStore, id: string): boolean {
  if (!store.hasSystem(id)) return false;
  try {
    store.readSystem(id);
    return true;
  } catch (e) {
    if (e instanceof VaultError && e.code === 'damaged') return false;
    throw e;
  }
}
