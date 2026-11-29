import type { OverlapWarning } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { toast } from '../../stores/ui';
import { openDiverged } from './DivergedDialog';
import { isDiverged, isDivergedPullError, isPushRejectedError, type SyncAction } from './model';
import { useGit } from './gitStore';

/**
 * Pull / Push / Fetch for a project's main checkout. These are the only remote git commands.
 * `from` tells main where Pull was clicked (Projects sidebar or Source control, telemetry only).
 */
export async function runSync(projectId: string, action: SyncAction, from: 'sidebar' | 'source-control' = 'source-control'): Promise<void> {
  // Diverged: a fast-forward pull and a plain push would both only fail; ask how to combine them
  // instead (the dialog pushes afterwards, checked by default).
  if ((action === 'Pull' || action === 'Push') && isDiverged(useGit.getState().byProject[projectId]?.sync)) {
    openDiverged(projectId, from);
    return;
  }
  try {
    const before = useGit.getState().byProject[projectId]?.sync?.behind ?? 0;
    const sync =
      action === 'Pull'
        ? await oide.invoke('git.pull', { projectId, from })
        : await oide.invoke(action === 'Push' ? 'git.push' : 'git.fetch', { projectId });
    useGit.getState().patch(projectId, { sync });
    if (action === 'Fetch') toast(sync.behind ? `Fetched: ${sync.behind} new on ${sync.upstream ?? 'origin'}` : 'Fetched: up to date', 'info');
    if (action === 'Pull') {
      // Same toast from the sidebar and Source control: one confirmation per successful pull.
      toast(before > 0 ? `Pulled ${before} ${before === 1 ? 'commit' : 'commits'} on ${sync.branch}` : `Up to date on ${sync.branch}`, 'success');
    }
    if (action === 'Push') toast(`Pushed ${sync.branch}`, 'success');
    void useGit.getState().load(projectId);
  } catch (err) {
    const message = ipcErrorMessage(err);
    if (action === 'Pull' && isDivergedPullError(message)) {
      // The sync state was stale (no fetch yet): same way out as above, offered from the toast.
      void useGit.getState().load(projectId);
      toast("Pull failed: your branch and its upstream have diverged, so it can't fast-forward.", 'error', {
        key: `pull-diverged:${projectId}`,
        action: { label: 'Rebase or merge…', run: () => openDiverged(projectId, from) },
      });
      return;
    }
    if (action === 'Push' && isPushRejectedError(message)) {
      // The upstream moved since the last fetch: fetch, then offer the way to combine both sides.
      const sync = await oide.invoke('git.fetch', { projectId }).catch(() => undefined);
      if (sync) useGit.getState().patch(projectId, { sync });
      void useGit.getState().load(projectId);
      const branch = sync?.branch ?? 'this branch';
      const upstream = sync?.upstream ?? 'its upstream';
      if (sync && isDiverged(sync)) {
        toast(`Push failed: ${upstream} has ${sync.behind} new ${sync.behind === 1 ? 'commit' : 'commits'} that ${branch} doesn't. Combine them, then push.`, 'error', {
          key: `push-rejected:${projectId}`,
          action: { label: 'Rebase or merge…', run: () => openDiverged(projectId, from) },
        });
      } else if (sync && sync.behind > 0) {
        toast(`Push failed: ${upstream} has ${sync.behind} new ${sync.behind === 1 ? 'commit' : 'commits'}. Pull them first.`, 'error', {
          key: `push-rejected:${projectId}`,
          action: { label: 'Pull', run: () => void runSync(projectId, 'Pull', from) },
        });
      } else toast(`Push failed: ${message}`, 'error');
      return;
    }
    toast(`${action} failed: ${message}`, 'error');
  }
}

/** "Ask an agent to reconcile": spawns an agent on a new worktree from the first branch. */
export async function reconcile(o: Pick<OverlapWarning, 'projectId' | 'agentIds'>): Promise<boolean> {
  try {
    const spawned = await oide.invoke('git.reconcile', { projectId: o.projectId, agentIds: o.agentIds });
    for (const a of spawned) useAgents.getState().applySummary(a);
    toast(spawned[0] ? `Started "${spawned[0].title}"` : 'Reconcile agent started', 'success');
    return true;
  } catch (err) {
    toast(`Couldn't start a reconcile agent: ${ipcErrorMessage(err)}`, 'error');
    return false;
  }
}

export async function revealFolder(path: string): Promise<void> {
  try {
    await oide.invoke('shell.revealPath', { path });
  } catch (err) {
    toast(`Couldn't open the folder: ${ipcErrorMessage(err)}`, 'error');
  }
}

/** Remove an agent's worktree (and the agent record), or prune an orphaned one. */
export async function removeWorktree(projectId: string, agentId: string | undefined): Promise<void> {
  try {
    if (agentId) await oide.invoke('agents.remove', { agentId, deleteWorktree: true });
    else await oide.invoke('git.pruneOrphans', { projectId });
    if (agentId) useAgents.getState().remove(agentId);
    toast('Worktree removed', 'success');
  } catch (err) {
    toast(`Couldn't remove the worktree: ${ipcErrorMessage(err)}`, 'error');
  } finally {
    void useGit.getState().load(projectId);
  }
}
