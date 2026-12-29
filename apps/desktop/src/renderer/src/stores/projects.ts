import { create } from 'zustand';
import { ORCHESTRATOR_HOME_ID, type Project } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';

interface ProjectsState {
  list: Project[];
  loaded: boolean;
  load(): Promise<void>;
  /** Opens a folder (picker when `path` is omitted). Returns the project, or null if cancelled. */
  open(path?: string): Promise<Project | null>;
  /** Lists a project main just added, when its `projects.changed` is still on the way. */
  add(project: Project): void;
  /** Remove from oIDE only (the folder stays). */
  remove(projectId: string): Promise<void>;
  /** Remove & delete: removes the project and moves its folder to the trash. `confirmName` is the typed name. */
  delete(projectId: string, confirmName: string): Promise<{ deleted: boolean; error?: string }>;
  set(list: Project[]): void;
}

export const useProjects = create<ProjectsState>()((set, get) => ({
  list: [],
  loaded: false,
  load: async () => {
    const list = await invokeOr('projects.list', undefined, []);
    set({ list, loaded: true });
  },
  open: async (path) => {
    const project = await oide.invoke('projects.open', path ? { path } : {});
    if (project) get().add(project);
    return project;
  },
  add: (project) => set((s) => (s.list.some((p) => p.id === project.id) ? s : { list: [...s.list, project] })),
  remove: async (projectId) => {
    await oide.invoke('projects.remove', { projectId });
    set((s) => ({ list: s.list.filter((p) => p.id !== projectId) }));
  },
  delete: async (projectId, confirmName) => {
    const r = await oide.invoke('projects.delete', { projectId, confirmName });
    set((s) => ({ list: s.list.filter((p) => p.id !== projectId) }));
    return r;
  },
  set: (list) => set({ list, loaded: true }),
}));

export function projectName(list: Project[], projectId: string | undefined): string {
  // The orchestrator belongs to no project (ADR 0059).
  if (projectId === ORCHESTRATOR_HOME_ID) return 'oIDE';
  return list.find((p) => p.id === projectId)?.name ?? projectId ?? '';
}

export function connectProjects(): () => void {
  return oide.on('projects.changed', (list) => useProjects.getState().set(list));
}
