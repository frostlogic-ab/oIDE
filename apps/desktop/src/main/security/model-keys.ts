import { createHash } from 'node:crypto';
import type { CustomModel, VaultSystemKind } from '@oide/protocol';
import { VaultError, type SecretStore, type VaultStore, type VaultSystemUser } from '@oide/store';
import { IpcError } from '../ipc/router.js';
import type { VaultMoveItem, VaultSystemSource } from '../services/vault/move.js';

/**
 * Custom model keys are bound to what they were entered for (review-security SEC-09, SEC-30): the
 * endpoint origin, the provider and the model's whole `extraEnv` (a proxy, a CA bundle or
 * `NODE_TLS_REJECT_UNAUTHORIZED` would otherwise let the key leave through the same origin). A key
 * is only handed out (to "Test connection" or an agent's env) while all three are unchanged;
 * changing any of them, through `saveCustomModel` or a raw `settings.update`, makes the key
 * unusable until the user enters it again. Keys stored before SEC-30 (origin only) must be
 * entered again.
 *
 * This is the only file that knows where a key is (`test/model-keys-one-place.test.ts`): in `SecretStore`, or, once the
 * person moved the model keys, in the Vault (wiki vault.md › System entries). From then on `SecretStore` is not read any
 * more: a key that is still in it counts as not saved until it is moved too.
 */
const modelKey = (id: string) => `model:${id}`;
const bindingKey = (id: string) => `model:${id}:binding`;
const PREFIX = 'model:';
const NOT_A_KEY = /:(?:binding|origin)$/;
/** Pre-SEC-30 slot (origin only); never read, deleted with the key. */
const legacyOriginKey = (id: string) => `model:${id}:origin`;

