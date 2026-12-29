import { useCallback } from 'react';
import type { Project } from '@oide/protocol';
import { useProjects } from '../stores/projects';
import { toast } from '../stores/ui';
import { ipcErrorMessage, isDeclined, oide } from './bridge';

/**
 * Trusts or untrusts a project from the window. Trusting asks "Do you trust the files in …?" in main first
 * (security.md › Workspace trust); "Not now" is the person's choice, so nothing changes and nothing is shown.
 */
export function useSetTrust(): (project: Project, trusted: boolean) => Promise<void> {
  return useCallback(async (project, trusted) => {
    try {
      const updated = await oide.invoke('projects.trust', { projectId: project.id, trusted, ...(trusted ? { ask: true as const } : {}) });
      const { list, set } = useProjects.getState();
      set(list.map((p) => (p.id === updated.id ? updated : p)));
    } catch (err) {
      if (!isDeclined(err)) toast(`Could not change trust for ${project.name}: ${ipcErrorMessage(err)}`, 'error');
    }
  }, []);
}
