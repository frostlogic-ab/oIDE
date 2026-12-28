/** What a queued agent waits for: how many agents run, the limit (Settings › Agents › Max running), and the way to it. */
import type { ReactNode } from 'react';
import { holdsRunningSlot } from '@oide/protocol';
import { trackWallLimitOpened } from '../../../lib/telemetry';
import { useAgents } from '../../../stores/agents';
import { navigate } from '../../../stores/router';
import { useSetting } from '../../../stores/settings';

/** Opens Settings › Agents at "Max agents running at once". */
export function LimitLink({ from, children }: { from: 'line' | 'tiles'; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={() => {
        trackWallLimitOpened(from);
        navigate('settings', { section: 'agents', anchor: 'max-running' });
      }}
      className="p-0 border-0 bg-transparent font-[inherit] text-left text-link hover:text-link-hover hover:underline focus-visible:underline underline-offset-2 touch:inline-block touch:mb-2 touch:relative touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-3.5"
    >
      {children}
    </button>
  );
}

/**
 * The Queued column's help while agents wait. Counts every project, whatever the scope: the limit is one for the whole
 * computer. Off the limit (it was just changed, or a start is on its way) nothing waits for one agent to finish.
 */
export function QueueHelp() {
  const max = useSetting((s) => s.agents.maxRunning, 3);
  const running = useAgents((s) => Object.values(s.byId).filter(holdsRunningSlot).length);
  const next = running > max ? `The next one starts when ${running - max + 1} finish.` : running < max ? 'The next one starts soon.' : 'The next one starts when one finishes.';
  return (
    <>
      {running} of {max} agents running. {next} <LimitLink from="line">Change the limit</LimitLink>
    </>
  );
}
