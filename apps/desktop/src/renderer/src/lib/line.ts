/**
 * The line (wiki screen-wall.md › The line): which of the five steps an agent is in, and its small status mark
 * with a short text. The line, the river, the answer cards and Focus all ask here, so they always agree. Pure: it
 * renders nothing and reads no store (from `stores/agents.ts` it takes only the predicates on a summary).
 */
import { isOverBudget, needsPerson, waitsAfterAutoBlock, type AgentStatus, type AgentSummary, type AgentVerification } from '@oide/protocol';
import { agentStatusMeta } from '@oide/ui';
import { checksMissingLabel, verificationBadge } from '../screens/Review/verification';
import { tileStatusLabel } from '../screens/Wall/logic';
import { isNeedsYou, onWall, waitsForChecksAccept } from '../stores/agents';

/** The steps, in the order work goes through them (the design's columns, left to right). */
export const LINE_STEPS = ['queued', 'working', 'checking', 'ready', 'landed'] as const;
export type LineStep = (typeof LINE_STEPS)[number];

export const LINE_MARKS = ['queued', 'permission', 'question', 'stopped', 'limit', 'failed', 'failing', 'ended', 'running', 'unchecked', 'checks', 'review', 'ready', 'landed'] as const;
export type LineMark = (typeof LINE_MARKS)[number];

/** An agent's place on the line. `text` is its status in a few words, for the tooltip and the accessible name. */
export interface LinePlace {
  step: LineStep;
  mark: LineMark;
  text: string;
  /** Why the gate handed the work to the person, in its own words; only on the marks `failed` and `unchecked`. */
  why?: string;
}

/** Every mark belongs to one step, so an agent's step and its mark can never disagree. */
const STEP_OF: Record<LineMark, LineStep> = {
  queued: 'queued',
  permission: 'working',
  question: 'working',
  stopped: 'working',
  limit: 'working',
  failed: 'working',
  failing: 'working',
  ended: 'working',
  running: 'working',
  unchecked: 'checking',
  checks: 'checking',
  review: 'checking',
  ready: 'ready',
  landed: 'landed',
};

/** Work at rest: only then does the verification gate say where it is (`settled` in stores/agents.ts). */
type SettledStatus = 'ready-for-review' | 'done';

/** The mark of an agent that is not at rest. A new status does not compile until it has one. */
const STATUS_MARK: Record<Exclude<AgentStatus, SettledStatus>, LineMark> = {
  queued: 'queued',
  starting: 'running',
  running: 'running',
  'waiting-on-job': 'running',
  // oIDE never resumes it on its own, so it stands still until the person does.
  'rate-limited': 'limit',
  'needs-permission': 'permission',
  'has-question': 'question',
  // It asked nothing (ADR 0064), so it never looks like a question.
  'turn-ended': 'ended',
  paused: 'stopped',
  stopped: 'stopped',
  error: 'stopped',
};

/**
 * The mark of submitted work, by what the gate says. A new gate state does not compile until it has one. Where the gate
 * stopped and the person goes on (`isGateFailed`), the mark is never one of work oIDE is still on.
 */
const GATE_MARK: Record<AgentVerification['state'], LineMark> = {
  fixing: 'failing',
  failed: 'failed',
  checking: 'checks',
  'base-failing': 'checks',
  'checks-missing': 'unchecked',
  reviewing: 'review',
  verified: 'ready',
  'needs-person': 'ready',
};

const place = (mark: LineMark, text: string): LinePlace => ({ step: STEP_OF[mark], mark, text });

const AUTO_BLOCKED = 'Auto mode blocked an action';

/**
 * Where the agent is, or undefined when it is not on the line: a reviewer (the builder it reviews stands for it), an
 * agent the Wall leaves out (`onWall`), and an archived one that did not merge.
 *
 * Autopilot's `lineNodeOf` says the same for the stages it knows (line.test.ts holds them together), but it has no
 * answer for project-folder agents and one `needs_you` for cases that sit in different steps here.
 */
export function lineMarkOf(a: AgentSummary): LinePlace | undefined {
  if (a.reviewOf || !onWall(a) || (a.archived && a.archived.reason !== 'merged')) return undefined;
  return placeOf(a);
}

/** The mark and text of any agent, on the line or not: Focus also lists the open agent when it is a reviewer or archived. */
export function placeOf(a: AgentSummary): LinePlace {
  if (a.archived) return place('landed', a.archived.reason === 'merged' ? 'Merged' : 'Archived');
  if (a.status === 'ready-for-review' || a.status === 'done') return settledPlace(a);

  if (isOverBudget(a)) return place('stopped', 'Over its budget');
  if (a.status !== 'has-question' && waitsAfterAutoBlock(a)) return place('question', AUTO_BLOCKED);
  const mark = STATUS_MARK[a.status];
  if (mark === 'limit') return place(mark, 'Waits for the plan limit');
  // At work on what the gate sent back.
  if (mark === 'running' && a.verification?.state === 'fixing') return place('failing', verificationBadge(a.verification).label);
  return place(mark, tileStatusLabel(a, agentStatusMeta(a.status).label));
}

