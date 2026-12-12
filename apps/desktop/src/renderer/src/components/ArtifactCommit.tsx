/**
 * Commit for the work of an artifact agent on a repo artifact (`<repo>/.oide/artifacts/<slug>`):
 * its changes land in the project folder uncommitted, and oIDE commits them only when the user asks.
 * Shared by the Wall tile and the artifact's Agent panel.
 */
import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import type { ArtifactRepoState } from '@oide/protocol';
import { Button } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../lib/bridge';
import { toast } from '../stores/ui';

/** Repo states by artifact id, shared so a tile's body and footer (and the panel) agree. */
const useRepoStates = create<{ byId: Record<string, ArtifactRepoState>; put(id: string, s: ArtifactRepoState): void }>((set) => ({
  byId: {},
  put: (id, s) => set((st) => ({ byId: { ...st.byId, [id]: s } })),
}));

/** The newest request per artifact: an older reply (from before a commit) never overwrites a newer state. */
const requestSeq = new Map<string, number>();
const nextSeq = (id: string) => {
  const n = (requestSeq.get(id) ?? 0) + 1;
  requestSeq.set(id, n);
  return n;
};
/** One request at a time per artifact; a change reported meanwhile asks once more when it is back. */
const inFlight = new Map<string, { again: boolean }>();

function loadRepoState(id: string): void {
  const running = inFlight.get(id);
  if (running) {
    running.again = true;
    return;
  }
  const slot = { again: false };
  inFlight.set(id, slot);
  const seq = nextSeq(id);
  void invokeOr('artifacts.repoState', { id }, undefined)
    .then((s) => {
      if (s && requestSeq.get(id) === seq) useRepoStates.getState().put(id, s);
    })
    .finally(() => {
      if (inFlight.get(id) !== slot) return;
      inFlight.delete(id);
      if (slot.again) loadRepoState(id);
    });
}

/** A state known to be current (a commit's answer): a reply still in flight from before it is dropped. */
function putRepoState(id: string, s: ArtifactRepoState): void {
  nextSeq(id);
  useRepoStates.getState().put(id, s);
}

/** The known repo state of an artifact, without asking main (another component keeps it fresh). */
export function useKnownRepoState(artifactId: string | undefined): ArtifactRepoState | undefined {
  return useRepoStates((s) => (artifactId ? s.byId[artifactId] : undefined));
}

/**
 * The repo state of an artifact (`artifacts.repoState`), refreshed when the artifact changes or git
 * reports a change in `projectId`. Undefined until known, and while `enabled` is false.
 */
export function useArtifactRepoState(artifactId: string | undefined, projectId: string | undefined, enabled = true): { state: ArtifactRepoState | undefined; refresh(): void } {
  const state = useRepoStates((s) => (artifactId ? s.byId[artifactId] : undefined));
  const refresh = useCallback(() => {
    if (artifactId) loadRepoState(artifactId);
  }, [artifactId]);
  useEffect(() => {
    if (enabled) refresh();
  }, [enabled, refresh]);
  useEffect(() => {
    if (!enabled || !artifactId) return;
    const offArtifact = oide.on('artifacts.changed', ({ id }) => {
      if (!id || id === artifactId) refresh();
    });
    const offGit = oide.on('git.changed', ({ projectId: p }) => {
      if (!projectId || p === projectId) refresh();
    });
    return () => {
      offArtifact();
      offGit();
    };
  }, [artifactId, projectId, enabled, refresh]);
  return { state: enabled ? state : undefined, refresh };
}

/** "3 uncommitted files · main", "All changes committed", or nothing when the artifact is not in a repository. */
export function repoStateText(state: ArtifactRepoState | undefined): string | undefined {
  if (!state?.committable) return undefined;
  if (!state.changes) return 'All changes committed';
  return `${state.changes} uncommitted ${state.changes === 1 ? 'file' : 'files'}${state.branch ? ` · ${state.branch}` : ''}`;
}

/**
 * Commit the artifact's folder (and nothing else) in its project folder (`artifacts.commit`), with a
 * toast either way. The new repo state, or undefined when the commit failed. Also the Commit action of
 * the toast after More actions › Move to repository (Dialogs.tsx).
 */
export async function commitArtifact(artifactId: string, title: string, agentId?: string): Promise<ArtifactRepoState | undefined> {
  try {
    const out = await oide.invoke('artifacts.commit', { id: artifactId, ...(agentId ? { agentId } : {}) });
    putRepoState(artifactId, out.state);
    toast(`Committed ${title}: ${out.commit.sha.slice(0, 7)} ${out.commit.message}`, 'success');
    return out.state;
  } catch (err) {
    toast(`Could not commit ${title}: ${ipcErrorMessage(err)}`, 'error');
    return undefined;
  }
}

/**
 * Commit the artifact's folder (and nothing else) in its project folder. Shown only when the
 * artifact is in a repository and has uncommitted files.
 */
export function CommitArtifactButton({
  artifactId,
  agentId,
  title,
  state,
  onCommitted,
  disabled,
  size,
}: {
  artifactId: string;
  agentId?: string;
  title: string;
  state: ArtifactRepoState | undefined;
  onCommitted?: (state: ArtifactRepoState) => void;
  disabled?: boolean;
  size?: 28;
}) {
  const [busy, setBusy] = useState(false);
  if (!state?.committable || !state.changes) return null;
  const where = `${state.folder ?? 'the artifact folder'}${state.branch ? ` on ${state.branch}` : ''}`;
  return (
    <Button
      variant="review-outline"
      icon="check"
      {...(size ? { size } : {})}
      disabled={busy || disabled}
      title={`Commit ${where} in the project folder`}
      aria-label={`Commit ${title}: ${state.changes} ${state.changes === 1 ? 'file' : 'files'} in ${where}`}
      onClick={async (e) => {
        e.stopPropagation();
        setBusy(true);
        try {
          const next = await commitArtifact(artifactId, title, agentId);
          if (next) onCommitted?.(next);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? 'Committing…' : 'Commit'}
    </Button>
  );
}
