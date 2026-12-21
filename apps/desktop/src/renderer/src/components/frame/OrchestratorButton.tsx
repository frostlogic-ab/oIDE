import { useEffect, useRef, type CSSProperties } from 'react';
import { Icon, Tooltip, cn } from '@oide/ui';
import { activePlan, planProgressLine } from '@oide/protocol';
import { OrchestratorPanel } from '../orchestrator/OrchestratorPanel';
import { orchestratorLook, useOrchestrator, type OrchestratorLook } from '../../stores/orchestrator';
import { useSetting } from '../../stores/settings';
import { isWebMode } from '../../lib/web/bridge';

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
 * itself, so it is on every screen. Accent-coloured with a soft glow ring, unlike every other header control. Its look
 * follows the orchestrator: idle, listening (a live level ring), thinking (a slow pulse), speaking (a wave), driving
 * (an offset ring) and waiting for a confirmation (an amber badge). A click opens its panel under it; holding it is
 * push-to-talk. Not in web mode (the orchestrator is desktop only).
 */
export function OrchestratorButton() {
  const panel = useOrchestrator((s) => s.panel);
  const level = useOrchestrator((s) => s.level);
  const look = useOrchestrator(orchestratorLook);
  const plan = useOrchestrator((s) => activePlan(s.plans));
  const shortcut = useSetting((s) => s.orchestrator.pushToTalk, 'Ctrl+Space');
  const wrapRef = useRef<HTMLDivElement>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holding = useRef(false);
  const swallowClick = useRef(false);

  // Click outside closes the panel under the button (a pinned sidebar stays).
  useEffect(() => {
    if (panel !== 'open') return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) useOrchestrator.getState().closePanel();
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

  if (isWebMode()) return null;

  const release = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    if (!holding.current) return;
    holding.current = false;
    swallowClick.current = true;
    useOrchestrator.getState().setPushToTalk(false);
  };

  const ring: CSSProperties | undefined =
    look === 'listening'
      ? { boxShadow: `0 0 0 ${2 + Math.round(level * 6)}px color-mix(in srgb, var(--color-accent) 40%, transparent), 0 0 14px color-mix(in srgb, var(--color-accent) 45%, transparent)` }
      : undefined;

  const label = `Orchestrator, ${LOOK_LABEL[look]}`;
  // The active plan and its step (wiki orchestrator.md › Plans).
  const tip = `Orchestrator (${LOOK_LABEL[look]}).${plan ? ` Plan: ${planProgressLine(plan)}.` : ''} Click for its chat; hold to talk, or hold ${shortcut}.`;

  return (
    <div ref={wrapRef} data-orchestrator-ui="" className="relative shrink-0">
      <Tooltip content={tip} placement="bottom-end" disabled={panel === 'open'}>
        <button
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={panel !== 'closed'}
          aria-keyshortcuts={shortcut.replace(/\s+/g, '')}
          data-look={look}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            swallowClick.current = false;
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
          style={ring}
          className={cn(
            'relative h-[30px] pl-2 pr-2.5 flex items-center gap-1.5 rounded-md text-[12.5px] font-semibold whitespace-nowrap select-none touch-none',
            // Highlighted: the accent with a soft glow ring, unlike every other header control.
            'bg-[color-mix(in_srgb,var(--color-accent)_16%,transparent)] text-accent border border-[color-mix(in_srgb,var(--color-accent)_55%,transparent)]',
            'shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_14%,transparent),0_0_12px_color-mix(in_srgb,var(--color-accent)_30%,transparent)]',
            'hover:bg-[color-mix(in_srgb,var(--color-accent)_24%,transparent)]',
            look === 'off' && 'opacity-75',
            look === 'thinking' && 'motion-safe:animate-orch-pulse',
            look === 'driving' && 'outline-2 outline-offset-2 outline-ok',
            look === 'paused' && 'outline-2 outline-dashed outline-offset-2 outline-ink-3',
            panel !== 'closed' && 'bg-[color-mix(in_srgb,var(--color-accent)_28%,transparent)]',
          )}
        >
          {look === 'speaking' ? <Wave /> : <Icon name="orchestrator" size={16} />}
          <span>Orchestrator</span>
          {(look === 'confirm' || look === 'error') && (
            <span
              data-testid="orchestrator-badge"
              aria-hidden="true"
              className={cn('absolute -top-1 -right-1 size-2.5 rounded-full border-2 border-chrome', look === 'confirm' ? 'bg-warn' : 'bg-bad')}
            />
          )}
        </button>
      </Tooltip>
      {panel === 'open' && <OrchestratorPanel variant="popover" />}
    </div>
  );
}

/** Speaking: three bars that rise and fall. */
function Wave() {
  return (
    <span aria-hidden="true" data-testid="orchestrator-wave" className="inline-flex items-center gap-[2px] h-4 w-4 justify-center">
      {[0, 150, 300].map((delay) => (
        <span key={delay} className="w-[3px] h-3.5 rounded-full bg-accent origin-center motion-safe:animate-orch-wave" style={{ animationDelay: `${delay}ms` }} />
      ))}
    </span>
  );
}
