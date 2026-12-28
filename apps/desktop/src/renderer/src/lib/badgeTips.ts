/**
 * The words behind the Autopilot line's badges and chips: the Wall tile's verification, reviewer,
 * verdict, Needs a person and Started by Autopilot badges, the board's Next, Blocked, Not approved and
 * Changed since approved chips, and the Autopilot hold line. One place, so a badge's tooltip, the
 * one-time tip (`OnceTip`) that teaches it and the wiki say the same thing.
 *
 * A tooltip is a list of lines: first the specifics of this badge (round, reason, file count, blockers,
 * a number), then the fixed sentence. Pure: no React, no stores.
 */
import { AGENT_PROVIDER_LABELS, autopilotAccountText, budgetSpendText, followUpLine, resolutionLine, reviewedByLine, type AgentBudget, type AgentProvider, type AgentVerification, type AutopilotHoldReason, type AutopilotNextAccount, type AutopilotTriageProblem, type MainUnknownWhy, type ReviewVerdict, mainUnknownText } from '@oide/protocol';
import { formatResetWhen } from './format';
import { roundText } from '../screens/Review/verification';

/** A one-time tip's title and the fixed sentence it shares with the badge's tooltip. */
export interface TipText {
  title: string;
  body: string;
}

// ── Verification gate (ADR 0036) ─────────────────────────────────────────────

export type GateState = AgentVerification['state'];

/** Every gate state's fixed wording. `wall.verifying` teaches both `checking` and `reviewing`. */
export const GATE_TIPS: Record<GateState, TipText> = {
  checking: {
    title: 'oIDE is checking this work',
    body: "It runs the project's checks, then the reviewer if it's on, and sends failures back to the agent before you see it.",
  },
  reviewing: {
    title: 'An independent reviewer reads it',
    body: 'A read-only reviewer agent reads the change. What it finds goes back to the agent before you see it.',
  },
  fixing: {
    title: 'Fixing what failed',
    body: 'The agent got the failures from oIDE and is fixing them. After a few rounds it hands over to you.',
  },
  verified: {
    title: 'Verified',
    body: "The checks that ran passed, and the reviewer agreed if it was on. It's evidence, not proof: still read the change.",
  },
  failed: {
    title: 'Over to you',
    body: "The gate couldn't get this through on its own. It waits under Needs you.",
  },
  'needs-person': {
    title: 'Needs your review',
    body: "This change touches paths your project marks as always needing a person, so it can't be Verified on its own.",
  },
  'base-failing': {
    title: 'Not caused by this branch',
    body: 'The checks that failed here fail on main too, so oIDE sent nothing back and used no round. It checks again when main is merged in.',
  },
  'checks-missing': {
    title: 'Checks did not run',
    body: "The project declares checks, but none ran on this work, so it isn't Verified, and it is never opened as a pull request or landed. The reason says what gets them to run: accept a changed list in Review, fix an unreadable checks file, or merge main into the branch.",
  },
};

/** The gate badge's tooltip: the round and the reason when there is one, then what the state means. */
export function gateTip(v: Pick<AgentVerification, 'state' | 'round' | 'maxRounds' | 'reason'>): string[] {
  const reason = v.reason?.trim();
  return [`${roundText(v)}${reason ? `. ${reason}` : ''}${/[.!?]$/.test(reason ?? '') ? '' : '.'}`, GATE_TIPS[v.state].body];
}

// ── Reviewer agents and their verdict (ADR 0034) ─────────────────────────────

export const REVIEWER_TIP = 'It reads the change read-only and gives one verdict, pass or fail. A verdict alone never merges anything.';

/** A reviewer tile's badge: whose work it reviews, then what a reviewer does. */
export function reviewerTip(provider: AgentProvider, builderTitle: string | undefined): string[] {
  return [`A read-only ${AGENT_PROVIDER_LABELS[provider]} reviewer for ${builderTitle ?? 'another agent'}.`, REVIEWER_TIP];
}

export const VERDICT_TIPS: Record<ReviewVerdict['result'], string> = {
  pass: "The reviewer found nothing that blocks it. It's an opinion, not proof: still read the change.",
  fail: 'Open Review to read each finding.',
};

