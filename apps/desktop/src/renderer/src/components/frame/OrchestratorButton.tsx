import { useEffect, useRef } from 'react';
import { Tooltip, cn, isPhone } from '@oide/ui';
import { activePlan, planProgressLine } from '@oide/protocol';
import { OrchestratorOrb } from '../orchestrator/OrchestratorOrb';
import { OrchestratorPanel } from '../orchestrator/OrchestratorPanel';
import { orchestratorLook, useOrchestrator, type OrchestratorLook } from '../../stores/orchestrator';
import { useSetting } from '../../stores/settings';
import { useTouch } from '../../lib/phone';
import { ORCHESTRATOR_UI } from '../../lib/drive';
import { useVoiceAvailable } from '../../lib/voice/voiceSetup';

/** Held this long, the button is push-to-talk instead of a click. */
export const PUSH_TO_TALK_HOLD_MS = 300;

const LOOK_LABEL: Record<OrchestratorLook, string> = {
  off: 'off',
  idle: 'ready',
  listening: 'listening',
  thinking: 'thinking',
  speaking: 'speaking',
  driving: 'driving the window',
  paused: 'paused',
  confirm: 'waiting for your confirmation',
  error: 'stopped after an error',
};

/**
 * The orchestrator's button on the right of the top bar (ADR 0059, wiki desktop-shell.md › Header): part of the header
 * itself, so it is on every screen. A round button that holds an animated circle (OrchestratorOrb.tsx) and no text,
 * unlike every other header control: its label and tooltip name the state. The circle draws the look (idle, listening,
 * thinking, speaking, off); the button adds the ring while it drives (green) or is paused (dashed) and the badge while
 * it waits for a confirmation (amber) or stopped after an error (red). Only the drawing grows with the microphone, never
 * the click area. A click opens its panel under it; holding it is push-to-talk, in web mode too. Where voice is not
 * available a hold is a click, and nothing names the shortcut.
 */
export function OrchestratorButton() {
  const panel = useOrchestrator((s) => s.panel);
  const level = useOrchestrator((s) => s.level);
  const look = useOrchestrator(orchestratorLook);
  const limited = useOrchestrator((s) => s.status?.stopKind === 'plan-limit');
  const plan = useOrchestrator((s) => activePlan(s.plans));
  const shortcut = useSetting((s) => s.orchestrator.pushToTalk, 'Ctrl+Space');
  const voice = useVoiceAvailable();
  const touch = useTouch();
  const wrapRef = useRef<HTMLDivElement>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holding = useRef(false);
  const swallowClick = useRef(false);

  // Click outside closes the panel under the button (a pinned sidebar stays). Not a press on the countdown pill or the
  // drive banner: the pill stands left of the open panel, and would move away before the click lands on Cancel. On a phone
  // it covers the screen: only the top bar and the bottom bar are outside it, not a toast or a dialog over it.
  useEffect(() => {
    if (panel !== 'open') return;
    const onDown = (e: PointerEvent) => {
      if (isPhone() && !(e.target instanceof Element && e.target.closest('header.h-header, nav'))) return;
      if (wrapRef.current && e.target instanceof Element && !wrapRef.current.contains(e.target) && !e.target.closest(ORCHESTRATOR_UI)) useOrchestrator.getState().closePanel();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [panel]);

  useEffect(
    () => () => {
      if (holdTimer.current) clearTimeout(holdTimer.current);
      if (holding.current) useOrchestrator.getState().setPushToTalk(false);
    },
    [],
  );

  const release = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    if (!holding.current) return;
    holding.current = false;
    swallowClick.current = true;
    useOrchestrator.getState().setPushToTalk(false);
  };

  const ringed = look === 'driving' || look === 'paused';
  const lookLabel = look === 'error' && limited ? "stopped by your plan's limit" : LOOK_LABEL[look];
  const label = `Orchestrator, ${lookLabel}`;
  // The active plan and its step (wiki orchestrator.md › Plans).
  const tip = `Orchestrator (${lookLabel}).${plan ? ` Plan: ${planProgressLine(plan)}.` : ''} Click for its chat${voice ? `; hold to talk${touch ? '' : `, or hold ${shortcut}`}` : ''}.`;

  return (
    // The hit area is 7px wider than the button on each side, and the gap of the top bar on a phone is 4px.
    <div ref={wrapRef} data-orchestrator-ui="" className="relative shrink-0 phone:ml-[3px]">
      <Tooltip content={tip} placement="bottom-end" disabled={panel === 'open'}>
        <button
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={panel !== 'closed'}
          aria-keyshortcuts={voice ? shortcut.replace(/\s+/g, '') : undefined}
          data-look={look}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            swallowClick.current = false;
            if (!voice) return;
            holdTimer.current = setTimeout(() => {
              holdTimer.current = null;
              holding.current = true;
              useOrchestrator.getState().setPushToTalk(true);
            }, PUSH_TO_TALK_HOLD_MS);
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onPointerLeave={release}
          onClick={() => {
            if (swallowClick.current) {
              swallowClick.current = false;
              return;
            }
            useOrchestrator.getState().togglePanel();
          }}
          className={cn(
            'relative size-[30px] flex items-center justify-center rounded-full border select-none touch-none touch:after:absolute touch:after:-inset-2',
            panel === 'closed'
              ? 'border-transparent hover:bg-[color-mix(in_srgb,var(--color-accent)_16%,transparent)]'
              : 'border-[color-mix(in_srgb,var(--color-accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--color-accent)_24%,transparent)]',
            // The focus outline goes outside the driving or paused ring.
            ringed && 'focus-visible:outline-offset-4',
          )}
        >
          <OrchestratorOrb look={look} level={level} size={24} />
          {ringed && (
            <span
              data-testid="orchestrator-ring"
              aria-hidden="true"
              className={cn('absolute -inset-[5px] rounded-full border-2 pointer-events-none', look === 'driving' ? 'border-ok' : 'border-dashed border-ink-3')}
            />
          )}
          {(look === 'confirm' || look === 'error') && (
            <span
              data-testid="orchestrator-badge"
              aria-hidden="true"
              className={cn('absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-chrome', look === 'confirm' ? 'bg-warn' : 'bg-bad')}
            />
          )}
        </button>
      </Tooltip>
      {panel === 'open' && <OrchestratorPanel variant="popover" />}
    </div>
  );
}
