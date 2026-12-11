import { z } from 'zod';

/**
 * A project's ready worktrees (git-worktrees.md › Warm worktrees): how many wait for its next agents, and whether oIDE
 * is preparing one in the background. Settings › Projects and Autopilot readiness show it.
 */
export const ReadyWorktrees = z.object({
  projectId: z.string().min(1).max(128),
  ready: z.number().int().nonnegative(),
  preparing: z.boolean(),
});
export type ReadyWorktrees = z.infer<typeof ReadyWorktrees>;

/** "2 worktrees ready", "Preparing a worktree…", or both; empty when there is nothing to say. */
export function readyWorktreesText(s: Pick<ReadyWorktrees, 'ready' | 'preparing'> | null | undefined): string {
  if (!s) return '';
  const ready = s.ready > 0 ? `${s.ready} ${s.ready === 1 ? 'worktree' : 'worktrees'} ready` : '';
  return [ready, s.preparing ? 'Preparing a worktree…' : ''].filter(Boolean).join(' · ');
}
