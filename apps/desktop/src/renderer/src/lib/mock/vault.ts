import type { CommandInput, CommandName, CommandOutput, EventName, EventPayload, VaultEntrySummary, VaultStatus } from '@oide/protocol';

type VaultHandlers = { [K in CommandName]?: (input: CommandInput<K>) => CommandOutput<K> };

/**
 * dev:web's Vault (wiki screen-vault.md): none at first, `?vault=locked` or `unlocked` one made earlier, `?vault=insecure`
 * a server without HTTPS. Any passphrase opens it. It keeps the names of what is added and no value.
 */
export function vaultMock(search: string, emit: <E extends EventName>(event: E, payload: EventPayload<E>) => void): VaultHandlers {
  const mode = new URLSearchParams(search).get('vault');
  const runningSince = Date.now() - 20 * 60_000;
  const locked = (): VaultStatus => ({ state: 'locked', runningSince });
  const unlocked = () => ({ state: 'unlocked' as const, runningSince, unlockedSince: Date.now() });
  let status: VaultStatus = mode === 'locked' ? locked() : mode === 'unlocked' ? unlocked() : { state: 'none', runningSince };
  let entries: VaultEntrySummary[] = [];
  const set = <S extends VaultStatus>(next: S): S => {
    status = next;
    emit('vault.changed', next);
    return next;
  };
  const add = (entry: Pick<VaultEntrySummary, 'kind' | 'name'> & Partial<VaultEntrySummary>): VaultEntrySummary => {
    const now = Date.now();
    const made = { note: '', hosts: [], commands: [], ...entry, id: `mock-entry-${entries.length + 1}`, createdAt: now, updatedAt: now };
    entries = [...entries, made];
    emit('vault.entryChanged', { id: made.id });
    return made;
  };
  const publicKey = 'ssh-ed25519 AAAAC3MockKeyOnly oide-vault';
  return {
    'vault.status': () => (mode === 'insecure' ? { ...status, refused: 'insecure' } : status),
    'vault.create': () => ({ recoveryCode: 'EXMP-4K7T-9QWD-2MRV-H6XC-PZ3N-8YLF-J5BA', status: set(unlocked()) }),
    'vault.unlock': () => ({ ...set(unlocked()), agents: { carryOn: 0, needAnswer: 0 } }),
    'vault.lock': () => set(locked()),
    'vault.listEntries': () => ({ entries, damaged: [] }),
    'vault.addEntry': ({ value, ...rest }) => add({ ...rest, kind: value.kind, ...(value.kind === 'ssh-key' ? { publicKey } : {}) }),
    'vault.makeSshKey': (input) => add({ ...input, kind: 'ssh-key', publicKey }),
    'vault.listAccess': () => ({ access: [], damaged: [] }),
    'vault.listUses': () => [],
    'vault.listRequests': () => [],
    'vault.listReasons': () => [],
    'vault.listSystem': () => ({ entries: [], damaged: [], movable: [] }),
  };
}
