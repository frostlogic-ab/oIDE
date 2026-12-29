import { isOpenArtifact, navigate, useRouter, type SettingsAnchor, type SettingsFrom } from '../stores/router';

/** The blocks of one project's panel in Settings › Projects; `project` is the panel itself, whose header has Trusted, and `project-setup` its setup list. */
export type ProjectSettingsBlock = Extract<SettingsAnchor, 'project' | 'project-setup' | 'checks' | 'setup' | 'landing' | 'keep-both' | 'leftovers'>;

/**
 * Opens Settings › Projects on one project's block. Every link that knows its project uses it, so nobody has to find
 * the project in the list. An untrusted project has no Checks or Landing block: a link about trust opens `project`.
 * `from` puts a button back to there in the section's head; a board is also marked to come back to (`returnToBoard`).
 */
export function openProjectSettings(projectId: string, block: ProjectSettingsBlock, from?: SettingsFrom): void {
  if (typeof from === 'object') returnToBoard(from.boardId);
  navigate('settings', { section: 'projects', anchor: block, projectId, ...(from ? { from } : {}) });
}

/** Marks the board's route to reopen its viewer, so Back (Alt+Left) from Settings returns to this board with the panel open. */
export function returnToBoard(boardId: string): void {
  const router = useRouter.getState();
  // The route already says so when the board was opened as a step (router.ts); not when it came with `replace`.
  const r = router.route;
  if (r.screen === 'artifacts' && !(r.params.open && r.params.artifactId === boardId)) router.replace('artifacts', { artifactId: boardId, open: true });
}

/** Back to the board: a step Back when the board is the step before, so it comes back as it was left; else it is opened. */
export function backToBoard(boardId: string): void {
  const { back, goBack } = useRouter.getState();
  const prev = back[back.length - 1];
  if (prev && isOpenArtifact(prev) && prev.params.artifactId === boardId) goBack();
  else navigate('artifacts', { artifactId: boardId, open: true });
}
