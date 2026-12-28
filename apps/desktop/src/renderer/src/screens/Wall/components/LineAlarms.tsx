/**
 * "The same tests fail in N agents" (wiki verification.md › Overloaded machine): two or more agents' gate
 * runs failed in the same test files within an hour, so the gate held their work for one alarm under Needs
 * you instead of sending each builder its failures. One banner per alarm, above the tiles, naming the agents
 * (each opens its tile) and the files they share, with "Run their checks again": main starts the gate again
 * for the held agents that may start; the ones that may not are named with the reason.
 */
import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AgentSummary, LineRerunSkip } from '@oide/protocol';
import { Button, Icon } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { lineAlarms, lineOf, lineRerunOf, useAgents, type LineAlarmView } from '../../../stores/agents';
import { toast } from '../../../stores/ui';
import { useWall } from '../wallState';
import { tileDomId } from './AgentTile';

const FILES_SHOWN = 5;

/** Why an agent's checks could not start again, after its title: "Fix login: its account is at its plan limit". */
const SKIP_TEXT: Record<LineRerunSkip, string> = {
  limit: 'its account is at its plan limit',
  busy: 'it is not idle',
  conflict: 'its branch conflicts with main',
  pr_fix: 'a fix for its pull request is on its way',
  budget: 'its card is over its budget',
  gate_off: 'oIDE no longer verifies its work (Settings › Agents, or the project is not trusted)',
};

function showTile(agentId: string): void {
  useWall.getState().setFocused(agentId);
  requestAnimationFrame(() => {
    const el = document.getElementById(tileDomId(agentId));
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: 'nearest' });
  });
}

function LineAlarmBanner({ alarm }: { alarm: LineAlarmView }) {
  const [asking, setAsking] = useState(false);
  const [skipped, setSkipped] = useState<Array<{ agentId: string; reason: LineRerunSkip }>>([]);
  const files = alarm.files.slice(0, FILES_SHOWN);
  const more = alarm.files.length - files.length;
  const busy = asking || alarm.rerunning.length > 0;
  // Only agents this banner still holds: one that started since, or left, is no longer "not started".
  const notStarted = skipped.flatMap((s) => {
    const a = alarm.rerunning.includes(s.agentId) ? undefined : alarm.agents.find((x) => x.id === s.agentId);
    return a ? [{ id: a.id, text: `${a.title}: ${SKIP_TEXT[s.reason]}` }] : [];
  });

  const rerun = async () => {
    setAsking(true);
    setSkipped([]);
    try {
      setSkipped((await oide.invoke('verification.rerunLine', { lineId: alarm.id })).skipped);
    } catch (err) {
      toast(`Couldn't run their checks again: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setAsking(false);
    }
  };

  return (
    <section
      role="alert"
      aria-label={`The same tests fail in ${alarm.count} agents`}
      data-testid="line-alarm"
      className="flex phone:flex-wrap items-start gap-3 px-3.5 py-2.5 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] text-ink-2"
    >
      <Icon name="warning" size={16} className="text-warn shrink-0 mt-[1px]" />
      <div className="flex-1 phone:basis-[calc(100%-28px)] min-w-0 flex flex-col gap-1">
        <span>
          <span className="text-warn font-semibold">The same tests fail in {alarm.count} agents.</span> oIDE held their work instead of sending each agent its
          failures. Look at main or the machine first, then run their checks again.
        </span>
        {files.length > 0 && (
          <span className="text-ink-3 text-[11.5px] break-words">
            Same failing files: <span className="font-mono">{files.join(', ')}</span>
            {more > 0 ? ` and ${more} more` : ''}
          </span>
        )}
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
          {alarm.agents.map((a) => (
            <button key={a.id} type="button" className="bg-transparent border-0 p-0 cursor-pointer text-link hover:text-link-hover hover:underline truncate max-w-[240px] touch:min-h-11" onClick={() => showTile(a.id)}>
              {a.title}
            </button>
          ))}
        </span>
        {notStarted.length > 0 && (
          <div data-testid="line-alarm-skipped" className="text-[12px]">
            Not started:
            <ul className="list-none m-0 p-0">
              {notStarted.map((s) => (
                <li key={s.id} className="break-words">
                  {s.text}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <Button variant="warn-outline" size={28} className="shrink-0 phone:ml-7" loading={busy} onClick={() => void rerun()}>
        {busy ? 'Running their checks…' : 'Run their checks again'}
      </Button>
    </section>
  );
}

export function LineAlarmBanners({ scope }: { scope: string }) {
  // Only the alarms' agents' ids: an activity line elsewhere does not re-render this.
  const ids = useAgents(useShallow((s) => s.order.filter((id) => { const a = s.byId[id]; return !!a && (scope === 'all' || a.projectId === scope) && !!(lineOf(a) ?? lineRerunOf(a)); })));
  const agents = useAgents(useShallow((s) => ids.map((id) => s.byId[id]).filter((a): a is AgentSummary => !!a)));
  return (
    <>
      {lineAlarms(agents).map((alarm) => (
        <LineAlarmBanner key={alarm.id} alarm={alarm} />
      ))}
    </>
  );
}
