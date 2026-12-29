import { navigate, useRouter, type SettingsAnchor } from '../stores/router';

/** The blocks of one project's panel in Settings › Projects; `project` is the panel itself, whose header has Trusted, and `project-setup` its setup list. */
export type ProjectSettingsBlock = Extract<SettingsAnchor, 'project' | 'project-setup' | 'checks' | 'setup' | 'landing' | 'keep-both' | 'leftovers'>;

/**
 * Opens Settings › Projects on one project's block. Every link that knows its project uses it, so nobody has to find
 * the project in the list. An untrusted project has no Checks or Landing block: a link about trust opens `project`.
 */
export function openProjectSettings(projectId: string, block: ProjectSettingsBlock): void {
  navigate('settings', { section: 'projects', anchor: block, projectId });
}

/** Marks the board's route to reopen its viewer, so Back (Alt+Left) from Settings returns to this board with the panel open. */
export function returnToBoard(boardId: string): void {
  const router = useRouter.getState();
  // The route already says so when the board was opened as a step (router.ts); not when it came with `replace`.
  const r = router.route;
  if (r.screen === 'artifacts' && !(r.params.open && r.params.artifactId === boardId)) router.replace('artifacts', { artifactId: boardId, open: true });
}
