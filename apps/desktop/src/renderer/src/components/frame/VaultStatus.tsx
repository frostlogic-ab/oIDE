import { StatusDot } from '@oide/ui';
import { useAgents } from '../../stores/agents';
import { openVaultDialog, useVault } from '../../stores/vault';
import { vaultWaiters } from '../../stores/vaultRequests';

/** How many agents wait for the locked Vault, in any project; undefined while it is not locked, or there is none. */
export function useVaultLocked(): number | undefined {
  const locked = useVault((s) => s.status?.state === 'locked');
  const waiting = useAgents((s) => (locked ? vaultWaiters(s.byId).length : 0));
  return locked ? waiting : undefined;
}

/** "Vault locked · 3 waiting": on every screen, since the agents stand still until someone unlocks it. Not when nobody waits. */
export function VaultStatus() {
  const waiting = useVaultLocked();
  if (!waiting) return null;
  return (
    <button
      type="button"
      title="Unlock the vault"
      onClick={() => openVaultDialog('unlock')}
      className="shrink-0 h-[22px] flex items-center gap-1.5 px-1.5 border-0 rounded-[5px] bg-transparent text-warn text-[11.5px] hover:bg-selected focus-visible:bg-selected"
      data-testid="status-vault"
    >
      <StatusDot color="var(--color-warn)" size={6} />
      Vault locked · {waiting} waiting
    </button>
  );
}
