/**
 * Focus line on an agent whose worktree Unarchive made again from its kept branch (the folder had been cleaned up):
 * shown until the project's setup has run there, which happens before its next turn.
 */
import type { AgentSummary } from '@oide/protocol';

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
