/**
 * The agent's right-click menu: one list of agent actions for every surface that shows an agent (the Wall tile
 * first; the sidebar rows, the Focus agent list and the Archived list reuse it). Each item calls the action the
 * Focus header calls, so a pick here does what the matching header button does; no IPC call lives here.
 */
import type { AgentStatus, AgentSummary, ContextMenuSurface } from '@oide/protocol';
import type { ContextMenuEntry, MenuItem } from '@oide/ui';
import { copyTranscript, runAgain, useRenameRequest, worktreeAction } from '../screens/Focus/actions';
import { compactAgent, openPullRequest, pauseAgent, resumeAgent, stopAgent } from '../screens/Wall/actions';
import { canArchive, shownPr, worksInProjectFolder } from '../screens/Wall/logic';
import { useWall } from '../screens/Wall/wallState';
import { archiveAgent, deleteAgentPermanently, unarchiveAgent } from '../stores/archive';
import { knownPrAvailable } from '../stores/prAvailability';
import { navigate } from '../stores/router';

/** Statuses where Resume means something (also the Focus header's Resume button). */
export const RESUMABLE: ReadonlySet<AgentStatus> = new Set<AgentStatus>(['paused', 'stopped', 'error', 'rate-limited']);
/** Statuses where supervisor.pause() means something (a queued agent is shown disabled). Done, review and question states have nothing to pause. */
export const PAUSABLE: ReadonlySet<AgentStatus> = new Set<AgentStatus>(['running', 'starting', 'needs-permission', 'queued']);
export const STOPPABLE: ReadonlySet<AgentStatus> = new Set<AgentStatus>(['running', 'starting', 'needs-permission', 'queued']);
/** Statuses where "Run again" is offered for a live agent (archived agents always have it). */
export const RERUNNABLE: ReadonlySet<AgentStatus> = new Set<AgentStatus>(['error', 'stopped']);

/** The surfaces an agent menu opens on (a subset of the `context_menu_opened` surfaces). */
export type AgentMenuSurface = Extract<ContextMenuSurface, 'wall_tile' | 'wall_line' | 'wall_sidebar_agent' | 'focus_agent_list' | 'wall_archived'>;

export interface AgentMenuOptions {
  surface: AgentMenuSurface;
  /**
   * Archive, when the surface has its own (`useArchiveAgent`: a video export session asks first). Defaults to
   * `archiveAgent`, which archives at once with an Undo toast.
   */
  archive?: () => void;
}

/** "Actions for <title>": the menu's accessible name. */
export const agentMenuLabel = (agent: Pick<AgentSummary, 'title'>): string => `Actions for ${agent.title}`;

const SEPARATOR = (id: string): ContextMenuEntry => ({ id, separator: true });

/** Open Focus on the agent and turn its title into the input (the header picks the request up as it mounts). */
function rename(agentId: string): void {
  navigate('focus', { agentId });
  useRenameRequest.getState().request(agentId);
}

/** Open pull request: the same conditions as the tile's Open PR button (`PrActions`). */
function canOpenPr(agent: AgentSummary): boolean {
  return (
    agent.status === 'ready-for-review' &&
    !agent.reviewOf &&
    agent.purpose !== 'video-export' &&
    !shownPr(agent) &&
    !agent.pushedTo &&
    !worksInProjectFolder(agent) &&
    knownPrAvailable(agent.projectId) !== false
  );
}

/** Copy transcript, branch and worktree path; reveal or open the worktree (the Focus header's More menu). */
function copyItems(agent: AgentSummary): MenuItem[] {
  const items: MenuItem[] = [{ id: 'transcript', label: 'Copy transcript as Markdown', icon: 'copy', onSelect: () => void copyTranscript(agent.id) }];
  if (agent.branch) items.push({ id: 'branch', label: 'Copy branch name', icon: 'branch', onSelect: () => void worktreeAction(agent, 'copy-branch') });
  if (agent.worktreePath) {
    items.push({ id: 'path', label: 'Copy worktree path', icon: 'copy', onSelect: () => void worktreeAction(agent, 'copy-path') });
    if (!agent.archived?.worktreeRemoved) {
      items.push({ id: 'reveal', label: 'Reveal worktree folder', icon: 'folder', onSelect: () => void worktreeAction(agent, 'reveal') });
      items.push({ id: 'files', label: 'Open worktree in Files', icon: 'file', onSelect: () => void worktreeAction(agent, 'open-files') });
    }
  }
  return items;
}