/** A builder tile's verdict badge: who reviewed it and its summary, then what the verdict means. */
export function verdictTip(v: Pick<ReviewVerdict, 'result' | 'summary' | 'provider' | 'builderProvider' | 'fallbackReason' | 'resolution' | 'followUp'>): string[] {
  const summary = v.summary.trim().slice(0, 200);
  const scoped = resolutionLine(v) ?? followUpLine(v);
  return [`${reviewedByLine(v)}.`, ...(scoped ? [`${scoped}.`] : []), ...(summary ? [summary] : []), VERDICT_TIPS[v.result]];
}

// ── Paths that always need a person (ADR 0035) ───────────────────────────────

/**
 * "3 changed files always need a person's review.", the paths ("Paths: .oide/checks.json and 2 more")
 * when known, then the gate's needs-person sentence.
 */
export function needsPersonTip(files: number, paths?: string): string[] {
  return [`${files} changed ${files === 1 ? 'file always needs' : 'files always need'} a person's review.`, ...(paths ? [`Paths: ${paths}.`] : []), GATE_TIPS['needs-person'].body];
}

// ── Autopilot (ADR 0039) ─────────────────────────────────────────────────────

/** The Wall's "Started by Autopilot" badge (`wall.started-by-autopilot`). */
export const STARTED_BY_AUTOPILOT_TIP: TipText = {
  title: 'Started for a card you approved',
  body: "Autopilot started this agent. It never runs in Bypass and can't start other agents.",
};

export function startedByAutopilotTip(cardTitle: string, budget?: AgentBudget): string[] {
  return [`Started by Autopilot for the card ${cardTitle}, which you approved.`, STARTED_BY_AUTOPILOT_TIP.body, ...budgetTip(budget)];
}

/** The Wall's "Started by schedule" badge. */
export function startedByScheduleTip(budget?: AgentBudget): string[] {
  return ['Started by one of your schedules (Settings › Agents › Schedules), with nobody watching.', ...budgetTip(budget)];
}

/** The Wall's "Budget" badge: a hand-started agent with a budget per card (Settings: budget hand-started agents). */
export function handBudgetTip(budget?: AgentBudget): string[] {
  return ['A budget per card: past it, oIDE pauses this agent after its turn and hands it to you.', ...budgetTip(budget)];
}

/** Budget per card (ADR 0039): "Spent so far: 1.2M of 2M tokens · 40 min of 3 h." (nothing without a budget). */
export function budgetTip(budget?: AgentBudget): string[] {
  if (!budget) return [];
  return [`Spent so far: ${budgetSpendText(budget)}.`];
}

/** The queue card's "Next" chip (`board.autopilot-next`). */
export const NEXT_CHIP_TIP: TipText = {
  title: 'Starts next',
  body: 'Autopilot starts this card as soon as a slot is free and your plan allows it.',
};

/** The Next chip while Autopilot holds (paused, the plan, a slot, trust, sign-in, the day's starts). */
export const NEXT_CHIP_HELD_TIP = 'Autopilot starts this card first once it can. The line beside the Autopilot switch says what it waits for.';

/**
 * The Next chip's tooltip. It promises a start only while what holds the card is a slot (a full computer, or one kept
 * free for work being verified) or the plan (or nothing); paused, untrusted, signed out, the day's starts or the review
 * limit point at the line.
 */
export function nextChipTip(holding: AutopilotHoldReason | undefined): string {
  return !holding || holding === 'no_slot' || holding === 'gate_reserve' || holding === 'rate_limited' || holding === 'usage_ceiling' ? NEXT_CHIP_TIP.body : NEXT_CHIP_HELD_TIP;
}

/** The board header's state line while Autopilot holds (`board.autopilot-holding`). */
export const AUTOPILOT_HOLDING_TIP: TipText = {
  title: 'Waiting, not stuck',
  body: 'This line says why Autopilot is holding. It starts again on its own when that changes.',
};

