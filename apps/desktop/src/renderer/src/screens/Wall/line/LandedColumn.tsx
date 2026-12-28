import type { AgentSummary, Scope } from '@oide/protocol';
import { Tooltip, cn } from '@oide/ui';
import { ROW_TEXT, RowStatus, RowTitle } from '../../../components/LineRow';
import { ROW_LIGHT } from '../../../components/rowLight';
import { StatusMark } from '../../../components/StatusMark';
import { formatDuration } from '../../../lib/format';
import { MARK_PHRASE } from '../../../lib/line';
import { useRowText } from '../../../lib/phone';
import { navigate } from '../../../stores/router';
import { useNow } from '../actions';
import { rowLight, useWall } from '../wallState';
import { StepColumn } from './LineColumn';
import { landedPace } from './lineTimes';
import { useLandedShown, useLineHistory } from './useLineHistory';

/** What merged today, newest first. Only its heading until that is known. */
export function LandedColumn({ scope, query }: { scope: Scope; query: string }) {
  const landed = useLineHistory((s) => s.landed);
  const shown = useLandedShown(scope, query);
  const now = useNow();
  if (!landed || !shown) return <StepColumn step="landed" />;
  // The pace is the project's, whatever the search shows.
  const pace = landedPace(landed.map((a) => a.archived!.at), now);
  return (
    <StepColumn step="landed" help={pace}>
      {shown.map((a) => (
        <LandedRow key={a.id} agent={a} now={now} />
      ))}
    </StepColumn>
  );
}

/** Archived, so it is not in `useAgents` and J, K and N pass it by. A click opens its session read-only in Focus. */
function LandedRow({ agent, now }: { agent: AgentSummary; now: number }) {
  const light = useWall((s) => rowLight(s, agent.id, 'landed'));
  const rowText = useRowText();
  const merged = `${MARK_PHRASE.landed} · ${formatDuration(now - agent.archived!.at)} ago`;
  return (
    <li className="break-inside-avoid">
      <Tooltip
        portal
        placement="bottom-start"
        anchorClassName="flex w-full"
        className="max-w-[280px] whitespace-normal font-normal"
        content={
          // A space ends each line, so the accessible description reads as separate phrases.
          <span className="flex flex-col gap-[3px]">
            <b className="font-semibold break-words">{agent.title} </b>
            <span>{merged} </span>
            <span className="mt-[3px] text-line-3">Click to open in Focus</span>
          </span>
        }
      >
        <button
          type="button"
          aria-label={`${agent.title}: ${MARK_PHRASE.landed}`}
          onClick={() => navigate('focus', { agentId: agent.id })}
          // Y and D answer the selected agent, which this row is not.
          onFocus={() => useWall.getState().setFocused(null)}
          data-light={light}
          className={cn(
            'w-full px-1.5 grid grid-cols-[16px_minmax(0,1fr)] items-center gap-2 border-0 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
            rowText ? ROW_TEXT : 'h-[26px] text-[12px]',
            ROW_LIGHT,
            light === 'lit' ? 'bg-selected text-ink' : 'bg-transparent text-ink-3 hover:bg-raised hover:text-ink',
          )}
        >
          <StatusMark mark="landed" />
          {rowText ? (
            <span className="min-w-0">
              <RowTitle>{agent.title}</RowTitle>
              <RowStatus>{merged}</RowStatus>
            </span>
          ) : (
            <span className="truncate">{agent.title}</span>
          )}
        </button>
      </Tooltip>
    </li>
  );
}
