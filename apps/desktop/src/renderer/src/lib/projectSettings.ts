import { navigate, type SettingsAnchor } from '../stores/router';

/** The blocks of one project's panel in Settings › Projects; `project` is the panel itself, whose header has Trusted. */
export type ProjectSettingsBlock = Extract<SettingsAnchor, 'project' | 'checks' | 'setup' | 'landing' | 'keep-both' | 'leftovers'>;

/**
 * Opens Settings › Projects on one project's block. Every link that knows its project uses it, so nobody has to find
 * the project in the list. An untrusted project has no Checks or Landing block: a link about trust opens `project`.
 */
export function openProjectSettings(projectId: string, block: ProjectSettingsBlock): void {
  navigate('settings', { section: 'projects', anchor: block, projectId });
}
