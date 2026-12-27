import type { AgentSummary, Scope } from '@oide/protocol';
import { Tooltip } from '@oide/ui';
import { StatusMark } from '../../../components/StatusMark';
import { formatDuration } from '../../../lib/format';
import { useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { useNow } from '../actions';
import { inWallView, queryWords } from '../logic';
import { useWall } from '../wallState';
import { StepColumn } from './LineColumn';
import { landedPace } from './lineTimes';
import { useLineHistory } from './useLineHistory';

/** What merged today, newest first. Only its heading until that is known. */
export function LandedColumn({ scope, query }: { scope: Scope; query: string }) {
  const projects = useProjects((s) => s.list);
  const landed = useLineHistory((s) => s.landed);
  const now = useNow();
  if (!landed) return <StepColumn step="landed" />;
  // The pace is the project's, whatever the search shows.
  const pace = landedPace(landed.map((a) => a.archived!.at), now);
  const words = queryWords(query);
  const shown = landed.filter((a) => inWallView(a, { scope, words, projects }));
  return (
    <StepColumn step="landed" count={shown.length} help={pace}>
      {shown.map((a) => (
        <LandedRow key={a.id} agent={a} now={now} />
      ))}
    </StepColumn>
  );
}

/** Archived, so it is not in `useAgents` and J, K and N pass it by. A click opens its session read-only in Focus. */
function LandedRow({ agent, now }: { agent: AgentSummary; now: number }) {
  return (
    <li>
      <Tooltip
        portal
        placement="bottom-start"
        anchorClassName="flex w-full"
        className="max-w-[280px] whitespace-normal font-normal"
        content={
          // A space ends each line, so the accessible description reads as separate phrases.
          <span className="flex flex-col gap-[3px]">
            <b className="font-semibold break-words">{agent.title} </b>
            <span>Merged · {formatDuration(now - agent.archived!.at)} ago </span>
            <span className="mt-[3px] text-line-3">Click to open in Focus</span>
          </span>
        }
      >
        <button
          type="button"
          aria-label={`${agent.title}: Merged`}
          onClick={() => navigate('focus', { agentId: agent.id })}
          // Y and D answer the selected agent, which this row is not.
          onFocus={() => useWall.getState().setFocused(null)}
          className="w-full h-[26px] px-1.5 grid grid-cols-[16px_minmax(0,1fr)] items-center gap-2 border-0 rounded-sm bg-transparent text-left text-[12px] text-ink-3 outline-none hover:bg-raised hover:text-ink focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <StatusMark mark="landed" />
          <span className="truncate">{agent.title}</span>
        </button>
      </Tooltip>
    </li>
  );
}