/** The origin a key is bound to: the base URL's origin, or the provider for cloud providers. */
export function endpointOrigin(model: Pick<CustomModel, 'provider' | 'baseUrl'>): string | undefined {
  if (model.provider === 'bedrock' || model.provider === 'vertex') return `provider:${model.provider}`;
  try {
    return new URL(model.baseUrl ?? '').origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/** SHA-256 over origin, provider and the sorted `extraEnv` (names and values); undefined without an origin. */
export function modelBinding(model: Pick<CustomModel, 'provider' | 'baseUrl' | 'extraEnv'>): string | undefined {
  const origin = endpointOrigin(model);
  if (!origin) return undefined;
  const env = Object.entries(model.extraEnv ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256')
    .update(JSON.stringify(['oide-model-key/v1', origin, model.provider, env]))
    .digest('hex');
}

/** `locked`: there is a key, but nobody can read it before the Vault is unlocked. `none`: also one that was entered for another endpoint. */
export type ModelKeyState = 'none' | 'ready' | 'locked' | 'damaged';

export interface ModelKeysOptions {
  secrets: SecretStore;
  vault: VaultStore;
  models: () => readonly CustomModel[];
  /** Each key that was read from the Vault, for the log redactor; `SecretStore` does it itself. */
  onRead?: (key: string) => void;
  /** A key was saved or deleted. */
  changed?: () => void;
}

const LOCKED = "This model's key is in the Vault. Unlock the Vault first.";
const DAMAGED = "This model's key in the Vault cannot be read. Enter it again in Settings › Models.";

export class ModelKeys implements VaultSystemSource {
  readonly kind: VaultSystemKind = 'model-keys';

  constructor(private readonly o: ModelKeysOptions) {}

  /** Whether the model has a key it may use. While the Vault is locked that is not known for sure: a moved key counts. */
  has(model: CustomModel): boolean {
    const { state } = this.look(model);
    return state === 'ready' || state === 'locked';
  }

  state(model: CustomModel): ModelKeyState {
    return this.look(model).state;
  }

  /** The key, only while origin, provider and extraEnv are exactly what it was entered for. The Vault logs who it is for. */
  use(model: CustomModel, agent?: VaultSystemUser): string | undefined {
    const { state, key, inVault } = this.look(model);
    if (state === 'locked') throw new IpcError(LOCKED, 'locked');
    if (state === 'damaged') throw new IpcError(DAMAGED, 'damaged');
    if (key !== undefined && inVault) {
      this.o.vault.useSystem(modelKey(model.id), agent);
      this.o.onRead?.(key);
    }
    return key;
  }

  /** Where the next key that is entered goes. */
  savesTo(): 'secrets' | 'vault' {
    return this.o.vault.hasMoved(this.kind) ? 'vault' : 'secrets';
  }

  /** Whether `save` for this model writes to the Vault: also a new key for one that is there already. */
  savesToVault(id: string): boolean {
    return this.savesTo() === 'vault' || this.o.vault.hasSystem(modelKey(id));
  }

  save(model: CustomModel, key: string): void {
    const binding = modelBinding(model);
    if (!binding) throw new IpcError('Add a valid base URL before saving a key.', 'invalid_input');
    const { secrets, vault } = this.o;
    if (this.savesToVault(model.id)) {
      if (vault.state() !== 'open') throw new IpcError('Model keys are kept in the Vault. Unlock the Vault to save this one.', 'locked');
      vault.change(() => {
        vault.putSystem(modelKey(model.id), { name: nameOf(model), values: { key, binding } });
        this.deleteSecrets(model.id);
      });
    } else {
      secrets.set(modelKey(model.id), key);
      secrets.set(bindingKey(model.id), binding);
      secrets.delete(legacyOriginKey(model.id));
    }
    this.o.changed?.();
  }

  /** Wherever it is. Also while the Vault is locked. */
  delete(id: string): void {
    this.o.vault.removeSystem(modelKey(id));
    this.deleteSecrets(id);
    this.o.changed?.();
  }

  // ---------------------------------------------------------------- the Vault's side (`VaultSystem`)

  owns(systemId: string): boolean {
    return systemId.startsWith(PREFIX);
  }

  /** The model's name now, which may have changed since its key was saved. */
  nameOf(systemId: string): string | undefined {
    const model = this.o.models().find((m) => modelKey(m.id) === systemId);
    return model && nameOf(model);
  }

  remove(systemId: string): void {
    this.delete(systemId.slice(PREFIX.length));
  }

  /** What is still in `SecretStore`: also the key of a model that is gone, which nothing else would ever delete. */
  toMove(): Array<{ id: string; name: string }> {
    return this.o.secrets
      .keys(PREFIX)
      .filter((k) => !NOT_A_KEY.test(k))
      .map((id) => ({ id, name: this.nameOf(id) ?? id.slice(PREFIX.length) }));
  }

  items(): VaultMoveItem[] {
    const { secrets } = this.o;
    return this.toMove().map(({ id, name }) => {
      const modelId = id.slice(PREFIX.length);
      const unreadable = () => new IpcError(`The key of ${name} cannot be read. Enter it again in Settings › Models, or remove the model, then move the keys.`, 'unreadable');
      let key: string | undefined;
      let binding: string | undefined;
      try {
        key = secrets.get(id);
        // Without it the key would be of no use, so it must not get lost on the way either.
        binding = secrets.get(bindingKey(modelId));
      } catch {
        // Not what went wrong: it could quote the store.
        throw unreadable();
      }
      if (key === undefined) throw unreadable();
      return { id, name, values: { key, ...(binding === undefined ? {} : { binding }) } };
    });
  }

  /** With what a deleted key left behind. */
  leftovers(): string[] {
    return this.o.secrets.keys(PREFIX);
  }

  private look(model: CustomModel): { state: ModelKeyState; key?: string; inVault?: true } {
    const { secrets, vault } = this.o;
    const id = modelKey(model.id);
    let found: { key?: string; binding?: string };
    let inVault = false;
    if (vault.hasSystem(id)) {
      const state = vault.state();
      if (state !== 'open') return { state: state === 'locked' ? 'locked' : 'none' };
      inVault = true;
      try {
        found = vault.readSystem(id).values;
      } catch (e) {
        if (e instanceof VaultError && e.code === 'damaged') return { state: 'damaged' };
        throw e;
      }
    } else if (this.savesTo() === 'vault') return { state: 'none' };
    else {
      const key = secrets.get(id);
      found = key === undefined ? {} : { key, binding: secrets.get(bindingKey(model.id)) };
    }
    const now = modelBinding(model);
    if (found.key === undefined || found.binding === undefined || found.binding !== now) return { state: 'none' };
    return { state: 'ready', key: found.key, ...(inVault ? { inVault: true as const } : {}) };
  }

  private deleteSecrets(id: string): void {
    for (const key of [modelKey(id), bindingKey(id), legacyOriginKey(id)]) this.o.secrets.delete(key);
  }
}

const nameOf = (model: CustomModel): string => model.name.trim() || model.id;
