/**
 * The board header's Autopilot switch and state line (ADR 0039), on the left of the header's strip
 * (ArtifactHeader.tsx), where the line takes the room there is and is cut short when it must (its full
 * text then shows in its tooltip). On or off is kept by main on this machine only; the first switch-on asks in a native dialog (main's), so a click here can be declined
 * there. The line says what Autopilot does next: "Next: <card> · waiting for a free slot",
 * "Holding: plan usage above 80%", "3 cards are not approved by a person". With an account pool it names the
 * account the next start would use ("Next: <card> · starting on Work (Claude Code)"), and an account hold says
 * it is the whole pool ("Holding: every account Autopilot may use is at the usage ceiling (80%)").
 *
 * What a person can do about a hold is a link beside the line (`autopilotHoldAction`): Resume all boards, Change the limit,
 * Sign in to <CLI>, Trust this project…, Check main again. At the review limit, Show them comes first: the agents that wait
 * for the person, whatever board or project they are on (WaitingAgentsDialog.tsx).
 *
 * When the switch can't go on, it stays focusable (aria-disabled) and says why on hover and focus,
 * and the one action that fixes it sits next to it: Trust this project…, or Columns and properties….
 *
 * On a phone it is a row of the strip: the line, or why the switch can't go on, in full, and the links beside or under it.
 *
 * "Ready: 7 of 9" opens the Autopilot readiness panel (ReadinessPanel.tsx). Switching Autopilot on while a
 * station is missing opens that panel too, once main's first-time dialog has closed (whatever the answer).
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { autopilotAccountText, autopilotHoldText, boardLongWaitText, resolveRoles, type AutopilotBoardStatus, type AutopilotHoldReason, type AutopilotTriageProblem, type ArtifactMeta, type KanbanBoard } from '@oide/protocol';
import { Toggle, Tooltip, cn } from '@oide/ui';
import { TIP_TRIGGER, TipLines } from '../../../components/TipLines';
import { AUTOPILOT_HOLDING_TIP, AUTOPILOT_HOLD_TIPS, TRIAGE_PROBLEM_TEXT, triageProblemTip } from '../../../lib/badgeTips';
import { autopilotHoldAction, type AutopilotHoldAction } from '../../../lib/autopilotHold';
import { STRIP_ROW, STRIP_TEXT } from '../ArtifactHeader';
import { useArtifactFeedback } from '../feedbackStore';
import { ipcErrorMessage } from '../../../lib/bridge';
import { formatResetTime, plural } from '../../../lib/format';
import { usePhone } from '../../../lib/phone';
import { openProjectSettings, returnToBoard } from '../../../lib/projectSettings';
import { trackHoldAction, trackWaitingList } from '../../../lib/telemetry';
import { pauseAutopilot, useAutopilot } from '../../../stores/autopilot';
import { useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useTerminals } from '../../../stores/terminals';
import { toast } from '../../../stores/ui';
import { OnceTip } from '../../../components/OnceTip';
import { readyCount, type Station } from './readiness';
import { WaitingAgentsDialog } from './WaitingAgentsDialog';

const LINK = 'shrink-0 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12px] whitespace-nowrap touch:min-h-11';

/** Why nothing in the queue can start, with counts: "2 cards are not approved by a person", "1 card waits for its blockers". */
export function nothingEligibleText(status: AutopilotBoardStatus, board: KanbanBoard): string {
  return nothingEligibleFrom(status, board.columns.find((c) => c.id === resolveRoles(board).queue)?.name);
}

/**
 * `nothingEligibleText` from the queue column's name alone (undefined: the board has no queue column). With triage
 * on (`triage`, ADR 0057) it counts approved cards that wait for triage and those triage sent back to the person.
 */
