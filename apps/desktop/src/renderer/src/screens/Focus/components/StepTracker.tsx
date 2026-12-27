import type { AgentSummary } from '@oide/protocol';
import { Icon, cn } from '@oide/ui';
import { LINE_STEPS, lineMarkOf, type LineStep } from '../../../lib/line';
import { MARK_COLOR } from '../../../lib/lineStatus';
import { isVideoExport } from '../../Wall/logic';

const STEP_TITLE: Record<LineStep, string> = {
  queued: 'Queued',
  working: 'Working',
  checking: 'Checking',
  ready: 'Ready to merge',
  landed: 'Landed',
};

/**
 * How far the work has come: the line's five steps, the agent's own one marked. A step before it is done (a check), so
 * work that was sent back shows Working, with Checking still to come. Below 700px of session width only the current step
 * shows its text; the others keep theirs for screen readers. Nothing for an agent that is not on the line, nor for a
 * video export, which has nothing to merge.
 */
export function StepTracker({ agent }: { agent: AgentSummary }) {
  const place = isVideoExport(agent) ? undefined : lineMarkOf(agent);
  if (!place) return null;
  const at = LINE_STEPS.indexOf(place.step);
  return (
    <ol aria-label="Where it is in the line" className="m-0 p-0 list-none flex gap-1">
      {LINE_STEPS.map((step, i) => {
        const state = i < at ? 'done' : i === at ? 'current' : 'later';
        return (
          <li
            key={step}
            data-state={state}
            aria-current={state === 'current' ? 'step' : undefined}
            className={cn(
              'flex-1 min-w-0 flex items-center gap-1 h-[26px] border-t-2 text-[11px] whitespace-nowrap',
              state === 'done' && 'border-[color-mix(in_srgb,var(--color-ok)_45%,var(--color-ground))] text-ink-3',
              // Never narrower than its text, also when the others are only a bar.
              state === 'current' && 'min-w-fit text-ink font-semibold',
              state === 'later' && 'border-line-3 text-ink-3',
            )}
            style={state === 'current' ? { borderColor: MARK_COLOR[place.mark] } : undefined}
          >
            {state === 'done' && <Icon name="check" size={12} className="text-ok shrink-0" />}
            <span className={cn('truncate', state !== 'current' && '@max-[700px]:sr-only')}>{STEP_TITLE[step]}</span>
            {state !== 'current' && <span className="sr-only">{state === 'done' ? ' (done)' : ' (not reached yet)'}</span>}
          </li>
        );
      })}
    </ol>
  );
}
