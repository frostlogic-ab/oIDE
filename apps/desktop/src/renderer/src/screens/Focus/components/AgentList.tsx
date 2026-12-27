import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { AgentSummary, BackgroundCommandInfo } from '@oide/protocol';
import { Icon, Kbd, cn, modelLetter, subagentStatusMeta, useContextMenu, type ContextMenuBinding } from '@oide/ui';
import { commandMenuItems, commandMenuLabel } from '../../../lib/commandMenu';
import { commandElapsed, commandLabel, commandStatusMeta, isCommandRunning, splitCommands } from '../../../lib/background';
import { clockText } from '../../../lib/format';
import type { LineGroup } from '../../../lib/line';
import { useSecondClock } from '../../../lib/useSecondClock';
import { LineRow } from '../../../components/LineRow';
import { ResizableAside } from '../../../components/ResizableAside';
import { PANELS } from '../../../lib/panels';
import { subagentMenuItems, subagentMenuLabel } from '../../../lib/subagentMenu';
import { trackContextMenuOpened } from '../../../lib/telemetry';
import { subagentsAtWork } from '../../../stores/agents';
import { ClosePanelButton, PANEL_ID } from './SidePanels';

const GROUP_TITLE: Record<LineGroup, string> = {
  needs: 'Needs you',
  ready: 'Finished',
  working: 'Working',
  checking: 'Checking',
  queued: 'Queued',
};

/** The agents of a group, or (without `group`) the open agent when it is not on the line: a reviewer, an archived one. */
export interface AgentListGroup {
  group?: LineGroup;
  agents: AgentSummary[];
}

export interface AgentListProps {
  /** Top to bottom, none empty (`lineGroups`). J and K walk the same order. */
  groups: AgentListGroup[];
  currentId: string;
  /** Selected subagent of the current agent, or undefined for the lead. */
  subagentId?: string;
  /** Selected background command of the current agent (ADR 0054). */
  commandId?: string;
  /** Where Back goes ("The line", "Back to wall"). */
  backLabel: string;
  onBack(): void;
  onSelect(agentId: string): void;
  onSelectSubagent(subagentId: string | undefined): void;
  onSelectCommand(commandId: string): void;
  /** Stop subagent from a subagent row's right-click menu (the header's Stop subagent). */
  onStopSubagent?(subagentId: string): void;
  /** Stop from a command row's right-click menu; asks first, like the command view's Stop. */
  onStopCommand?(commandId: string): void;
  /** Subagents a stop was already sent to. */
  stopRequested?: ReadonlySet<string>;
  labels: { next: string; prev: string; needs: string; back: string };
  /** Opened over the session, where a narrow window has no room for it (SidePanels.tsx). */
  over?: boolean;
}

/**
 * The line at hand (the design's Focus list, 216px): every agent as the line's row, grouped by what needs you and by
 * step; the open one shows its tree. One flat list, headings included, so an agent that changes group keeps its row:
 * React moves it with its keyboard focus, its open menu and its tree.
 */
