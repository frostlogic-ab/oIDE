/**
 * "The line has a problem: same failures in N agents" (wiki verification.md › Overloaded machine): two or
 * more agents' gate runs failed in the same test files within an hour, so the gate held their work for
 * one alarm under Needs you instead of sending each builder its failures. One banner per alarm, above
 * the tiles, naming the agents (each opens its tile) and the files they share.
 */
import { useShallow } from 'zustand/react/shallow';
import type { AgentSummary } from '@oide/protocol';
import { Icon } from '@oide/ui';
import { lineAlarms, lineOf, useAgents } from '../../../stores/agents';
import { useWall } from '../wallState';
import { tileDomId } from './AgentTile';

const FILES_SHOWN = 5;

function showTile(agentId: string): void {
  useWall.getState().setFocused(agentId);
  requestAnimationFrame(() => {
    const el = document.getElementById(tileDomId(agentId));
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: 'nearest' });
  });
}

export function LineAlarmBanners({ scope }: { scope: string }) {
  // Only the held agents' ids: an activity line elsewhere does not re-render this.
  const ids = useAgents(useShallow((s) => s.order.filter((id) => { const a = s.byId[id]; return !!a && (scope === 'all' || a.projectId === scope) && !!lineOf(a); })));
  const agents = useAgents(useShallow((s) => ids.map((id) => s.byId[id]).filter((a): a is AgentSummary => !!a)));
  const alarms = lineAlarms(agents);
  if (!alarms.length) return null;
  return (
    <>
      {alarms.map((alarm) => {
        const files = alarm.files.slice(0, FILES_SHOWN);
        const more = alarm.files.length - files.length;
        return (
          <section
            key={alarm.id}
            role="alert"
            aria-label="The line has a problem"
            data-testid="line-alarm"
            className="flex items-start gap-3 px-3.5 py-2.5 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] text-ink-2"
          >
            <Icon name="warning" size={16} className="text-warn shrink-0 mt-[1px]" />
            <div className="flex-1 min-w-0 flex flex-col gap-1">
              <span>
                <span className="text-warn font-semibold">The line has a problem: same failures in {alarm.count} agents.</span> oIDE held their work instead of
                sending each agent its failures. Look at main or the machine first, then run their checks again.
              </span>
              {files.length > 0 && (
                <span className="text-ink-3 text-[11.5px] break-words">
                  Same failing files: <span className="font-mono">{files.join(', ')}</span>
                  {more > 0 ? ` and ${more} more` : ''}
                </span>
              )}
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
                {alarm.agents.map((a) => (
                  <button key={a.id} type="button" className="bg-transparent border-0 p-0 cursor-pointer text-link hover:text-link-hover hover:underline truncate max-w-[240px]" onClick={() => showTile(a.id)}>
                    {a.title}
                  </button>
                ))}
              </span>
            </div>
          </section>
        );
      })}
    </>
  );
}