/** Submitted work: the gate decides. Without a gate result it is ready to read, and the text claims nothing more. */
function settledPlace(a: AgentSummary): LinePlace {
  const v = a.verification;
  if (waitsForChecksAccept(a)) return place('unchecked', checksMissingLabel('not-accepted', a.checksRun?.firstAccept));
  const mark = v ? GATE_MARK[v.state] : 'ready';
  if (v && (mark === 'failed' || mark === 'unchecked')) return { ...place(mark, verificationBadge(v).label), why: v.reason?.trim() || undefined };
  if (v && mark !== 'ready') return place(mark, verificationBadge(v).label);
  // Not the badge's "Checked, needs a person": the gate also ends here when its checks were skipped.
  if (needsPerson(a) || v?.state === 'needs-person') return place('ready', 'Needs a person');
  if (waitsAfterAutoBlock(a)) return place('ready', AUTO_BLOCKED);
  return place('ready', v ? verificationBadge(v).label : 'Ready for review');
}

export function lineStepOf(a: AgentSummary): LineStep | undefined {
  return lineMarkOf(a)?.step;
}

/** A status chip inside a step: the agents with this mark, and the words after their number. */
export interface LinePart {
  mark: ChipMark;
  label: (n: number) => string;
  /** The label where there is less room. */
  short: (n: number) => string;
}

/** The marks that have a chip. */
export type ChipMark = Exclude<LineMark, 'queued' | 'ready' | 'landed'>;

const needYou = (n: number): string => (n === 1 ? 'needs you' : 'need you');
const questions = (n: number): string => (n === 1 ? 'question' : 'questions');

const PARTS: Partial<Record<LineStep, readonly LinePart[]>> = {
  working: [
    { mark: 'running', label: () => 'running', short: () => 'running' },
    { mark: 'failing', label: () => 'failing checks', short: () => 'failing' },
    { mark: 'failed', label: (n) => `failed, ${needYou(n)}`, short: () => 'failed' },
    { mark: 'permission', label: (n) => (n === 1 ? 'needs permission' : 'need permission'), short: () => 'permission' },
    { mark: 'question', label: questions, short: questions },
    { mark: 'stopped', label: () => 'stopped', short: () => 'stopped' },
    { mark: 'limit', label: () => 'plan limit', short: () => 'limit' },
    { mark: 'ended', label: () => 'turn ended', short: () => 'ended' },
  ],
  checking: [
    { mark: 'unchecked', label: (n) => `not checked, ${needYou(n)}`, short: needYou },
    { mark: 'checks', label: () => 'in checks', short: () => 'checks' },
    { mark: 'review', label: () => 'in review', short: () => 'review' },
  ],
};

/** The status chips of a step, in the design's order. Steps with one kind of agent have none. */
export function lineParts(step: LineStep): readonly LinePart[] {
  return PARTS[step] ?? [];
}

/** What waits for the person comes first in its step, and turns that ended before work that goes on; marks that are not here go by age alone. */
const STEP_ORDER: readonly LineMark[] = ['permission', 'question', 'stopped', 'limit', 'failed', 'unchecked', 'failing', 'ended', 'running'];
/** Focus's Needs you: as in the steps, then submitted work that waits for the person. */
const NEEDS_ORDER: readonly LineMark[] = [...STEP_ORDER, 'checks', 'ready'];

const rankIn = (order: readonly LineMark[], mark: LineMark): number => (order.includes(mark) ? order.indexOf(mark) : order.length);

const byAge = (x: AgentSummary, y: AgentSummary): number => x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1);

/**
 * The agents of `agents` that are in the step, in the design's order: in Working and Checking by mark, then oldest
 * first; landed work newest first.
 */
export function sortStep(step: LineStep, agents: readonly AgentSummary[]): AgentSummary[] {
  return agents
    .flatMap((agent) => {
      const at = lineMarkOf(agent);
      return at?.step === step ? [{ agent, rank: rankIn(STEP_ORDER, at.mark) }] : [];
    })
    .sort((x, y) => x.rank - y.rank || (step === 'landed' ? landedAt(y.agent) - landedAt(x.agent) : 0) || byAge(x.agent, y.agent))
    .map((x) => x.agent);
}

const landedAt = (a: AgentSummary): number => a.archived?.at ?? 0;

/**
 * The order J and K walk: the columns from left to right, each from top to bottom. Landed agents are left out: their
 * work is done, so the keys never stop there.
 */
export function lineOrder(agents: readonly AgentSummary[]): AgentSummary[] {
  return LINE_STEPS.filter((step) => step !== 'landed').flatMap((step) => sortStep(step, agents));
}

/** The groups of Focus's agent list, top to bottom (the design's order). */
export const LINE_GROUPS = ['needs', 'ready', 'working', 'checking', 'queued'] as const;
export type LineGroup = (typeof LINE_GROUPS)[number];

/**
 * The agents of `agents` that are on the line and not landed, by group; empty groups are left out. An agent that needs
 * the person (`isNeedsYou`, what N goes to) is only in `needs`, whatever its step.
 */
export function lineGroups(agents: readonly AgentSummary[]): Array<{ group: LineGroup; agents: AgentSummary[] }> {
  const rank = (a: AgentSummary) => rankIn(NEEDS_ORDER, placeOf(a).mark);
  const needs = agents.filter((a) => isNeedsYou(a) && lineStepOf(a) && lineStepOf(a) !== 'landed').sort((x, y) => rank(x) - rank(y) || byAge(x, y));
  const rest = agents.filter((a) => !isNeedsYou(a));
  return LINE_GROUPS.map((group) => ({ group, agents: group === 'needs' ? needs : sortStep(group, rest) })).filter((g) => g.agents.length > 0);
}
