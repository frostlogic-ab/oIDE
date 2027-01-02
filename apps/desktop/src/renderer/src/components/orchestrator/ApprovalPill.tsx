import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@oide/ui';
import type { OrchestratorConfirmAction, OrchestratorEvent } from '@oide/protocol';
import { oide } from '../../lib/bridge';
import { useTouch } from '../../lib/phone';
import { visibleText } from '../../lib/visibleText';
import { WholeText } from '../../screens/Wall/components/WholeRequest';
import { useOrchestrator, type OrchestratorPanelMode } from '../../stores/orchestrator';

/**
 * Voice approvals (ADR 0059 decision 8, wiki orchestrator.md › Voice approvals): the Freefall-style countdown pill.
 * Main pushes `orchestrator.event` `confirm` when the orchestrator is about to allow a prompt or run a risky command;
 * the step goes ahead when the ring runs out (main decides that, not this pill). Cancel or Esc stops it; Now lets it go
 * ahead at once. `confirm-ended` takes it away. On a phone it stands in the column of BottomLines.tsx, the lowest of them, so
 * that nothing that comes or goes moves its buttons.
 */

type Confirm = Extract<OrchestratorEvent, { kind: 'confirm' }>;

/** Ring geometry (px): a 28 px circle with a 2.5 px stroke. */
const RING = { size: 28, stroke: 2.5 } as const;
const RADIUS = (RING.size - RING.stroke) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** How often the ring and the number move. */
const TICK_MS = 100;

/** Right offset (px) under the orchestrator's button: left of its 400px panel or 380px sidebar when one shows. */
const PILL_RIGHT: Record<OrchestratorPanelMode, number> = { closed: 12, open: 424, pinned: 392 };

/** Room (px) the pill keeps from the window's left edge to its own right edge, so a wrapped line stays a few lines tall. */
const PILL_MIN_ROOM = 480;

export interface ApprovalPillProps {
  /** What goes ahead ("Allow Run npm test for Fix the login"). */
  label: string;
  /** All of the shell command that would run, where the label has only one cut line of it. */
  command?: string;
  /** The countdown's length, as main sent it. */
  seconds: number;
  onCancel(): void;
  onNow(): void;
  /** Clock (tests). */
  now?: () => number;
}

/** The pill itself: the line, the whole command under it, a ring counting down from `seconds`, Cancel and Now. Esc cancels. */
export function ApprovalPill({ label, command, seconds, onCancel, onNow, now = Date.now }: ApprovalPillProps) {
  const panel = useOrchestrator((st) => st.panel);
  const touch = useTouch();
  // Not again at every tick of the ring: a command can be long.
  const whole = useMemo(() => (command ? visibleText(command) : undefined), [command]);
  const started = useRef(now());
  const [elapsed, setElapsed] = useState(0);
  const answered = useRef(false);
  const answer = (fn: () => void) => {
    if (answered.current) return;
    answered.current = true;
    fn();
  };

  useEffect(() => {
    const t = setInterval(() => setElapsed(Math.min(seconds * 1000, now() - started.current)), TICK_MS);
    return () => clearInterval(t);
  }, [seconds, now]);

  // Esc cancels from anywhere in the window, before any other Esc handler (a dialog, a panel) sees it.
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      answer(() => cancel.current());
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const total = seconds * 1000;
  const left = Math.max(0, total - elapsed);
  const shown = Math.ceil(left / 1000);
  const offset = CIRCUMFERENCE * (1 - left / total);

  return (
    <div
      role="group"
      aria-label={`Confirm: ${label}`}
      data-orchestrator-ui=""
      // Near the orchestrator's top bar button (right of the header), left of its panel while that is open or pinned.
      // A window too narrow for both keeps room for the line, over the panel.
      style={{ right: panel === 'closed' ? PILL_RIGHT.closed : `min(${PILL_RIGHT[panel]}px, max(${PILL_RIGHT.closed}px, calc(100vw - ${PILL_MIN_ROOM}px)))` }}
      className="fixed top-[52px] z-50 flex items-center gap-3 max-w-[min(720px,calc(100vw-32px))] rounded-[10px] border border-warn bg-card pl-2 pr-2 py-1.5 shadow-lg text-[13px] text-ink phone:static phone:w-full phone:max-w-none phone:shrink-0 phone:flex-wrap phone:gap-y-2 phone:p-2 phone:pointer-events-auto"
    >
      <div
        role="progressbar"
        aria-label="Seconds left"
        aria-valuemin={0}
        aria-valuemax={seconds}
        aria-valuenow={shown}
        className="relative shrink-0"
        style={{ width: RING.size, height: RING.size }}
      >
        <svg width={RING.size} height={RING.size} viewBox={`0 0 ${RING.size} ${RING.size}`} aria-hidden="true" className="-rotate-90">
          <circle cx={RING.size / 2} cy={RING.size / 2} r={RADIUS} fill="none" className="stroke-line-3" strokeWidth={RING.stroke} />
          <circle
            data-testid="approval-ring"
            cx={RING.size / 2}
            cy={RING.size / 2}
            r={RADIUS}
            fill="none"
            className="stroke-warn"
            strokeWidth={RING.stroke}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={offset}
          />
        </svg>
        <span className="absolute inset-0 flex items-center justify-center font-mono text-[11px] text-ink-2">{shown}</span>
      </div>
      {/* Never cut: 120 characters fit two lines here, and a longer line or a narrow window takes the lines it needs. */}
      <div className="flex min-w-0 flex-col gap-1.5 phone:flex-1">
        <span className="leading-snug [overflow-wrap:anywhere]">{label}</span>
        {/* Its height is limited, never its text: the ring, Cancel and Now beside it stay in view. */}
        {whole && <WholeText text={whole} className="max-h-[min(280px,30dvh)] bg-chrome px-2 py-1.5" />}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 phone:w-full">
        <Button variant="secondary" kbd={touch ? undefined : 'Esc'} className="phone:flex-1 phone:min-h-11" onClick={() => answer(onCancel)}>
          Cancel
        </Button>
        <Button variant="primary" className="phone:flex-1 phone:min-h-11" onClick={() => answer(onNow)}>
          Now
        </Button>
      </div>
    </div>
  );
}

/**
 * Mounted once (App): listens for the countdowns main runs and shows the newest one. Answers go to
 * `orchestrator.confirmAnswer` with the exact countdown id; main ignores an id that already ended.
 */
export function ApprovalPillHost() {
  const [open, setOpen] = useState<Confirm[]>([]);

  useEffect(
    () =>
      oide.on('orchestrator.event', (e) => {
        if (e.kind === 'confirm') setOpen((list) => [...list.filter((c) => c.id !== e.id), e]);
        else if (e.kind === 'confirm-ended') setOpen((list) => list.filter((c) => c.id !== e.id));
      }),
    [],
  );

  // A countdown the store took away (its end was missed while web mode's event stream was down): its pill goes too.
  useEffect(
    () =>
      useOrchestrator.subscribe((s, prev) => {
        if (s.confirms !== prev.confirms) setOpen((list) => list.filter((c) => !prev.confirms.includes(c.id) || s.confirms.includes(c.id)));
      }),
    [],
  );

  const top = open[open.length - 1];
  if (!top) return null;
  const send = (action: OrchestratorConfirmAction) => {
    setOpen((list) => list.filter((c) => c.id !== top.id));
    void oide.invoke('orchestrator.confirmAnswer', { id: top.id, action }).catch(() => undefined);
  };
  return <ApprovalPill key={top.id} label={top.label} command={top.command} seconds={top.seconds} onCancel={() => send('cancel')} onNow={() => send('now')} />;
}