export function nothingEligibleFrom(status: AutopilotBoardStatus, queueName: string | undefined, triage = true): string {
  if (queueName === undefined) return 'Choose a queue column in Columns and properties';
  const blocked = status.blocked ?? 0;
  const busy = status.busy ?? 0;
  const unapproved = status.unapproved;
  const untriaged = triage ? (status.untriaged ?? 0) : 0;
  const needsYou = triage ? (status.needsPerson ?? 0) : 0;
  const reasons = [unapproved, blocked, busy, untriaged, needsYou].filter((n) => n > 0).length;
  if (reasons === 0) {
    // An older main without the split counts: the cards wait for something.
    if (status.waiting > 0) return `${plural(status.waiting, 'card')} in ${queueName} ${status.waiting === 1 ? 'waits' : 'wait'} for a blocker or an agent`;
    return `Nothing to start: approve cards into ${queueName}`;
  }
  if (reasons > 1) {
    const parts = [
      untriaged > 0 ? `${untriaged} ${untriaged === 1 ? 'waits' : 'wait'} for triage` : '',
      needsYou > 0 ? `${needsYou} ${needsYou === 1 ? 'needs' : 'need'} you after triage` : '',
      unapproved > 0 ? `${unapproved} not approved` : '',
      blocked > 0 ? `${blocked} blocked` : '',
      busy > 0 ? `${busy} ${busy === 1 ? 'has' : 'have'} an agent` : '',
    ].filter(Boolean);
    return `Nothing to start: ${parts.join(' · ')}`;
  }
  if (untriaged > 0) return `${plural(untriaged, 'approved card')} ${untriaged === 1 ? 'waits' : 'wait'} for triage`;
  if (needsYou > 0) return `${plural(needsYou, 'card')} ${needsYou === 1 ? 'needs' : 'need'} you after triage`;
  if (unapproved > 0) return `${plural(unapproved, 'card')} ${unapproved === 1 ? 'is' : 'are'} not approved by a person`;
  if (blocked > 0) return `${plural(blocked, 'card')} ${blocked === 1 ? 'waits for its blockers' : 'wait for their blockers'}`;
  return `${plural(busy, 'card')} ${busy === 1 ? 'has an agent' : 'have an agent'} already`;
}

/** `triage`: Settings › Agents › Autopilot › Triage approved cards (on unless false); off, the line never mentions triage. */
type LineOpts = { paused?: boolean; usageCeiling?: number; triage?: boolean };

/** Triage stopped on the board (ADR 0057): the problem, while triage is on and cards still wait for it. */
export function triageStopped(status: AutopilotBoardStatus, opts: { paused?: boolean; triage?: boolean } = {}): AutopilotTriageProblem | undefined {
  if (opts.triage === false || opts.paused || !status.enabled || !status.triageProblem || status.holding === 'untrusted') return undefined;
  return (status.untriaged ?? 0) > 0 ? status.triageProblem : undefined;
}

/** The board's triage conversation can be opened from the line: triage is on and the conversation is live. */
export function triageLive(status: AutopilotBoardStatus, triage = true): boolean {
  return triage && !!status.enabled && !!status.triageAgentId;
}

/** The state line for a board with Autopilot on. */
export function autopilotLine(status: AutopilotBoardStatus, board: KanbanBoard, opts: LineOpts = {}): string {
  const next = status.next ? board.cards.find((c) => c.id === status.next) : undefined;
  return autopilotLineFrom(status, { nextTitle: next?.title, queueName: board.columns.find((c) => c.id === resolveRoles(board).queue)?.name }, opts);
}

/**
 * The state line from the status alone (the status bar's popover, which does not load each board): main's
 * `nextTitle` and `queueName`, or "Next card" and "the queue" from an older main.
 */
export function autopilotLineFromStatus(status: AutopilotBoardStatus, opts: LineOpts = {}): string {
  return autopilotLineFrom(status, { nextTitle: status.next ? (status.nextTitle ?? 'Next card') : undefined, queueName: status.queueName ?? 'the queue' }, opts);
}

