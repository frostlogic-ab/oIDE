/** `landsItself` (mergeAgent.ts) with what the stores know now, so the line's rows, cards and times split finished work the same way. */
import { useCallback, useEffect } from 'react';
import { landingModeOf, type AgentSummary, type LocalLandingStatus, type Project, type Settings } from '@oide/protocol';
import { useLanding } from '../stores/landing';
import { askPrAvailable, usePrAvailabilityStore } from '../stores/prAvailability';
import { useProjects } from '../stores/projects';
import { useSettings } from '../stores/settings';
import { landsItself } from './mergeAgent';

interface Known {
  settings: Settings | null;
  projects: readonly Project[];
  status: LocalLandingStatus;
  prs: Readonly<Record<string, { available: boolean }>>;
}

function decide(agent: AgentSummary, { settings, projects, status, prs }: Known): boolean {
  if (!settings) return false;
  const { projectId } = agent;
  return landsItself(agent, {
    landing: landingModeOf(settings, projectId),
    trusted: projects.find((p) => p.id === projectId)?.trusted === true,
    queue: status.projects.find((p) => p.projectId === projectId),
    prAvailable: prs[projectId]?.available,
  });
}

/** For a list of agents. Also asks main whether the projects that land as pull requests can open one. */
export function useLandsItself(): (agent: AgentSummary) => boolean {
  const settings = useSettings((s) => s.settings);
  const projects = useProjects((s) => s.list);
  const status = useLanding((s) => s.status);
  const prs = usePrAvailabilityStore((s) => s.byProject);
  useEffect(() => {
    if (settings) for (const { id } of projects) if (landingModeOf(settings, id) === 'pull_request') void askPrAvailable(id);
  }, [settings, projects]);
  return useCallback((agent) => decide(agent, { settings, projects, status, prs }), [settings, projects, status, prs]);
}

/** For one agent: renders again only when its own answer changes. */
export function useAgentLandsItself(agent: AgentSummary): boolean {
  const now = () =>
    decide(agent, {
      settings: useSettings.getState().settings,
      projects: useProjects.getState().list,
      status: useLanding.getState().status,
      prs: usePrAvailabilityStore.getState().byProject,
    });
  useSettings(now);
  useProjects(now);
  useLanding(now);
  return usePrAvailabilityStore(now);
}
