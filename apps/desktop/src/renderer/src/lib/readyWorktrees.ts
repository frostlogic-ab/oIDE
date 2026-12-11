import { useEffect, useState } from 'react';
import type { ReadyWorktrees } from '@oide/protocol';
import { invokeOr, oide } from './bridge';

/** The project's ready worktrees, kept current (git-worktrees.md › Warm worktrees); null while not known. */
export function useReadyWorktrees(projectId: string | undefined): ReadyWorktrees | null {
  const [state, setState] = useState<ReadyWorktrees | null>(null);
  useEffect(() => {
    setState(null);
    if (!projectId) return;
    let live = true;
    let told = false;
    const off = oide.on('git.readyWorktreesChanged', (s) => {
      if (s.projectId !== projectId) return;
      told = true;
      setState(s);
    });
    // An event that came first is newer than this answer.
    void invokeOr('git.readyWorktrees', { projectId }, null).then((s) => live && !told && setState(s), () => undefined);
    return () => {
      live = false;
      off();
    };
  }, [projectId]);
  return state?.projectId === projectId ? state : null;
}