function autopilotLineFrom(status: AutopilotBoardStatus, { nextTitle, queueName }: { nextTitle: string | undefined; queueName: string | undefined }, opts: LineOpts): string {
  const triage = opts.triage !== false;
  const reason = opts.paused ? 'paused' : status.holding;
  if (reason === 'paused') return nextTitle !== undefined ? `Paused · next: ${nextTitle}` : 'Paused';
  if (reason === 'untrusted') return 'Holding: the project is not trusted';
  // Triage before dispatch (ADR 0057): approved cards wait for the triage agent's verdict.
  const stopped = triageStopped(status, { ...opts, triage });
  if (stopped && nextTitle === undefined) return `Triage stopped: ${TRIAGE_PROBLEM_TEXT[stopped]}`;
  if (reason === 'triaging' && triage) {
    const n = status.untriaged ?? 0;
    return n > 0 ? `Triaging ${plural(n, 'approved card')}…` : 'Triaging approved cards…';
  }
  if (nextTitle === undefined || reason === 'nothing_eligible' || reason === 'triaging') return nothingEligibleFrom(status, queueName, triage);
  const pool = status.poolSize !== undefined ? { pool: status.poolSize } : {};
  if (!reason) return `Next: ${nextTitle} · starting${status.nextAccount ? ` on ${autopilotAccountText(status.nextAccount)}` : ''}`;
  if (reason === 'no_slot') return `Next: ${nextTitle} · ${autopilotHoldText('no_slot', pool)}`;
  if (reason === 'gate_reserve') return `Next: ${nextTitle} · ${autopilotHoldText('gate_reserve')}`;
  const until = status.holdUntil !== undefined && status.holdUntil > Date.now() ? ` · starts again at ${formatResetTime(status.holdUntil)}` : '';
  return `Holding: ${autopilotHoldText(reason, { ...opts, ...pool, ...(status.mainFailing ? { mainFailing: status.mainFailing } : {}), ...(status.signedOut ? { signedOut: status.signedOut } : {}), ...(status.waitingForYou ? { waiting: status.waitingForYou } : {}) })}${until}`;
}

/** What keeps the switch from going on, and the action that fixes it. Undefined when it can go on. */
export function autopilotBlocker(
  meta: Pick<ArtifactMeta, 'projectId'>,
  board: KanbanBoard | null,
  project: { trusted: boolean } | null | undefined,
): { reason: string; fix?: 'trust' | 'queue' } | undefined {
  if (!meta.projectId) return { reason: 'Autopilot needs a board of a project: agents work in that project.' };
  // `undefined`: the project list has not loaded yet (main checks again); `null`: the project is not open.
  if (project === null) return { reason: "Open this board's project to use Autopilot: agents work in that project." };
  if (project && !project.trusted) return { reason: 'Autopilot works only in trusted projects.', fix: 'trust' };
  if (!board) return { reason: "This board can't be read, so Autopilot can't use it: restore an earlier version." };
  if (!resolveRoles(board).queue) return { reason: 'Set a Queue column in Columns and properties.', fix: 'queue' };
  return undefined;
}

/**
 * The state line's tooltip, while Autopilot holds: why, and the number behind it ("Plan usage 84%,
 * ceiling 80%."), then the approved cards that have waited too long. It does not repeat the line, which a screen
 * reader already reads. Empty when nothing holds it and no card waited too long (the line then keeps a plain `title`
 * for when it is cut short).
 */
export function autopilotLineTip(status: AutopilotBoardStatus, opts: LineTipOpts = {}): string[] {
  const long = boardLongWaitText(status, opts.usageCeiling);
  return long ? [...holdTipOf(status, opts), `${long}.`] : holdTipOf(status, opts);
}

type LineTipOpts = { paused?: boolean; usageCeiling?: number; startsPerDay?: number; reviewWip?: number; maxRunning?: number; triage?: boolean; now?: number };

function holdTipOf(status: AutopilotBoardStatus, opts: LineTipOpts): string[] {
  const reason = opts.paused ? 'paused' : status.holding;
  const stopped = !status.next ? triageStopped(status, opts) : undefined;
  if (stopped) return triageProblemTip(stopped, status.triageRetryAt, opts.now);
  if (reason === 'triaging' && opts.triage === false) return AUTOPILOT_HOLD_TIPS.nothing_eligible({});
  if (!reason) return [];
  const { usageCeiling, startsPerDay, reviewWip, maxRunning } = opts;
  // A hold of the whole account pool: say so first (the reason is the first one any member has).
  const pool = (status.poolSize ?? 0) > 1 && POOL_HOLDS.has(reason) ? [`None of the ${status.poolSize} CLIs and accounts Autopilot may use can start now (Settings › Agents › Autopilot).`] : [];
  return [...pool, ...AUTOPILOT_HOLD_TIPS[reason]({ usageCeiling, startsPerDay, reviewWip, maxRunning, usage: status.usage, startsToday: status.startsToday, mainFailing: status.mainFailing, mainUnknown: status.mainUnknown, until: status.holdUntil, signedOut: status.signedOut })];
}

