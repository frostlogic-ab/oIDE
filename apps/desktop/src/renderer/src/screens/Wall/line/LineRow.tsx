import { memo, useLayoutEffect, useRef } from 'react';
import { isOverBudget, type AgentSummary } from '@oide/protocol';
import { Tooltip, cn, useContextMenu } from '@oide/ui';
import { agentMenuItems, agentMenuLabel } from '../../../lib/agentMenu';
import { formatDuration, formatResetTime } from '../../../lib/format';
import { lineMarkOf, type LineMark, type LinePlace } from '../../../lib/line';
import { trackContextMenuOpened } from '../../../lib/telemetry';
import { useAgent } from '../../../stores/agents';
import { navigate } from '../../../stores/router';
import { useNow } from '../actions';
import { tileDomId } from '../components/AgentTile';
import { useArchiveAgent } from '../components/VideoTakes';
import { latestActivity, permissionView } from '../logic';
import { rowLight, useWall } from '../wallState';
import { ROW_LIGHT } from './rowLight';
import { StatusMark } from './StatusMark';

/** Marks that ask for a look: their titles are the brightest. */
const BRIGHT: ReadonlySet<LineMark> = new Set<LineMark>(['permission', 'question', 'stopped', 'failing']);

/**
 * The agent whose row had DOM focus as it was removed, until the end of that render. An agent that moves to another step
 * gets a new row in another column in the same render, which takes the focus back: the keyboard stays on the line.
 */
let lostFocus: string | undefined;

/**
 * One agent on the line: a 26px button with its mark and title. Click or Enter opens Focus; a right-click, or the Menu
 * key / Shift+F10, opens the tile's menu. It has the tile's DOM id, so whatever goes to an agent's tile (N, the banners)
 * finds its row here. Subscribes to its own agent only.
 */
export const LineRow = memo(function LineRow({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  const place = agent && lineMarkOf(agent);
  return place ? <Row agent={agent} place={place} /> : null;
});

function Row({ agent, place }: { agent: AgentSummary; place: LinePlace }) {
  const focused = useWall((s) => s.focusedId === agent.id);
  const highlighted = useWall((s) => s.highlighted[agent.id] === true);
  const light = useWall((s) => rowLight(s, agent.id, place.mark));
  const ref = useRef<HTMLButtonElement>(null);
  const menu = useContextMenu({ onOpen: (via) => trackContextMenuOpened('wall_line', via) });
  const { archive, dialog } = useArchiveAgent(agent);

  useLayoutEffect(() => {
    const el = ref.current;
    if (lostFocus === agent.id) el?.focus({ preventScroll: true });
    return () => {
      if (!el || document.activeElement !== el) return;
      lostFocus = agent.id;
      queueMicrotask(() => (lostFocus = undefined));
    };
  }, [agent.id]);

  return (
    <li className="break-inside-avoid">
      <Tooltip portal placement="bottom-start" anchorClassName="flex w-full" className="max-w-[280px] whitespace-normal font-normal" content={<RowTip agent={agent} place={place} />}>
        <button
          ref={ref}
          type="button"
          id={tileDomId(agent.id)}
          data-agent-id={agent.id}
          data-status={agent.status}
          data-focused={focused || undefined}
          data-highlighted={highlighted || undefined}
          data-light={light}
          aria-label={`${agent.title}: ${place.text}`}
          onClick={() => navigate('focus', { agentId: agent.id })}
          onFocus={() => useWall.getState().setFocused(agent.id)}
          {...menu.bind()}
          className={cn(
            'w-full h-[26px] px-1.5 grid grid-cols-[16px_minmax(0,1fr)] items-center gap-2 border-0 rounded-sm text-left text-[12px] outline-none',
            ROW_LIGHT,
            highlighted || menu.open || light === 'lit' ? 'bg-selected' : 'bg-transparent hover:bg-raised',
            place.mark === 'landed' ? 'text-ink-3' : BRIGHT.has(place.mark) || highlighted || light === 'lit' ? 'text-ink' : 'text-ink-2 hover:text-ink',
            // Inside the row: its column scrolls, which would cut an outer ring off.
            focused && 'ring-2 ring-inset ring-accent',
          )}
        >
          <StatusMark mark={place.mark} />
          <span className="truncate">{agent.title}</span>
        </button>
      </Tooltip>
      {menu.open && menu.menu(agentMenuItems(agent, { surface: 'wall_line', archive: () => void archive() }), agentMenuLabel(agent))}
      {dialog}
    </li>
  );
}

function RowTip({ agent, place }: { agent: AgentSummary; place: LinePlace }) {
  const now = useNow();
  const time = statusTime(agent, place.mark, now);
  const doing = doingNow(agent);
  // A space ends each line, so the accessible description reads as separate phrases.
  return (
    <span className="flex flex-col gap-[3px]">
      <b className="font-semibold break-words">{agent.title} </b>
      <span>
        {place.text}
        {time && ` · ${time}`}{' '}
      </span>
      {doing && <span className="line-clamp-4 break-words">{doing} </span>}
      <span className="mt-[3px] text-line-3">Click to open in Focus</span>
    </span>
  );
}

/** What the agent asks (that is what Y and D answer), or its latest activity line. */
function doingNow(agent: AgentSummary): string {
  if (agent.status !== 'needs-permission' || !agent.pendingPermission) return latestActivity(agent);
  const { subagent, verb, target } = permissionView(agent.pendingPermission, agent.subagents);
  return `${subagent ? `Subagent ${subagent} ${verb}` : verb[0]!.toUpperCase() + verb.slice(1)} ${target}`;
}

/** How long the agent has had this status, only where its summary records when that began. */
function statusTime(agent: AgentSummary, mark: LineMark, now: number): string | undefined {
  if (agent.status === 'rate-limited') return agent.rateLimitResetAt ? `resets ${formatResetTime(agent.rateLimitResetAt)}` : undefined;
  const since = statusSince(agent, mark);
  return since === undefined ? undefined : formatDuration(now - since);
}

function statusSince(agent: AgentSummary, mark: LineMark): number | undefined {
  const gate = agent.verification;
  switch (mark) {
    case 'permission':
      return agent.pendingPermission?.createdAt;
    case 'running':
      return agent.status === 'waiting-on-job' ? agent.jobWaitSince : undefined;
    case 'stopped':
      return isOverBudget(agent) ? agent.budget?.over?.at : agent.status === 'stopped' ? agent.interrupted?.at : undefined;
    case 'failing':
      return gate?.state === 'failed' ? gate.finishedAt : undefined;
    case 'checks':
      return gate?.state === 'checking' ? gate.startedAt : gate?.finishedAt;
    case 'ready':
      return gate ? gate.finishedAt : agent.review?.submittedAt;
    default:
      return undefined;
  }
}