export const AgentList = memo(function AgentList({ groups, currentId, subagentId, commandId, backLabel, onBack, onSelect, onSelectSubagent, onSelectCommand, onStopSubagent, onStopCommand, stopRequested, labels, over = false }: AgentListProps) {
  const list = useRef<HTMLUListElement>(null);

  // Another agent opened (J, K, N, a click): its row and tree scroll into view, the row last so it always shows. When
  // the keyboard was on a row, it goes along.
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[data-agent-id][aria-current]');
    if (!row) return;
    const at = document.activeElement;
    if (at !== row && at?.matches('[data-agent-id]') && list.current?.contains(at)) row.focus({ preventScroll: true });
    row.closest('li')?.scrollIntoView?.({ block: 'nearest' });
    row.scrollIntoView?.({ block: 'nearest' });
  }, [currentId]);

  return (
    // The list scrolls; the keyboard hints stay pinned at the bottom (visible at 700px tall).
    <ResizableAside
      panel={PANELS.focusAgents}
      id={PANEL_ID.list}
      aria-label="Other agents"
      className={cn(
        'flex flex-col bg-panel border-r border-line box-border min-h-0 @max-[705px]/focus:absolute @max-[705px]/focus:inset-0 @max-[705px]/focus:z-30 @max-[705px]/focus:!w-full @max-[705px]/focus:border-r-0',
        !over && '@max-[705px]/focus:hidden',
      )}
      handleClassName="@max-[705px]/focus:hidden"
    >
      <div className="shrink-0 flex items-center gap-1 px-2 pt-2.5">
        <button type="button" onClick={onBack} className="flex-1 min-w-0 h-7 touch:h-11 flex items-center gap-1.5 px-1.5 border-0 rounded-md bg-transparent text-left text-[12px] text-ink-3 hover:bg-raised hover:text-ink">
          <Icon name="chevron-left" size={14} />
          <span className="flex-1">{backLabel}</span>
          {/* Over the session, Esc closes the list first. */}
          <span className="flex @max-[705px]/focus:hidden touch:hidden">
            <Kbd>{labels.back}</Kbd>
          </span>
        </button>
        <ClosePanelButton label="Close the agent list" className="@max-[705px]/focus:flex" />
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-3">
        <ul ref={list} className={cn('m-0 p-0 list-none', !groups[0]?.group && 'pt-2')}>
          {groups.flatMap(({ group, agents }) => [
            group && (
              <li key={`group:${group}`}>
                <h2 className="m-0 px-1.5 pt-4 pb-1.5 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
                  {GROUP_TITLE[group]} · {agents.length}
                </h2>
              </li>
            ),
            ...agents.map((a) =>
              a.id === currentId ? (
                <LineRow key={a.id} agent={a} surface="focus_agent_list" current onOpen={onSelect}>
                  <SubTree
                    agent={a}
                    subagentId={subagentId}
                    commandId={commandId}
                    onSelect={onSelectSubagent}
                    onSelectCommand={onSelectCommand}
                    onStop={onStopSubagent}
                    onStopCommand={onStopCommand}
                    stopRequested={stopRequested}
                  />
                </LineRow>
              ) : (
                <LineRow key={a.id} agent={a} surface="focus_agent_list" subagents={subagentsAtWork(a)} onOpen={onSelect} />
              ),
            ),
          ])}
        </ul>
      </div>
      {/* Keys only: nothing to say to a finger. */}
      <div className="shrink-0 flex flex-col gap-1.5 px-3.5 pt-2 pb-4 text-[11.5px] text-ink-3 touch:hidden">
        <span className="flex justify-between">
          Next agent <Kbd>{labels.next}</Kbd>
        </span>
        <span className="flex justify-between">
          Previous agent <Kbd>{labels.prev}</Kbd>
        </span>
        <span className="flex justify-between">
          Next that needs you <Kbd>{labels.needs}</Kbd>
        </span>
      </div>
    </ResizableAside>
  );
});

interface SubTreeProps {
  agent: AgentSummary;
  subagentId?: string;
  commandId?: string;
  onSelect(id: string | undefined): void;
  onSelectCommand(id: string): void;
  onStop?(id: string): void;
  onStopCommand?(id: string): void;
  stopRequested?: ReadonlySet<string>;
}

