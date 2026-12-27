/** `landsItself` (mergeAgent.ts) with what the stores know now, so the line's rows, cards and times split finished work the same way. */
import { useCallback, useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { landingModeOf, type AgentSummary, type LocalLandingStatus, type Project, type Settings } from '@oide/protocol';
import { hasPendingForPr, useGit, useGitData, type ProjectGit } from '../screens/SourceControl/gitStore';
import { useIsPast, useNow } from '../screens/Wall/actions';
import { isVerifying, useAgents, waitsForChecksAccept } from '../stores/agents';
import { useLanding } from '../stores/landing';
import { askPrAvailable, usePrAvailabilityStore } from '../stores/prAvailability';
import { useProjects } from '../stores/projects';
import { useSettings } from '../stores/settings';
import { landsItself, prOverdueAt } from './mergeAgent';

interface Known {
  settings: Settings | null;
  projects: readonly Project[];
  status: LocalLandingStatus;
  prs: Readonly<Record<string, { available: boolean }>>;
  git: Readonly<Record<string, ProjectGit>>;
}

function decide(agent: AgentSummary, prOverdue: boolean, { settings, projects, status, prs, git }: Known): boolean {
  if (!settings) return false;
  const { projectId } = agent;
  return landsItself(agent, {
    landing: landingModeOf(settings, projectId),
    trusted: projects.find((p) => p.id === projectId)?.trusted === true,
    queue: status.projects.find((p) => p.projectId === projectId),
    prAvailable: prs[projectId]?.available,
    prOverdue,
    unpushed: hasPendingForPr(git[projectId]?.worktrees.find((w) => w.agentId === agent.id)),
  });
}

/** For a list of agents. */
export function useLandsItself(): (agent: AgentSummary) => boolean {
  const settings = useSettings((s) => s.settings);
  const projects = useProjects((s) => s.list);
  const status = useLanding((s) => s.status);
  const prs = usePrAvailabilityStore((s) => s.byProject);
  const git = useGit((s) => s.byProject);
  const now = useNow();
  return useCallback((agent) => decide(agent, prOverdueAt(agent) <= now, { settings, projects, status, prs, git }), [settings, projects, status, prs, git, now]);
}

const known = (): Known => ({
  settings: useSettings.getState().settings,
  projects: useProjects.getState().list,
  status: useLanding.getState().status,
  prs: usePrAvailabilityStore.getState().byProject,
  git: useGit.getState().byProject,
});

/** Work still in the gate that oIDE lands once it passes: as `decide` would answer were it Verified now. */
function onceVerified(agent: AgentSummary): boolean {
  if (!agent.verification || !isVerifying(agent) || waitsForChecksAccept(agent)) return false;
  const facts = known();
  // The merge queue takes Verified work only, so it does not have this yet: of the queue only a hold counts.
  const status = { ...facts.status, projects: facts.status.projects.filter((p) => p.holding) };
  return decide({ ...agent, verification: { ...agent.verification, state: 'verified' } }, false, { ...facts, status });
}

/** For one agent: renders again only when its own answer changes. */
export function useAgentLandsItself(agent: AgentSummary): boolean {
  const overdue = useIsPast(prOverdueAt(agent));
  return useKnown(() => decide(agent, overdue, known()));
}

/** Whether finished work needs no click to land: oIDE lands it now, or once the gate that runs on it passes. */
export function useLandsWithoutClick(agent: AgentSummary): boolean {
  const overdue = useIsPast(prOverdueAt(agent));
  return useKnown(() => decide(agent, overdue, known()) || onceVerified(agent));
}

function useKnown(now: () => boolean): boolean {
  useSettings(now);
  useProjects(now);
  useLanding(now);
  useGit(now);
  return usePrAvailabilityStore(now);
}

/**
 * Loads what the answers need in projects that land as pull requests: whether one can be opened, and what Verified work
 * its open pull request lacks. Mounted once, by the Line.
 */
export function useOwnLandingLoader(): void {
  const settings = useSettings((s) => s.settings);
  const projects = useProjects((s) => s.list);
  useEffect(() => {
    if (settings) for (const { id } of projects) if (landingModeOf(settings, id) === 'pull_request') void askPrAvailable(id);
  }, [settings, projects]);
  const withPr = useAgents(
    useShallow((s) => {
      const open = Object.values(s.byId).filter((a) => a.pr?.state === 'open' && a.verification?.state === 'verified' && settings && landingModeOf(settings, a.projectId) === 'pull_request');
      return [...new Set(open.map((a) => a.projectId))].sort();
    }),
  );
  useGitData(withPr);
}