/** The holds that come from the account lines, which apply to each pool member. */
const POOL_HOLDS: ReadonlySet<string> = new Set(['no_slot', 'rate_limited', 'usage_ceiling', 'signed_out']);

/**
 * The state line gives a reason Autopilot is holding back (a slot, the plan, the day's starts, the review
 * queue, trust, sign-in), not "Paused" (the person resumes) nor "nothing to start".
 * Mirrors `autopilotLine`: only the lines that read "Holding: …", "Next: … · waiting for a free slot" or "Next: … · keeping a
 * slot free for work being verified".
 */
export function autopilotHolding(status: AutopilotBoardStatus, board: KanbanBoard, paused = false): boolean {
  if (!status.enabled || paused || !status.holding || status.holding === 'paused' || status.holding === 'nothing_eligible') return false;
  if (status.holding === 'untrusted') return true;
  return !!status.next && board.cards.some((c) => c.id === status.next);
}

/**
 * The action beside the state line of a board with Autopilot on. None while the line is about something else: triage
 * that stopped (it has Triage again), or a full review queue on a board with nothing to start.
 */
export function autopilotLineAction(status: AutopilotBoardStatus, opts: { paused?: boolean; triage?: boolean } = {}): AutopilotHoldAction | undefined {
  const reason = opts.paused ? 'paused' : status.holding;
  if (!status.enabled || !reason) return undefined;
  if (!status.next && (reason === 'review_wip' || triageStopped(status, opts))) return undefined;
  return autopilotHoldAction(reason, status);
}

/**
 * Whether the element's text is cut short (an ellipsis shows): measured after each change of `text` and
 * whenever the element's size changes. A held line's tooltip gives the reason, not the line; cut short,
 * the line goes first in it so its full text can still be read.
 */
function useCutShort(ref: RefObject<HTMLElement | null>, text: string | undefined): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      setCut(false);
      return;
    }
    const measure = () => setCut(el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, text]);
  return cut;
}

/** The link beside the line that answers the hold; the actions that call main say so while they run, and toast a failure. */
function HoldActionLink({ boardId, reason, action }: { boardId: string; reason: AutopilotHoldReason; action: Exclude<AutopilotHoldAction, { kind: 'trust' }> }) {
  const checkingMain = useAutopilot((s) => !!s.checkingMain[boardId]);
  const [resuming, setResuming] = useState(false);
  const busy = action.kind === 'check-main' ? checkingMain : action.kind === 'resume' && resuming;
  const run = async () => {
    trackHoldAction(reason);
    switch (action.kind) {
      case 'resume':
        setResuming(true);
        await pauseAutopilot(false);
        return setResuming(false);
      case 'limit':
        returnToBoard(boardId);
        return navigate('settings', { section: 'agents', anchor: action.anchor });
      case 'sign-in': {
        const { account, label, provider } = action.signedOut;
        return void useTerminals.getState().openSignIn(account, label, provider === 'claude' ? undefined : provider);
      }
      case 'check-main':
        return useAutopilot.getState().checkMain(boardId);
    }
  };
  return (
    <button
      type="button"
      className={`${LINK} disabled:opacity-70 disabled:no-underline disabled:cursor-default`}
      onClick={() => void run()}
      disabled={busy}
      aria-busy={busy}
      title={action.title}
      data-testid={action.kind === 'check-main' ? 'check-main-again' : 'autopilot-hold-action'}
    >
      {busy ? (action.kind === 'check-main' ? 'Checking main…' : 'Resuming…') : action.label}
    </button>
  );
}