/** What a hold's tooltip may give as its number; each is optional (an older main sends fewer). */
export interface HoldNumbers {
  /** The account's tightest plan window, 0..1 (only with `usage_ceiling`). */
  usage?: number;
  /** Settings › Agents › Autopilot's plan usage ceiling, 0..1. */
  usageCeiling?: number;
  /** Starts from this board today, and the cap per day. */
  startsToday?: number;
  startsPerDay?: number;
  /** Settings › Agents › Autopilot's review limit. */
  reviewWip?: number;
  /** Settings › Agents › Max running. */
  maxRunning?: number;
  /** A check main fails (only with `main_failing`). */
  mainFailing?: string;
  /** When the hold is known to end by itself (only with `rate_limited` and `usage_ceiling`). */
  until?: number;
  /** The CLI that is signed out (only with `signed_out`; unset from an older main). */
  signedOut?: AutopilotNextAccount;
  /** With `main_failing`: oIDE could not run that check on main's tip twice in a row, and why. */
  mainUnknown?: MainUnknownWhy;
}

/** " at 4:02 PM (in 2 h 10 min)" while the time a hold is known to end is ahead; else nothing. */
const atEnd = (until: number | undefined): string => (until !== undefined && until > Date.now() ? ` at ${formatResetWhen(until)}` : '');

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Every hold reason's tooltip, with its number when there is one ("Plan usage 84%, ceiling 80%."). */
export const AUTOPILOT_HOLD_TIPS: Record<AutopilotHoldReason, (n: HoldNumbers) => string[]> = {
  no_slot: (n) => [
    n.maxRunning !== undefined ? `Every running slot is in use (Max running ${n.maxRunning}), an agent is queued, or Autopilot started one less than a minute ago.` : 'Every running slot is in use, an agent is queued, or Autopilot started one less than a minute ago.',
    'It starts the next card on its own when a slot frees up.',
  ],
  gate_reserve: (n) => [
    n.maxRunning !== undefined
      ? `A running slot is kept free (Max running ${n.maxRunning}) for work whose checks are running, so its reviewer or its fix starts at once instead of waiting behind a new card.`
      : 'A running slot is kept free for work whose checks are running, so its reviewer or its fix starts at once instead of waiting behind a new card.',
    'Autopilot starts the next card once that work is verified or sent back (Settings › Agents › Autopilot).',
  ],
  rate_limited: (n) => ['The plan is rate-limited.', `Autopilot starts again on its own${atEnd(n.until) && `${atEnd(n.until)},`} two minutes after the reset; it never retries in a loop.`],
  usage_ceiling: (n) => {
    const ceiling = pct(n.usageCeiling ?? 0.8);
    return [n.usage !== undefined ? `Plan usage ${pct(n.usage)}, ceiling ${ceiling}.` : `Plan usage is at or above the ceiling of ${ceiling}.`, 'Autopilot starts again once usage drops below it (Settings › Agents › Autopilot).', ...(atEnd(n.until) ? [`The plan window resets${atEnd(n.until)}, and it starts again on its own then.`] : [])];
  },
  daily_cap: (n) => [
    n.startsToday !== undefined && n.startsPerDay !== undefined ? `${n.startsToday} of ${n.startsPerDay} starts used today.` : "Today's starts for this board are used up.",
    'Autopilot starts again on its own after midnight (Settings › Agents › Autopilot).',
  ],
  review_wip: (n) => [
    n.reviewWip !== undefined ? `${n.reviewWip} or more Autopilot agents wait for you.` : 'Too many Autopilot agents wait for you.',
    'They count over every board and project. Each waits for your review, a permission, an answer, or after an error or a failed gate. Deal with one to let Autopilot start the next card.',
  ],
  paused: () => ['Autopilot is paused on every board.', 'Agents already running keep running. Nothing new starts until you resume it.'],
  nothing_eligible: () => ['No card in the queue is approved, unchanged, unblocked and without a live agent.', 'Autopilot starts one on its own as soon as there is one.'],
  triaging: () => ["Approved cards wait for the board's triage agent to check them before a builder starts. Those it finds ready start on their own.", 'Turn triage off in Settings › Agents › Autopilot.'],
  untrusted: () => ["The board's project is not trusted, or not open, so nothing starts."],
  signed_out: ({ signedOut }) => [
    `${signedOut ? autopilotAccountText(signedOut) : 'The CLI Autopilot starts agents on'} is not signed in, so every start would fail.`,
    signedOut ? `Sign in from Settings › ${AGENT_PROVIDER_LABELS[signedOut.provider]}.` : "Sign in from that CLI's own section in Settings.",
  ],
  main_failing: (n) =>
    n.mainUnknown
      ? [
          `oIDE could not run ${n.mainFailing ?? 'the check'} on main: ${mainUnknownText(n.mainUnknown)}.`,
          'The hold is about this machine, not the code. Fix that, then Check main again.',
        ]
      : [
          n.mainFailing ? `Main fails ${n.mainFailing}, one of the project's checks.` : "Main fails one of the project's checks.",
          'A new agent would start from a broken base. oIDE looks at main again every couple of minutes, and Autopilot starts again once it passes (Settings › Agents › Autopilot). Fixed it? Check main again.',
        ],
};

