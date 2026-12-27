import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { AgentSummary, PermissionRequest } from '@oide/protocol';
import { Icon, Tooltip, cn, useContextMenu } from '@oide/ui';
import { useAgentLandsItself } from '../lib/useLandsItself';
import { agentMenuItems, agentMenuLabel, type AgentMenuSurface } from '../lib/agentMenu';
import { placeOf, type LineMark, type LinePlace } from '../lib/line';
import { limitReset, statusTime } from '../lib/lineStatus';
import { trackContextMenuOpened } from '../lib/telemetry';
import { useIsPast, useNow } from '../screens/Wall/actions';
import { useArchiveAgent } from '../screens/Wall/components/VideoTakes';
import { askedBy, askedView } from '../screens/Wall/components/WholeRequest';
import { isCutOff } from '../screens/Wall/line/AnswerStrip';
import { latestActivity } from '../screens/Wall/logic';
import { ROW_LIGHT, type RowLight } from './rowLight';
import { StatusMark } from './StatusMark';

/** Marks that ask for a look: their titles are the brightest. */
const BRIGHT: ReadonlySet<LineMark> = new Set<LineMark>(['permission', 'question', 'stopped', 'limit', 'failed', 'failing', 'unchecked', 'ci', 'conflicts']);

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
  /** Why this finished work cannot merge from the line, for the tooltip (the line). */
  notMerging?: string;
  /** The tooltip's last line: what a click does. */
  tipHint?: string;
  /** Under the row, inside its list item (Focus: the open agent's subagents and commands). */
  children?: ReactNode;
}

/**
 * One agent as a line: a 26px button with its mark and title, on the line (Wall) and in Focus's agent list. A
 * right-click, or the Menu key / Shift+F10, opens the agent's menu.
 */
export const LineRow = memo(function LineRow({ agent, surface, onOpen, onFocus, id, current, focused, highlighted, light, subagents = 0, notMerging, tipHint, children }: LineRowProps) {
  const at = placeOf(agent);
  const place = useAgentLandsItself(agent) ? { ...at, text: `${at.text}, lands on its own` } : at;
  const ref = useRef<HTMLButtonElement>(null);
  const menu = useContextMenu({ onOpen: (via) => trackContextMenuOpened(surface, via) });
  const { archive, dialog } = useArchiveAgent(agent);
  const limit = limitReset(agent, useIsPast(agent.rateLimitResetAt));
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
      <Tooltip portal placement="bottom-start" anchorClassName="flex w-full" className="max-w-[280px] whitespace-normal font-normal" content={<RowTip agent={agent} place={place} subs={subs} notMerging={notMerging} hint={tipHint} />}>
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
          aria-label={`${agent.title}: ${place.text}${limit ? `, ${limit}` : ''}${subs && `, ${subs}`}${place.why ? `. ${place.why}` : ''}`}
          onClick={() => onOpen(agent.id)}
          onFocus={() => onFocus?.(agent.id)}
          {...menu.bind()}
          className={cn(
            'w-full h-[26px] px-1.5 grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2 border-0 rounded-sm text-left text-[12px] outline-none focus-visible:ring-2 ring-inset ring-accent',
            ROW_LIGHT,
            // The line packs its rows into columns; Focus's list has the room for a finger.
            surface === 'focus_agent_list' && 'touch:h-11',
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

function RowTip({ agent, place, subs, notMerging, hint }: { agent: AgentSummary; place: LinePlace; subs: string; notMerging?: string; hint?: string }) {
  const now = useNow();
  const time = statusTime(agent, place.mark, now);
  const asks = agent.status === 'needs-permission' ? agent.pendingPermission : undefined;
  const doing = asks ? askedText(agent, asks) : latestActivity(agent);
  // A space ends each line, so the accessible description reads as separate phrases.
  return (
    <span className="flex flex-col gap-[3px]">
      <b className="font-semibold break-words">{agent.title} </b>
      <span>
        {place.text}
        {time && ` · ${time}`}{' '}
      </span>
      {place.why && <span className="break-words">{place.why} </span>}
      {(place.mark === 'failed' || place.mark === 'unchecked') && <span>Next step: Review </span>}
      {notMerging && <span>Cannot merge from the Line: {notMerging} </span>}
      {doing && (
        <span data-request={asks?.requestId} className={cn('line-clamp-4 break-words', asks && 'whitespace-pre-wrap')}>
          {doing}{' '}
        </span>
      )}
      {subs && <span>{subs} </span>}
      {hint && <span className="mt-[3px] text-line-3">{hint}</span>}
    </span>
  );
}

/** What the agent asks: that is what Y and D answer. */
function askedText(agent: AgentSummary, request: PermissionRequest): string {
  const view = askedView(agent, request);
  return `${askedBy(view)} ${view.target}`;
}

/** Whether the row's tooltip is open and shows all of this request, right now. */
export function tipShowsAll(row: HTMLElement | null, requestId: string): boolean {
  const tip = document.getElementById(row?.getAttribute('aria-describedby') ?? '');
  const text = tip?.hasAttribute('data-open') ? tip.querySelector<HTMLElement>('[data-request]') : null;
  return text?.dataset.request === requestId && !isCutOff(text);
}