/** The lead, its subagents and background commands; a right-click on a subagent or command row opens its menu. */
function SubTree({ agent, subagentId, commandId, onSelect, onSelectCommand, onStop, onStopCommand, stopRequested }: SubTreeProps) {
  const lead = !subagentId && !commandId;
  const { running, finished } = splitCommands(agent.backgroundCommands);
  // Finished commands fold away so the list stays short; the one on screen keeps it open.
  const [showFinished, setShowFinished] = useState(false);
  const finishedOpen = showFinished || finished.some((c) => c.id === commandId);
  const menu = useContextMenu<string>({ onOpen: (via) => trackContextMenuOpened('subagent', via) });
  const commandMenu = useContextMenu<string>({ onOpen: (via) => trackContextMenuOpened('background_command', via) });
  const commandMenuFor = commandMenu.target ? agent.backgroundCommands.find((c) => c.id === commandMenu.target) : undefined;
  const commandRow = (c: BackgroundCommandInfo) => (
    <CommandRow key={c.id} command={c} current={c.id === commandId} menuOpen={commandMenu.open && commandMenu.target === c.id} menu={commandMenu.bind(c.id)} onSelect={onSelectCommand} />
  );
  const menuFor = menu.target ? agent.subagents.find((s) => s.id === menu.target) : undefined;
  return (
    <>
      <div role="group" aria-label="Lead agent, its subagents and background commands" className="flex flex-col gap-px mt-1 mb-1.5 ml-3 pl-2 border-l border-line-3">
        <button
          type="button"
          aria-current={lead ? 'true' : undefined}
          onClick={() => onSelect(undefined)}
          className={`h-[26px] touch:h-11 flex items-center gap-1.5 px-1.5 border-0 rounded-sm text-ink text-[11.5px] text-left ${lead ? 'bg-selected' : 'bg-transparent hover:bg-raised'}`}
        >
          <span className="flex-1">Lead agent</span>
          <span className="font-mono text-[9.5px] text-ink-3">{modelLetter(agent.model)}</span>
        </button>
        {agent.subagents.map((s) => {
          const cur = s.id === subagentId;
          const menuOn = menu.open && menu.target === s.id;
          return (
            <button
              key={s.id}
              type="button"
              aria-current={cur ? 'true' : undefined}
              aria-haspopup="menu"
              onClick={() => onSelect(s.id)}
              {...menu.bind(s.id)}
              className={`h-[26px] touch:h-11 flex items-center gap-1.5 px-1.5 border-0 rounded-sm text-[11.5px] text-left ${cur || menuOn ? 'bg-selected text-ink' : 'bg-transparent text-ink-2 hover:bg-raised'}`}
            >
              <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: subagentStatusMeta(s.status).color }} />
              <span className="flex-1 truncate">{s.name}</span>
              <span className="sr-only">, {subagentStatusMeta(s.status).label}</span>
              <span className="font-mono text-[9.5px] text-ink-3">{modelLetter(s.model)}</span>
            </button>
          );
        })}
        {running.map(commandRow)}
        {finished.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={finishedOpen}
              onClick={() => setShowFinished(!finishedOpen)}
              className="h-[22px] touch:h-11 flex items-center gap-1 px-1.5 border-0 rounded-sm bg-transparent text-ink-3 text-[10.5px] text-left hover:bg-raised hover:text-ink-2"
            >
              <Icon name={finishedOpen ? 'chevron-down' : 'chevron-right'} size={12} />
              <span className="flex-1">Finished</span>
              <span className="font-mono text-[9.5px]">{finished.length}</span>
            </button>
            {finishedOpen && finished.map(commandRow)}
          </>
        )}
      </div>
      {menu.open &&
        menuFor &&
        menu.menu(
          subagentMenuItems(agent.id, menuFor, {
            open: () => onSelect(menuFor.id),
            stop: onStop ? () => onStop(menuFor.id) : undefined,
            stopRequested: stopRequested?.has(menuFor.id),
          }),
          subagentMenuLabel(menuFor),
        )}
      {commandMenu.open &&
        commandMenuFor &&
        commandMenu.menu(
          commandMenuItems(commandMenuFor, { open: () => onSelectCommand(commandMenuFor.id), stop: onStopCommand && (() => onStopCommand(commandMenuFor.id)) }),
          commandMenuLabel(commandMenuFor),
        )}
    </>
  );
}

/** One background command under the lead: terminal icon, status dot, its name, how long it ran. Finished ones fade. */
function CommandRow({ command: c, current, menuOpen, menu, onSelect }: { command: BackgroundCommandInfo; current: boolean; menuOpen: boolean; menu: ContextMenuBinding; onSelect(id: string): void }) {
  const running = isCommandRunning(c);
  // Only a running row ticks (its own clock), so the rest of the list stays still.
  const now = useSecondClock(running);
  const meta = commandStatusMeta(c.status);
  const label = commandLabel(c);
  return (
    <button
      type="button"
      aria-current={current ? 'true' : undefined}
      aria-haspopup="menu"
      onClick={() => onSelect(c.id)}
      {...menu}
      title={c.command}
      className={`h-[26px] touch:h-11 flex items-center gap-1.5 px-1.5 border-0 rounded-sm text-[11.5px] text-left ${current || menuOpen ? 'bg-selected text-ink' : 'bg-transparent text-ink-2 hover:bg-raised'} ${running || current ? '' : 'opacity-60'}`}
    >
      <Icon name="terminal" size={12} className="shrink-0 text-ink-3" />
      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: meta.color }} />
      <span className="flex-1 truncate">{label}</span>
      <span className="sr-only">, background command, {meta.label}</span>
      <span className="font-mono text-[9.5px] text-ink-3 shrink-0">{clockText(commandElapsed(c, now))}</span>
    </button>
  );
}
