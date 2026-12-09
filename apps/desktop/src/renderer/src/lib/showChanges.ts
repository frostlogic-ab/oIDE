import { navigate } from '../stores/router';
import { useScope } from '../stores/scope';

/**
 * Show changes (a landing hold on the main checkout, ADR 0038): Source control scoped to the project, where
 * the main checkout's local changes, branch and sync state are, as the project menu's Open in Source control.
 */
export function showMainChanges(projectId: string): void {
  void useScope.getState().setScope(projectId);
  navigate('source-control', {});
}
