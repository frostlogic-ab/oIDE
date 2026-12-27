/**
 * What a board card says about an agent working on it (kanban-boards.md › What the agent is doing): one short state in
 * words, its colour and what explains it. The tile and the card panel both ask here, so they always agree. Pure: from
 * `stores/agents.ts` it takes only the predicates on a summary.
 */
import { needsPerson, needsPersonPathsText, type AgentSummary } from '@oide/protocol';
import { agentStatusMeta, statusColors as C } from '@oide/ui';
import { gateTip, needsPersonTip } from '../../../lib/badgeTips';
import { placeOf } from '../../../lib/line';
import { isNeedsYou, isVerifying, onWall, waitsForChecksAccept } from '../../../stores/agents';
import { verificationBadge } from '../../Review/verification';
import { tileStatusLabel } from '../../Wall/logic';

export interface CardAgentState {
  label: string;
  color: string;
  /** The tooltip's lines; none when the label says it all. */
  tip: string[];
}

/** Submitted work, at rest: only then does the gate's last word stand (a new turn makes it old). */
const submitted = (a: AgentSummary): boolean => a.status === 'ready-for-review' || a.status === 'done';

export function cardAgentState(a: AgentSummary): CardAgentState {
  const v = a.verification;
  if (isNeedsYou(a) || (submitted(a) && v?.state === 'needs-person')) return { label: 'Needs you', color: C.warn, tip: needsYouTip(a) };
  if (v?.state === 'fixing' && (submitted(a) || a.status === 'running' || a.status === 'starting')) {
    // The agent is at work on it: amber stays for what waits for the person.
    return { label: 'Fixing', color: C.ok, tip: [`${verificationBadge(v).label}.`, ...gateTip(v)] };
  }
  if (v && isVerifying(a)) return { label: 'Checking', color: C.review, tip: [`${verificationBadge(v).label}.`, ...gateTip(v)] };
  if (v && submitted(a)) return { label: verificationBadge(v).label, color: v.state === 'verified' ? C.ok : C.dim, tip: gateTip(v) };
  const meta = agentStatusMeta(a.status);
  return { label: a.status === 'running' ? 'Working' : tileStatusLabel(a, meta.label), color: meta.color, tip: [] };
}

/** What it needs ("Needs permission.", "Gate failed."), then the gate's reason or the paths that need a person. */
function needsYouTip(a: AgentSummary): string[] {
  const v = a.verification;
  const what = `${placeOf(a).text}.`;
  if (!submitted(a) || waitsForChecksAccept(a)) return [what];
  if (v && (v.state === 'failed' || v.state === 'checks-missing' || v.state === 'needs-person')) return [what, ...gateTip(v)];
  if (needsPerson(a)) return [what, ...needsPersonTip(a.needsPerson!.count, needsPersonPathsText(a.needsPerson!))];
  return [what];
}

/**
 * Whether the card panel offers Open review: submitted work that is ready or waits for the person, not while oIDE checks
 * it or the agent fixes it. A permission or a question is answered in Focus, which the agent's title opens. Never for a
 * reviewer, a video export session or an artifact's own agent: Review has no diff of theirs.
 */
export function canOpenReview(a: AgentSummary): boolean {
  if (!submitted(a) || a.reviewOf || a.purpose === 'video-export' || !onWall(a)) return false;
  return waitsForChecksAccept(a) || !(isVerifying(a) || a.verification?.state === 'fixing');
}
