/** What the line's rows and the Focus header say next to an agent's status text: its colour, and how long it has had it. Pure. */
import { isOverBudget, type AgentSummary } from '@oide/protocol';
import { heldByVault } from '../stores/vaultRequests';
import { formatDuration, formatResetTime } from './format';
import type { LineMark } from './line';

/** The colour of a status where it is written out (the design's tones; `StatusMark` draws the same ones). */
export const MARK_COLOR: Record<LineMark, string> = {
  queued: 'var(--color-ink-3)',
  vault: 'var(--color-warn)',
  permission: 'var(--color-warn)',
  question: 'var(--color-warn)',
  stopped: 'var(--color-bad)',
  limit: 'var(--color-warn)',
  failed: 'var(--color-warn)',
  failing: 'var(--color-bad)',
  ended: 'var(--color-ink-3)',
  running: 'var(--color-ok)',
  unchecked: 'var(--color-warn)',
  checks: 'var(--color-ok)',
  review: 'var(--color-ok)',
  ci: 'var(--color-bad)',
  conflicts: 'var(--color-warn)',
  fixing: 'var(--color-warn)',
  person: 'var(--color-review)',
  unverified: 'var(--color-review)',
  ready: 'var(--color-review)',
  landed: 'var(--color-ink-3)',
};

/** When the plan limit resets, or did (`past`), of an agent that waits for it; undefined when the CLI gave no time. */
export function limitReset(agent: AgentSummary, past: boolean): string | undefined {
  if (agent.status !== 'rate-limited' || !agent.rateLimitResetAt) return undefined;
  return `${past ? 'reset' : 'resets'} ${formatResetTime(agent.rateLimitResetAt)}`;
}

/** How long the agent has had this status, only where its summary records when that began. */
export function statusTime(agent: AgentSummary, mark: LineMark, now: number): string | undefined {
  if (agent.status === 'rate-limited') return limitReset(agent, (agent.rateLimitResetAt ?? 0) <= now);
  const since = statusSince(agent, mark);
  return since === undefined ? undefined : formatDuration(now - since);
}

function statusSince(agent: AgentSummary, mark: LineMark): number | undefined {
  if (heldByVault(agent)) return agent.vaultWait!.since;
  const gate = agent.verification;
  switch (mark) {
    case 'permission':
    case 'question':
      return agent.pendingPermission?.createdAt;
    case 'running':
    case 'failing':
      return agent.status === 'waiting-on-job' ? agent.jobWaitSince : agent.runningSince;
    case 'stopped':
      return isOverBudget(agent) ? agent.budget?.over?.at : agent.status === 'stopped' ? agent.interrupted?.at : undefined;
    case 'failed':
      return gate?.finishedAt;
    case 'unchecked':
      // Without an end, its check run waits for the checks list to be accepted.
      return gate?.finishedAt ?? gate?.startedAt;
    case 'checks':
      return gate?.state === 'checking' ? gate.startedAt : gate?.finishedAt;
    case 'fixing':
      return agent.prFix?.sentAt;
    case 'person':
    case 'unverified':
    case 'ready':
      return gate ? gate.finishedAt : agent.review?.submittedAt;
    default:
      return undefined;
  }
}