function archivedItems(agent: AgentSummary): ContextMenuEntry[] {
  return [
    { id: 'open', label: 'Open', icon: 'external-link', onSelect: () => navigate('focus', { agentId: agent.id }) },
    { id: 'unarchive', label: 'Unarchive', icon: 'archive', onSelect: () => void unarchiveAgent(agent.id, agent.title) },
    { id: 'run-again', label: 'Run again', icon: 'refresh', title: 'Start a new agent with this goal', onSelect: () => void runAgain(agent.id) },
    { id: 'rename', label: 'Rename…', icon: 'pencil', onSelect: () => rename(agent.id) },
    SEPARATOR('sep-copy'),
    ...copyItems(agent),
    SEPARATOR('sep-delete'),
    // Main asks for confirmation natively before it deletes anything.
    { id: 'delete', label: 'Delete permanently…', icon: 'trash', danger: true, onSelect: () => void deleteAgentPermanently(agent.id) },
  ];
}

/** The agent's actions for a right-click menu. The items depend on its status, the same way the Focus header's buttons do. */
export function agentMenuItems(agent: AgentSummary, { surface, archive }: AgentMenuOptions): ContextMenuEntry[] {
  if (agent.archived) return archivedItems(agent);

  const items: ContextMenuEntry[] = [{ id: 'open', label: 'Open in Focus', icon: 'external-link', onSelect: () => navigate('focus', { agentId: agent.id }) }];
  if (agent.status === 'ready-for-review' && !agent.reviewOf && agent.purpose !== 'video-export') {
    items.push({ id: 'review', label: 'Review', icon: 'eye', onSelect: () => navigate('review', { agentId: agent.id }) });
  }
  items.push({ id: 'rename', label: 'Rename…', icon: 'pencil', onSelect: () => rename(agent.id) });

  if (RESUMABLE.has(agent.status)) {
    const blocked = agent.resumeBlocked;
    items.push({ id: 'resume', label: 'Resume', icon: 'play', ...(blocked ? { disabled: true, title: blocked } : {}), onSelect: () => void resumeAgent(agent.id) });
  } else if (PAUSABLE.has(agent.status)) {
    const queued = agent.status === 'queued';
    items.push({ id: 'pause', label: 'Pause', icon: 'pause', ...(queued ? { disabled: true, title: 'Queued: nothing to pause until it starts' } : {}), onSelect: () => void pauseAgent(agent.id) });
  }
  if (STOPPABLE.has(agent.status)) items.push({ id: 'stop', label: 'Stop', icon: 'stop', danger: true, onSelect: () => void stopAgent(agent.id) });
  if (agent.status !== 'queued' && agent.status !== 'starting') {
    // The Wall (its tiles, line rows and sidebar rows) asks first, like the tile's context ring; elsewhere /compact goes straight out.
    const asks = surface === 'wall_tile' || surface === 'wall_line' || surface === 'wall_sidebar_agent';
    const compact = asks ? () => useWall.getState().openCompact(agent.id) : () => void compactAgent(agent.id, agent.title);
    items.push({ id: 'compact', label: asks ? 'Compact…' : 'Compact', icon: 'collapse-all', onSelect: compact });
  }
  if (canOpenPr(agent)) items.push({ id: 'open-pr', label: 'Open pull request', icon: 'arrow-up', onSelect: () => void openPullRequest(agent.id) });
  if (RERUNNABLE.has(agent.status)) items.push({ id: 'run-again', label: 'Run again', icon: 'refresh', title: 'Start a new agent with this goal', onSelect: () => void runAgain(agent.id) });

  items.push(SEPARATOR('sep-copy'), ...copyItems(agent));

  if (canArchive(agent)) {
    items.push(SEPARATOR('sep-archive'), { id: 'archive', label: 'Archive', icon: 'archive', onSelect: archive ?? (() => void archiveAgent(agent.id, agent.title)) });
  }
  return items;
}
