import type { AgentSummary, Project } from '@oide/protocol';

/** The project worked in last: the one whose agent did something last, or that was added since. In a draw the first of main's list, which has the last opened first. */
export function lastUsedProject(projects: readonly Project[], agents: Iterable<Pick<AgentSummary, 'projectId' | 'updatedAt'>>): Project | undefined {
  const used = new Map(projects.map((p) => [p.id, p.createdAt]));
  for (const a of agents) {
    const at = used.get(a.projectId);
    if (at !== undefined && a.updatedAt > at) used.set(a.projectId, a.updatedAt);
  }
  return projects.reduce<Project | undefined>((last, p) => (last && used.get(last.id)! >= used.get(p.id)! ? last : p), undefined);
}
