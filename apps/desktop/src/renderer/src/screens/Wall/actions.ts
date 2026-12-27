/**
 * Tile actions → IPC. Each returns true on success and toasts the error otherwise, so tiles and
 * keymap handlers share one code path. Permission answers always quote the exact pending request
 * id (main rejects anything else).
 */
import { useSyncExternalStore } from 'react';
import type { MessageAttachment, PermissionRequest } from '@oide/protocol';
import { attachmentOnlyText } from '../../lib/attachments';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';

import { useAgents } from '../../stores/agents';
import { permissionAnswer, type PermissionChoice } from '../Focus/model/focus';
import { requestKey, type AnswerResult, type AskedRequest } from './line/asks';
import { allowedFromTile } from './logic';

export type { PermissionChoice };

async function run(fn: () => Promise<unknown>, failure: string): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (err) {
    const code = ipcErrorCode(err);
    toast(code === 'not_implemented' || code === 'unavailable' ? `${failure}: not available yet` : `${failure}: ${ipcErrorMessage(err)}`, 'error');
    return false;
  }
}

export function answerPermission(agentId: string, req: Pick<PermissionRequest, 'requestId' | 'toolName'>, choice: PermissionChoice): Promise<boolean> {
  const answer = permissionAnswer(req, choice);
  return run(() => oide.invoke('agents.answerPermission', { agentId, answer }), 'Could not answer the permission prompt');
}

const NO_LONGER_ASKS = 'no longer asks this';

/** Allow once for each of the requests the person saw (`answerAll`). */
export const allowAll = (asked: readonly AskedRequest[]): Promise<AnswerResult> => answerAll(asked, 'allow');

/** Deny for each of the requests the person saw (`answerAll`). */
export const denyAll = (asked: readonly AskedRequest[]): Promise<AnswerResult> => answerAll(asked, 'deny');

/**
 * The same answer for each of these requests, each with its own request id. One that was answered or changed since is
 * skipped, and one that fails does not stop the others. Toasts nothing: the result says what happened.
 */
async function answerAll(asked: readonly AskedRequest[], choice: 'allow' | 'deny'): Promise<AnswerResult> {
  const result: AnswerResult = { answered: [], missed: [] };
  await Promise.all(
    asked.map(async ({ agentId, request }) => {
      const agent = useAgents.getState().byId[agentId];
      const now = agent?.status === 'needs-permission' ? agent.pendingPermission : undefined;
      const title = agent?.title ?? 'an agent that is gone';
      if (!agent || now?.requestId !== request.requestId || !allowedFromTile(now) || requestKey(agent, now) !== requestKey(agent, request)) {
        result.missed.push({ title, why: NO_LONGER_ASKS, failed: false });
        return;
      }
      try {
        await oide.invoke('agents.answerPermission', { agentId, answer: permissionAnswer(request, choice) });
        result.answered.push(agentId);
      } catch (err) {
        // Main no longer has the request: someone answered it a moment ago.
        const gone = ipcErrorCode(err) === 'not_found';
        result.missed.push({ title, why: gone ? NO_LONGER_ASKS : ipcErrorMessage(err), failed: !gone });
      }
    }),
  );
  return result;
}

export function sendReply(agentId: string, text: string, attachments: readonly MessageAttachment[] = []): Promise<boolean> {
  const trimmed = text.trim();
  if (!trimmed && !attachments.length) return Promise.resolve(false);
  const message = attachments.length ? { kind: 'text' as const, text: trimmed || attachmentOnlyText(attachments), attachments: [...attachments] } : { kind: 'text' as const, text: trimmed };
  return run(() => oide.invoke('agents.send', { agentId, message }), 'Could not send the reply');
}

export async function compactAgent(agentId: string, title: string): Promise<boolean> {
  const ok = await run(() => oide.invoke('agents.compact', { agentId }), 'Could not compact');
  if (ok) toast(`Sent /compact to ${title}. Compacting…`, 'info', { agentId });
  return ok;
}

export function resumeAgent(agentId: string): Promise<boolean> {
  return run(() => oide.invoke('agents.resume', { agentId }), 'Could not resume');
}

export function pauseAgent(agentId: string): Promise<boolean> {
  return run(() => oide.invoke('agents.pause', { agentId }), 'Could not pause');
}

export function stopAgent(agentId: string): Promise<boolean> {
  return run(() => oide.invoke('agents.stop', { agentId }), 'Could not stop');
}

/**
 * Idempotent in main: a branch that already has a PR gets that PR back (`existing`), never an error.
 * Main writes the title and body (the agent's draft, else the project's PR template and title rules).
 */
export async function openPullRequest(agentId: string): Promise<boolean> {
  let url = '';
  const ok = await run(async () => {
    const r = await oide.invoke('git.openPr', { agentId });
    url = r.url;
    if (r.existing) toast(`This branch already has pull request${r.number ? ` #${r.number}` : ''}: opening it.`, 'info', { agentId });
  }, 'Could not open a pull request');
  if (ok && url) await run(() => oide.invoke('shell.openExternal', { url }), 'Could not open the pull request page');
  return ok;
}

/**
 * Push to PR: follow-up work after the PR was opened (new commits, and files the agent did not
 * commit, which main commits on its behalf) goes up to the same pull request.
 */
export async function pushToPullRequest(agentId: string): Promise<boolean> {
  let result: { url: string; number: number; committed: boolean; pushed: number } | undefined;
  const ok = await run(async () => {
    result = await oide.invoke('git.pushToPr', { agentId });
  }, 'Could not push to the pull request');
  if (ok && result) {
    const r = result;
    const view = { label: 'View', run: () => void oide.invoke('shell.openExternal', { url: r.url }).catch(() => {}) };
    if (r.pushed === 0) toast(`Pull request #${r.number} is already up to date.`, 'info', { agentId });
    else toast(`Pushed ${r.pushed} ${r.pushed === 1 ? 'commit' : 'commits'} to pull request #${r.number}${r.committed ? ' (uncommitted files committed first)' : ''}.`, 'success', { agentId, action: view });
  }
  return ok;
}

// ---------- shared clock (one interval for every tile) ----------

const subscribers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let now = Date.now();

function subscribe(cb: () => void): () => void {
  subscribers.add(cb);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      subscribers.forEach((fn) => fn());
    }, 30_000);
  }
  return () => {
    subscribers.delete(cb);
    if (!subscribers.size && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** Current time, refreshed every 30 s (durations on tiles: "Running · 14m"). */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now);
}

/** Whether this time has passed, on the same clock; renders again only when that changes. */
export function useIsPast(ts: number | undefined): boolean {
  return useSyncExternalStore(subscribe, () => ts !== undefined && ts <= now);
}
