/**
 * Focus header actions shared by the header buttons, the More menu and the command bar: rename,
 * Run again, Copy transcript as Markdown and the worktree shortcuts. Each toasts its own failure.
 */
import type { AgentEvent, AgentSummary } from '@oide/protocol';
import { create } from 'zustand';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { trackRunAgain, trackTranscriptCopied, trackWorktreeAction, type WorktreeAction } from '../../lib/telemetry';
import { useAgents } from '../../stores/agents';
import { useArchive } from '../../stores/archive';
import { projectName, useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { toast } from '../../stores/ui';
import { exportMarkdown } from './model/exportMarkdown';

/** An agent on the Wall or an archived one. */
export function findAgent(agentId: string): AgentSummary | undefined {
  return useAgents.getState().byId[agentId] ?? useArchive.getState().byId[agentId];
}

// ---------- rename ----------

/**
 * "Rename agent" from the command bar: the header title turns into its input. `nonce` makes a second
 * request for the same agent count; the header acts on a request it has not seen yet.
 */
export const useRenameRequest = create<{ agentId: string | null; nonce: number; request(agentId: string): void }>()((set, get) => ({
  agentId: null,
  nonce: 0,
  request: (agentId) => set({ agentId, nonce: get().nonce + 1 }),
}));

/** Save a new title. Empty or unchanged titles make no call. Resolves true when it was saved. */
export async function renameAgent(agent: Pick<AgentSummary, 'id' | 'title'>, title: string): Promise<boolean> {
  const next = title.trim().slice(0, 200);
  if (!next || next === agent.title) return false;
  try {
    // The updated summary reaches the stores through the events main sends (agents.updated / agents.archived).
    await oide.invoke('agents.rename', { agentId: agent.id, title: next });
    return true;
  } catch (err) {
    toast(ipcErrorMessage(err), 'error');
    return false;
  }
}

// ---------- run again ----------

type RunFrom = Parameters<typeof trackRunAgain>[0];
const runFrom = (agent: AgentSummary): RunFrom => (agent.archived ? 'archived' : agent.status === 'error' ? 'error' : agent.status === 'stopped' ? 'stopped' : 'other');

/** Open Spawn on the agent's project with the goal it was started with. */
export async function runAgain(agentId: string): Promise<void> {
  const agent = findAgent(agentId);
  try {
    const { projectId, goal } = await oide.invoke('agents.goal', { agentId });
    useRouter.getState().navigate('spawn', { projectId, goal });
    trackRunAgain(agent ? runFrom(agent) : 'other');
  } catch (err) {
    toast(ipcErrorMessage(err), 'error');
  }
}

// ---------- copy transcript ----------

export const TRANSCRIPT_PAGE = 5000;
export const TRANSCRIPT_MAX_PAGES = 50;

/** Every persisted event of the agent, oldest first: `agents.events` paged backwards. */
export async function fetchAllEvents(agentId: string): Promise<AgentEvent[]> {
  let all: AgentEvent[] = [];
  let beforeSeq: number | undefined;
  for (let i = 0; i < TRANSCRIPT_MAX_PAGES; i++) {
    const page = await oide.invoke('agents.events', { agentId, limit: TRANSCRIPT_PAGE, ...(beforeSeq === undefined ? {} : { beforeSeq }) });
    all = [...page, ...all];
    if (page.length < TRANSCRIPT_PAGE) break;
    beforeSeq = page[0]!.seq;
  }
  return all;
}

export async function copyTranscript(agentId: string): Promise<void> {
  const agent = findAgent(agentId);
  if (!agent) return;
  try {
    const events = await fetchAllEvents(agentId);
    const text = exportMarkdown(events, {
      title: agent.title,
      project: projectName(useProjects.getState().list, agent.projectId),
      branch: agent.branch,
      model: agent.model,
    });
    await navigator.clipboard.writeText(text);
    toast('Transcript copied', 'success');
    trackTranscriptCopied(events.length, Boolean(agent.archived));
  } catch (err) {
    toast(`Could not copy the transcript: ${ipcErrorMessage(err)}`, 'error');
  }
}

// ---------- worktree ----------

async function copyText(text: string, done: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done, 'success');
    return true;
  } catch (err) {
    toast(`Could not copy: ${ipcErrorMessage(err)}`, 'error');
    return false;
  }
}

/** Header › More actions: branch name and worktree folder shortcuts. */
export async function worktreeAction(agent: AgentSummary, action: WorktreeAction): Promise<void> {
  let ok = true;
  switch (action) {
    case 'copy-branch':
      if (agent.branch) ok = await copyText(agent.branch, 'Branch name copied');
      break;
    case 'copy-path':
      if (agent.worktreePath) ok = await copyText(agent.worktreePath, 'Worktree path copied');
      break;
    case 'reveal':
      if (agent.worktreePath) {
        try {
          await oide.invoke('shell.revealPath', { path: agent.worktreePath });
        } catch (err) {
          ok = false;
          toast(ipcErrorMessage(err), 'error');
        }
      }
      break;
    case 'open-files':
      if (agent.worktreePath) useRouter.getState().navigate('files', { root: agent.worktreePath });
      break;
  }
  if (ok) trackWorktreeAction(action);
}
