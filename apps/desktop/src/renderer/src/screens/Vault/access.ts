import type { VaultAccessInfo, VaultAccessListed, VaultEntrySummary } from '@oide/protocol';

/** The words of the tab Access. Pure. */

/** Whose access it is. */
export const holderText = ({ holder }: Pick<VaultAccessInfo, 'holder'>): string => (holder.kind === 'project' ? `All agents in ${holder.name}` : holder.name);

export const HOW_TEXT: Record<VaultAccessInfo['how'], string> = { once: 'Once', session: 'This session', always: 'Always' };

/** Whether an agent's session or always access, or that of its project, lets `agent` in without the access that is `gone`. */
function stillIn(access: readonly VaultAccessInfo[], gone: VaultAccessInfo): VaultAccessInfo | undefined {
  const { holder } = gone;
  if (holder.kind === 'project') return undefined;
  return access.find((a) => a.id !== gone.id && a.entry === gone.entry && a.how !== 'once' && a.holder.id === (a.holder.kind === 'agent' ? holder.id : holder.projectId));
}

/** What a revoke did: who lost access, or what still lets them in, and how much was closed. `access`: all there was before it. */
export function revokedText(entry: Pick<VaultEntrySummary, 'name' | 'kind'>, gone: VaultAccessInfo, access: readonly VaultAccessInfo[], closed: number): string {
  const who = holderText(gone);
  const other = stillIn(access, gone);
  const keeps = other && (other.holder.kind === 'project' ? `${holderText(other)} still have access.` : `It still has access: ${HOW_TEXT[other.how].toLowerCase()}.`);
  const own = gone.holder.kind === 'project' && access.some((a) => a.entry === gone.entry && a.holder.kind === 'agent' && a.holder.projectId === gone.holder.id);
  const lost = keeps ? `This access of ${who} to ${entry.name} is revoked. ${keeps}` : `${who} can no longer use ${entry.name}.${own ? ' Agents with access of their own keep it.' : ''}`;
  if (!closed) return lost;
  const what = entry.kind === 'ssh-key' ? (closed === 1 ? 'SSH connection was closed' : 'SSH connections were closed') : closed === 1 ? 'use under way was stopped' : 'uses under way were stopped';
  return `${lost} ${closed} ${what}.`;
}

/** What the only use of `once` access is for. */
export function onceText({ use }: Pick<VaultAccessListed, 'use'>): string | undefined {
  if (!use) return undefined;
  return 'command' in use ? use.command : 'url' in use ? `${use.method} ${use.url}` : use.host;
}

/** What a message is about (`vaultToast`): the access of this agent or project to this entry. */
export const aboutAccess = ({ entry, holder }: VaultAccessInfo): string => `${entry}|${holder.id}`;