export function AutopilotBar({
  meta,
  board,
  onOpenSettings,
  readiness,
  onOpenReadiness,
  toApprove = 0,
  onApproveCards,
}: {
  meta: ArtifactMeta;
  board: KanbanBoard | null;
  onOpenSettings?: () => void;
  /** The readiness stations (boards of a project): the "Ready: 7 of 9" link. */
  readiness?: readonly Station[];
  onOpenReadiness?: (from: 'header' | 'switch') => void;
  /** Queue cards without a person's valid approval: "Approve 3 cards…" beside the line opens their list. */
  toApprove?: number;
  onApproveCards?: () => void;
}) {
  const phone = usePhone();
  const status = useAutopilot((s) => s.boards[meta.id]);
  const paused = useAutopilot((s) => s.paused);
  const triagingAgain = useAutopilot((s) => !!s.triagingAgain[meta.id]);
  const limits = useSettings((s) => s.settings?.agents.autopilot);
  const maxRunning = useSettings((s) => s.settings?.agents.maxRunning);
  const ceiling = limits?.usageCeiling;
  const triage = limits?.triage !== false;
  const project = useProjects((s) => (s.loaded && meta.projectId ? (s.list.find((p) => p.id === meta.projectId) ?? null) : undefined));
  useEffect(() => {
    void useAutopilot.getState().refresh(meta.id);
  }, [meta.id]);
  const enabled = status?.enabled ?? false;
  const blocker = autopilotBlocker(meta, board, project);
  const off = !enabled && !!blocker;
  const counts = meta.projectId && readiness?.length ? readyCount(readiness) : undefined;
  const missing = !!readiness?.some((s) => s.state === 'missing');
  const toggle = async (on: boolean) => {
    try {
      await useAutopilot.getState().setEnabled(meta.id, on);
    } catch (err) {
      toast(on ? `Autopilot is still off: ${ipcErrorMessage(err)}` : `Couldn't switch Autopilot off: ${ipcErrorMessage(err)}`, on ? 'info' : 'error');
    } finally {
      // On, or declined in the first-time dialog: show what the line still lacks.
      if (on && missing) onOpenReadiness?.('switch');
    }
  };
  const [showWaiting, setShowWaiting] = useState(false);
  const lineRef = useRef<HTMLSpanElement>(null);
  const holding = enabled && !!status && !!board && autopilotHolding(status, board, paused);
  const line = enabled && status && board ? autopilotLine(status, board, { paused, triage, ...(ceiling !== undefined ? { usageCeiling: ceiling } : {}) }) : undefined;
  const holdTip = line && status ? autopilotLineTip(status, { paused, triage, usageCeiling: ceiling, startsPerDay: limits?.startsPerDay, reviewWip: limits?.reviewWip, maxRunning }) : [];
  const stopped = enabled && status && !status.next ? triageStopped(status, { paused, triage }) : undefined;
  // While triage is live, the line opens the board's Agent panel on the triage conversation.
  const triageAgent = enabled && status && triageLive(status, triage) ? status.triageAgentId : undefined;
  const openTriage = () => {
    if (!triageAgent) return;
    useArtifactFeedback.getState().selectConversation(meta.id, triageAgent);
    useArtifactFeedback.getState().setPanelOpen(meta.id, true);
  };
  const cut = useCutShort(lineRef, line);
  const action = status ? autopilotLineAction(status, { paused, triage }) : undefined;
  // Beside the line that gives the number (`action` is unset when the line is about something else); an older main names nobody.
  const waiting = !paused && status?.holding === 'review_wip' && action ? status.waitingForYou : undefined;
  // The fix shows while the switch can't go on, and while Autopilot is on but holds on that same reason.
  const fix = off ? blocker?.fix : action?.kind === 'trust' ? 'trust' : undefined;
  const tip = off
    ? blocker!.reason
    : enabled
      ? 'Autopilot starts agents for cards you approve into the queue. Click to switch it off.'
      : 'Start agents for cards you approve into the queue, on their own.';
  const label = <span className="text-[12.5px] text-ink-2">Autopilot</span>;
  return (
    <div className={cn('flex-initial min-w-0 flex items-center gap-2', STRIP_ROW)}>
      {/* One switch in every state, so focus stays on it when the reason comes or goes. aria-disabled (not
          disabled) keeps it focusable: the reason shows on hover and on keyboard focus. */}
      <Tooltip content={tip} placement="bottom" portal anchorClassName="shrink-0" className="whitespace-normal! w-max max-w-[300px]">
        <Toggle
          checked={enabled}
          {...(off ? { 'aria-disabled': true } : {})}
          className={off ? 'opacity-50 cursor-not-allowed' : undefined}
          onChange={(on) => {
            if (!off) void toggle(on);
          }}
          label={label}
        />
      </Tooltip>
      {phone && off && <span className={cn('text-ink-3', STRIP_TEXT)}>{blocker!.reason}</span>}
      {fix === 'trust' && project && (
        <button type="button" className={LINK} onClick={() => {
            if (!off) trackHoldAction('untrusted');
            openProjectSettings(project.id, 'project', { boardId: meta.id });
          }}>
          Trust this project…
        </button>
      )}
      {fix === 'queue' && onOpenSettings && (
        <button type="button" className={LINK} onClick={onOpenSettings}>
          Set a Queue column…
        </button>
      )}
      {line && (
        // One element whether or not Autopilot holds, so focus and the live region survive a hold
        // starting or ending. While it holds, or cards wait too long, the tooltip (and accessible description)
        // says why, with its number; otherwise a plain title shows a line cut short in full.
        <Tooltip content={<TipLines lines={cut ? [line, ...holdTip] : holdTip} />} disabled={!holdTip.length} placement="bottom-start" portal showOnTap={!triageAgent} anchorClassName={cn('min-w-0', STRIP_TEXT)}>
          <span
            ref={lineRef}
            role="status"
            tabIndex={0}
            title={holdTip.length ? undefined : line}
            className={`${TIP_TRIGGER} min-w-0 text-[12px] ${stopped ? 'text-warn' : 'text-ink-3'} truncate phone:whitespace-normal phone:overflow-visible rounded-sm ${triageAgent ? 'cursor-pointer hover:text-ink-2' : ''}`}
            // A click opens the live triage conversation; the Open triage button beside it does the same from the keyboard.
            onClick={triageAgent ? openTriage : undefined}
            data-testid="autopilot-line"
          >
            {line}
          </span>
        </Tooltip>
      )}
      {line && !!waiting?.agents.length && (
        <button
          type="button"
          className={LINK}
          onClick={() => {
            trackWaitingList({ action: 'opened' });
            setShowWaiting(true);
          }}
          title="List the agents that wait for you, on every board and project"
          data-testid="show-waiting-agents"
        >
          Show them
        </button>
      )}
      {showWaiting && <WaitingAgentsDialog boardId={meta.id} onClose={() => setShowWaiting(false)} />}
      {line && action && action.kind !== 'trust' && <HoldActionLink boardId={meta.id} reason={paused ? 'paused' : status!.holding!} action={action} />}
      {line && toApprove > 0 && onApproveCards && (
        <button type="button" className={LINK} onClick={onApproveCards} title="Read the cards in the queue that are not approved, and approve the ones you tick" data-testid="approve-cards">
          Approve {plural(toApprove, 'card')}…
        </button>
      )}
      {line && triageAgent && (
        // The line's status region stays as it is; this link opens the triage conversation it talks about.
        <button type="button" className={LINK} onClick={openTriage} title="Open the triage conversation in the Agent panel" data-testid="open-triage">
          Open triage
        </button>
      )}
      {stopped && (
        // The person's answer to a triage problem: forget the 10 minute wait and triage now (never in a loop).
        <button
          type="button"
          className={`${LINK} disabled:opacity-70 disabled:no-underline disabled:cursor-default`}
          onClick={() => void useAutopilot.getState().triageAgain(meta.id)}
          disabled={triagingAgain}
          aria-busy={triagingAgain}
          title="Start triage of the approved cards again now"
          data-testid="triage-again"
        >
          {triagingAgain ? 'Starting triage…' : 'Triage again'}
        </button>
      )}
      {counts && onOpenReadiness && (
        <button
          type="button"
          className={LINK}
          onClick={() => onOpenReadiness('header')}
          aria-label={`Ready: ${counts.ready} of ${counts.total}, Autopilot readiness`}
          title="What Autopilot needs, station by station"
          data-testid="readiness-link"
        >
          Ready: {counts.ready} of {counts.total}
        </button>
      )}
      <OnceTip id="board.autopilot-holding" anchorRef={lineRef} when={holding} placement="bottom" title={AUTOPILOT_HOLDING_TIP.title}>
        {AUTOPILOT_HOLDING_TIP.body}
      </OnceTip>
    </div>
  );
}