// ── Triage before dispatch (ADR 0057) ────────────────────────────────────────

/** Why the board's last triage start or round left cards without a verdict (`triageProblem`), after "Triage stopped: ". */
export const TRIAGE_PROBLEM_TEXT: Record<AutopilotTriageProblem, string> = {
  busy: 'the board has the most conversations open',
  error: 'the triage agent ended with an error',
  no_verdict: 'the triage agent ended without a verdict for every card',
};

/** The Autopilot line's tooltip while triage stopped: what happens next, and the button. */
export function triageProblemTip(problem: AutopilotTriageProblem, retryAt: number | undefined, now = Date.now()): string[] {
  const fix =
    problem === 'busy' ? 'Close a conversation in the Agent panel, or ' : problem === 'error' ? 'Open the triage conversation to see why, or ' : 'Open the triage conversation to read what it said, or ';
  const when = retryAt !== undefined && retryAt > now ? `Autopilot tries again in ${Math.max(1, Math.round((retryAt - now) / 60_000))} min. ` : 'Autopilot tries again in a few minutes. ';
  return [`${when}${fix}press Triage again.`, 'It never retries in a loop.'];
}

/** The board's Triaging chip: an approved card waiting for the triage agent's verdict. */
export const TRIAGING_CHIP_TIP: TipText = {
  title: 'Waiting for triage',
  body: "You approved this card. The board's triage agent checks it in the Agent panel before Autopilot starts an agent on it; its edits keep your approval.",
};

/** The board's Needs you chip: triage sent the card back to the person (`needs_person`). */
export const NEEDS_YOU_CHIP_TIP: TipText = {
  title: 'Triage needs you',
  body: 'The triage agent wants you to look at this card before Autopilot starts it. Open it to read why, edit it, or Approve as it is.',
};

// ── Board approvals and blockers (ADR 0037) ──────────────────────────────────

export type ApprovalState = 'approved' | 'changed' | 'none';

/**
 * A queue card's approval states: the one-time tip (title, body), the card panel's approval line
 * (`chip`, `approvalText`) and the board chip's tooltip (`approvalTip`).
 */
export const APPROVAL_TIPS: Record<ApprovalState, TipText & { chip: string }> = {
  approved: {
    title: 'Approved by you',
    chip: 'Approved by a person',
    body: "Moving a card into this column approves it for an agent. Only a move you make yourself counts: agents and pulled files can't approve.",
  },
  changed: {
    title: 'Changed after you approved it',
    chip: 'Changed since you approved it',
    body: 'Read what changed, then approve it again.',
  },
  none: {
    title: 'Waiting for your approval',
    chip: 'Not approved by a person',
    body: 'Something other than you put this card here, an agent or a pull. Read it, then press Approve if it should run.',
  },
};

export function approvalTip(state: ApprovalState): string[] {
  return [`${APPROVAL_TIPS[state].chip}.`, APPROVAL_TIPS[state].body];
}

export const BLOCKED_TIP: TipText = {
  title: 'Waiting on other cards',
  body: 'This card waits until every card in Blocked by reaches a done column.',
};

/**
 * The quiet No criteria chip on a queued card whose description has no acceptance criteria (kanban-boards.md ›
 * Acceptance criteria): the gate's reviewer judges the work against them.
 */
export const NO_CRITERIA_TIP = ['No criteria: the reviewer can only guess.', 'Open the card and add acceptance criteria: a list of what done means, each one testable.'] as const;

/** The Blocked chip: each card it still waits for, by title and column, then the fixed sentence. */
export function blockedTip(waitingFor: ReadonlyArray<{ title: string; column?: string }>): string[] {
  const list = waitingFor.map((c) => (c.column ? `${c.title} (${c.column})` : c.title)).join(', ');
  return [`Waiting for ${list || 'other cards'}.`, BLOCKED_TIP.body];
}
