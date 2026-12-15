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
import { mergeTail } from './model/history';

/** An agent on the Wall or an archived one. */
export function findAgent(agentId: string): AgentSummary | undefined {
  return useAgents.getState().byId[agentId] ?? useArchive.getState().byId[agentId];
}

// ---------- rename ----------

/**
 * "Rename agent" from the command bar or the agent menu: the header title turns into its input. `nonce` makes a
 * second request for the same agent count. The header `take`s a pending request for its agent (also as it
 * mounts, when the request came before Focus opened); a request is taken once.
 */
export const useRenameRequest = create<{ agentId: string | null; nonce: number; request(agentId: string): void; take(agentId: string): boolean }>()((set, get) => ({
  agentId: null,
  nonce: 0,
  request: (agentId) => set({ agentId, nonce: get().nonce + 1 }),
  take: (agentId) => {
    if (get().agentId !== agentId) return false;
    set({ agentId: null });
    return true;
  },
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

/**
 * The agent's events, oldest first: `agents.events` paged backwards (at most TRANSCRIPT_MAX_PAGES
 * pages; `truncated` says older ones were left out), then the live tail from the agents store for
 * anything newer than the last persisted event, de-duplicated by seq. A running agent's newest
 * events can be in the tail before they are in the database.
 */
export async function fetchTranscriptEvents(agentId: string): Promise<{ events: AgentEvent[]; truncated: boolean }> {
  let all: AgentEvent[] = [];
  let beforeSeq: number | undefined;
  let truncated = false;
  for (let i = 0; i < TRANSCRIPT_MAX_PAGES; i++) {
    const page = await oide.invoke('agents.events', { agentId, limit: TRANSCRIPT_PAGE, ...(beforeSeq === undefined ? {} : { beforeSeq }) });
    all = [...page, ...all];
    if (page.length < TRANSCRIPT_PAGE) break;
    beforeSeq = page[0]!.seq;
    // The last page was full: left out only when there is at least one older event.
    if (i === TRANSCRIPT_MAX_PAGES - 1) truncated = (await oide.invoke('agents.events', { agentId, limit: 1, beforeSeq })).length > 0;
  }
  return { events: mergeTail(all, useAgents.getState().events[agentId] ?? []), truncated };
}

export async function copyTranscript(agentId: string): Promise<void> {
  const agent = findAgent(agentId);
  if (!agent) return;
  try {
    const { events, truncated } = await fetchTranscriptEvents(agentId);
    const text = exportMarkdown(events, {
      title: agent.title,
      project: projectName(useProjects.getState().list, agent.projectId),
      branch: agent.branch,
      model: agent.model,
      ...(truncated ? { truncatedTo: events.length } : {}),
    });
    await navigator.clipboard.writeText(text);
    toast('Transcript copied', 'success');
    trackTranscriptCopied(events.length, Boolean(agent.archived));
  } catch (err) {
    toast(`Could not copy the transcript: ${ipcErrorMessage(err)}`, 'error');
  }
}

// ---------- worktree ----------

/** Copy a text and say so (a toast either way). */
export async function copyText(text: string, done: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done, 'success');
    return true;
  } catch (err) {
    toast(`Could not copy: ${ipcErrorMessage(err)}`, 'error');
    return false;
  }
}

// ---------- subagents ----------

/**
 * Stop subagent, from its Focus header or its right-click menu (Wall chip, Focus agent list): takes effect at its next
 * tool call, which oIDE denies with a stop message so it reports back early. Toasts the outcome; true when sent.
 */
export async function stopSubagent(agentId: string, sub: { id: string; name?: string }): Promise<boolean> {
  try {
    await oide.invoke('agents.stopSubagent', { agentId, subagentId: sub.id });
    toast(`${sub.name ?? 'The subagent'} stops at its next tool call and reports back to the lead agent.`, 'info');
    return true;
  } catch (err) {
    toast(ipcErrorMessage(err), 'error');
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
