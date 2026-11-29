import type { Project, WorktreeInfo } from '@oide/protocol';
import { normPath } from '../../stores/terminals';

/**
 * The checkout Files should use for a project: `root` (the active file's checkout, or the one the tree
 * was switched to) while it still exists, else the project folder.
 *
 * A file tab or a tree checkout can outlive its worktree: an agent that is merged, discarded or cleaned
 * up loses its folder, but the tab opened from it and the tree's choice stay. Main then refuses a shell,
 * a script or a listing there ("Path is outside the allowed folder"), so a root that git no longer lists
 * (or lists as orphaned, its folder missing) falls back to the project's own folder.
 *
 * `worktrees` is undefined until git's list has loaded; until then `root` is trusted.
 */
export function liveCheckout(
  project: Pick<Project, 'path'>,
  root: string | undefined,
  worktrees: readonly Pick<WorktreeInfo, 'path' | 'orphaned'>[] | undefined,
): string {
  if (!root) return project.path;
  if (worktrees === undefined) return root;
  const r = normPath(root);
  if (r === normPath(project.path)) return root;
  return worktrees.some((w) => !w.orphaned && normPath(w.path) === r) ? root : project.path;
}
