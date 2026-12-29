import { create } from 'zustand';
import type { CloneProgress, CommandInput, Project } from '@oide/protocol';
import { oide } from '../lib/bridge';

/** The clone this window runs: main runs one at a time. It goes on when the page it was started from is left. */
export const useCloning = create<{ running: { name: string; progress: CloneProgress } | null }>(() => ({ running: null }));

/** `projects.clone`, with its progress in `useCloning`. Null when it was cancelled. */
export async function cloneProject(input: CommandInput<'projects.clone'>): Promise<Project | null> {
  // Main refuses a second one; the first keeps its progress.
  if (useCloning.getState().running) return oide.invoke('projects.clone', input);
  const show = (progress: CloneProgress) => useCloning.setState({ running: { name: input.name, progress } });
  const stop = oide.on('projects.cloneProgress', show);
  show({ phase: 'Connecting' });
  try {
    return await oide.invoke('projects.clone', input);
  } finally {
    stop();
    useCloning.setState({ running: null });
  }
}

export const cancelClone = (): void => void oide.invoke('projects.cancelClone', undefined).catch(() => {});
