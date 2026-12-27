import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import { isOverBudget, type AgentSummary } from '@oide/protocol';
import { Icon, Tooltip, cn, useContextMenu } from '@oide/ui';
import { agentMenuItems, agentMenuLabel, type AgentMenuSurface } from '../lib/agentMenu';
import { formatDuration, formatResetTime } from '../lib/format';
import { placeOf, type LineMark, type LinePlace } from '../lib/line';
import { trackContextMenuOpened } from '../lib/telemetry';
import { useNow } from '../screens/Wall/actions';
import { useArchiveAgent } from '../screens/Wall/components/VideoTakes';
import { latestActivity, permissionView } from '../screens/Wall/logic';
import { ROW_LIGHT, type RowLight } from './rowLight';
import { StatusMark } from './StatusMark';

/** Marks that ask for a look: their titles are the brightest. */
const BRIGHT: ReadonlySet<LineMark> = new Set<LineMark>(['permission', 'question', 'stopped', 'failing']);

/**
 * The agent whose row had DOM focus as it was removed, until the end of that render. On the line, an agent that moves to
 * another step gets a new row in another column in the same render, which takes the focus back: the keyboard stays there.
 */
let lostFocus: string | undefined;

export interface LineRowProps {
  agent: AgentSummary;
  /** Where the row is, for the menu's usage event. */
  surface: AgentMenuSurface;
  onOpen(agentId: string): void;
  onFocus?(agentId: string): void;
  id?: string;
  /** The agent on screen (Focus). */
  current?: boolean;
  /** Selected with J / K / N (the line): it keeps its ring without the keyboard's `:focus-visible`. */
  focused?: boolean;
  highlighted?: boolean;
  /** Another group of rows is lit up, or this one is (the line). */
  light?: RowLight;
  /** Its subagents at work, as a small number at the end of the row. */
  subagents?: number;
  /** The tooltip's last line: what a click does. */
  tipHint?: string;
  /** Under the row, inside its list item (Focus: the open agent's subagents and commands). */
  children?: ReactNode;
}

/**
 * One agent as a line: a 26px button with its mark and title, on the line (Wall) and in Focus's agent list. A
 * right-click, or the Menu key / Shift+F10, opens the agent's menu.
 */
export const LineRow = memo(function LineRow({ agent, surface, onOpen, onFocus, id, current, focused, highlighted, light, subagents = 0, tipHint, children }: LineRowProps) {
  const place = placeOf(agent);
  const ref = useRef<HTMLButtonElement>(null);
  const menu = useContextMenu({ onOpen: (via) => trackContextMenuOpened(surface, via) });
  const { archive, dialog } = useArchiveAgent(agent);
  const subs = subagents ? `${subagents} ${subagents === 1 ? 'subagent' : 'subagents'} at work` : '';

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
      <Tooltip portal placement="bottom-start" anchorClassName="flex w-full" className="max-w-[280px] whitespace-normal font-normal" content={<RowTip agent={agent} place={place} subs={subs} hint={tipHint} />}>
        <button
          ref={ref}
          type="button"
          id={id}
          data-agent-id={agent.id}
          data-status={agent.status}
          data-focused={focused || undefined}
          data-highlighted={highlighted || undefined}
          data-light={light}
          aria-current={current || undefined}
          aria-label={`${agent.title}: ${place.text}${subs && `, ${subs}`}`}
          onClick={() => onOpen(agent.id)}
          onFocus={() => onFocus?.(agent.id)}
          {...menu.bind()}
          className={cn(
            'w-full h-[26px] px-1.5 grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2 border-0 rounded-sm text-left text-[12px] outline-none focus-visible:ring-2 ring-inset ring-accent',
            ROW_LIGHT,
            current || highlighted || menu.open || light === 'lit' ? 'bg-selected' : 'bg-transparent hover:bg-raised',
            current || highlighted || light === 'lit' || BRIGHT.has(place.mark) ? 'text-ink' : place.mark === 'landed' ? 'text-ink-3' : 'text-ink-2 hover:text-ink',
            // Inside the row: its column scrolls, which would cut an outer ring off.
            focused && 'ring-2',
          )}
        >
          <StatusMark mark={place.mark} />
          <span className="truncate">{agent.title}</span>
          {subs && (
            <span className="flex items-center gap-1 font-mono text-[10.5px] text-ink-3" data-testid="subagents-at-work">
              <Icon name="subagents" size={11} />
              {subagents}
            </span>
          )}
        </button>
      </Tooltip>
      {menu.open && menu.menu(agentMenuItems(agent, { surface, archive: () => void archive() }), agentMenuLabel(agent))}
      {dialog}
      {children}
    </li>
  );
});

function RowTip({ agent, place, subs, hint }: { agent: AgentSummary; place: LinePlace; subs: string; hint?: string }) {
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
      {subs && <span>{subs} </span>}
      {hint && <span className="mt-[3px] text-line-3">{hint}</span>}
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
