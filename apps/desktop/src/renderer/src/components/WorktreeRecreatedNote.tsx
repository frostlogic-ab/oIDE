/**
 * Focus line on an agent whose worktree Unarchive made again from its kept branch (the folder had been cleaned up):
 * shown until the project's setup has run there, which happens before its next turn.
 */
import type { AgentSummary } from '@oide/protocol';

/**
 * The end of Focus's read-only line on an archived agent. Unarchive makes a cleaned-up worktree again only for an agent
 * that had a session (or never started, so it needs none), a branch and a folder of its own (not one the pool handed on), in a trusted project, and only
 * where that folder was: the line says "when it can" because only main knows whether the branch and folder are free.
 */
export function archivedResumeNote(agent: Pick<AgentSummary, 'resumeBlocked' | 'archived' | 'worktreePath' | 'branch' | 'sessionId' | 'started'>, projectTrusted: boolean | undefined): string {
  if (!agent.resumeBlocked) return 'Unarchive it to put it back on the Agents screen and resume it.';
  if (!agent.archived?.worktreeRemoved) return 'It cannot be resumed.';
  if ((agent.sessionId || agent.started === false) && agent.branch && agent.worktreePath && projectTrusted) {
    return `Its worktree was deleted. Unarchive makes it again from ${agent.branch} when that branch is still there and its old folder is free.`;
  }
  return 'Its worktree was deleted, so it cannot be resumed.';
}

export function worktreeRecreatedLine(branch: string): string {
  return `Worktree recreated from ${branch}; setup runs before the next turn`;
}

export function WorktreeRecreatedNote({ agent }: { agent: Pick<AgentSummary, 'worktreeRecreated'> }) {
  const r = agent.worktreeRecreated;
  if (!r) return null;
  return (
    <div role="note" aria-label="Worktree recreated" className="px-3.5 py-2.5 rounded-lg border border-line-2 bg-card text-[12.5px] leading-normal text-ink-2">
      Worktree recreated from <span className="font-mono">{r.branch}</span>; setup runs before the next turn
    </div>
  );
}
