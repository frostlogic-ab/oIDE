import { memo, useState } from 'react';
import type { AgentSummary, BackgroundCommandInfo } from '@oide/protocol';
import { ContextMeter, Icon, Kbd, agentStatusMeta, contextFraction, modelLetter, subagentStatusMeta, useContextMenu } from '@oide/ui';
import { agentListLine } from '../model/focus';
import { commandElapsed, commandLabel, commandStatusMeta, isCommandRunning, splitCommands } from '../../../lib/background';
import { clockText } from '../../../lib/format';
import { useSecondClock } from '../../../lib/useSecondClock';
import { ResizableAside } from '../../../components/ResizableAside';
import { agentMenuItems, agentMenuLabel } from '../../../lib/agentMenu';
import { PANELS } from '../../../lib/panels';
import { subagentMenuItems, subagentMenuLabel } from '../../../lib/subagentMenu';
import { trackContextMenuOpened } from '../../../lib/telemetry';
import { useArchiveAgent } from '../../Wall/components/VideoTakes';

export interface AgentListProps {
  /** Already in list order (sortAgentList). */
  agents: AgentSummary[];
  currentId: string;
  /** Selected subagent of the current agent, or undefined for the lead. */
  subagentId?: string;
  /** Selected background command of the current agent (ADR 0054). */
  commandId?: string;
  projectName(id: string): string;
  warnAt?: number;
  dangerAt?: number;
  onBack(): void;
  onSelect(agentId: string): void;
  onSelectSubagent(subagentId: string | undefined): void;
  onSelectCommand(commandId: string): void;
  /** Stop subagent from a subagent row's right-click menu (the header's Stop subagent). */
  onStopSubagent?(subagentId: string): void;
  /** Subagents a stop was already sent to. */
  stopRequested?: ReadonlySet<string>;
  labels: { next: string; prev: string; needs: string; back: string };
}

/** Mini wall (Focus.dc.html, 216px): the other agents stay visible; the current one shows its tree. */
export const AgentList = memo(function AgentList({ agents, currentId, subagentId, commandId, projectName, warnAt, dangerAt, onBack, onSelect, onSelectSubagent, onSelectCommand, onStopSubagent, stopRequested, labels }: AgentListProps) {
  return (
    // The list scrolls; the keyboard hints stay pinned at the bottom (visible at 700px tall).
    <ResizableAside panel={PANELS.focusAgents} aria-label="Other agents" className="flex flex-col bg-panel border-r border-line box-border min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5 px-2.5 pt-3 pb-1.5">
      <a
        href="#wall"
        onClick={(e) => {
          e.preventDefault();
          onBack();
        }}
        className="flex items-center gap-2 px-2 py-1.5 rounded-md text-ink-2 no-underline text-[12px] hover:bg-raised hover:text-ink"
      >
        <Icon name="chevron-left" size={15} />
        <span className="flex-1">Back to wall</span>
        <Kbd>{labels.back}</Kbd>
      </a>
      <h2 className="m-0 px-2 pt-1.5 pb-0.5 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">Agents</h2>
      <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
        {agents.map((a) => (
          <li key={a.id} className="flex flex-col">
            <AgentCard agent={a} current={a.id === currentId} project={projectName(a.projectId)} warnAt={warnAt} dangerAt={dangerAt} onSelect={onSelect} />
            {a.id === currentId && (
              <SubTree agent={a} subagentId={subagentId} commandId={commandId} onSelect={onSelectSubagent} onSelectCommand={onSelectCommand} onStop={onStopSubagent} stopRequested={stopRequested} />
            )}
          </li>
        ))}
      </ul>
      </div>
      <div className="shrink-0 flex flex-col gap-1.5 px-4.5 pt-2 pb-5 text-[11.5px] text-ink-3">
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

function AgentCard({ agent, current, project, warnAt, dangerAt, onSelect }: { agent: AgentSummary; current: boolean; project: string; warnAt?: number; dangerAt?: number; onSelect(id: string): void }) {
  const meta = agentStatusMeta(agent.status);
  // Its line counts the time only while it waits on a job oIDE cannot name.
  const now = useSecondClock(!current && agent.status === 'waiting-on-job' && !agent.backgroundCommands.some(isCommandRunning));
  const line = agentListLine(agent, now);
  const needs = meta.tone === 'needs' || meta.tone === 'error';
  const used = contextFraction(agent.contextUsed, agent.contextWindow);
  // Right-click or the Menu key: the agent's menu, so another agent can be stopped or archived without leaving this one.
  const menu = useContextMenu({ onOpen: (via) => trackContextMenuOpened('focus_agent_list', via) });
  // Archive asks first for a video export session, like the tile's.
  const { archive, dialog: archiveDialog } = useArchiveAgent(agent);
  const body = (
    <>
      {/* Titles wrap to two lines (as on the canvas) so every agent stays identifiable at 216px. */}
      <span className="flex items-start gap-1.5 font-semibold text-[12.5px] leading-[1.25] min-w-0">
        <span aria-hidden="true" className="w-[7px] h-[7px] rounded-full shrink-0 mt-[4px]" style={{ background: meta.color }} />
        <span className="flex-1 min-w-0 line-clamp-2 break-words" title={agent.title}>
          {agent.title}
        </span>
        <ContextMeter used={used} warnAt={warnAt} dangerAt={dangerAt} />
      </span>
      {current ? (
        <span className="font-mono text-[10.5px] text-ink-3 truncate">{project} · viewing</span>
      ) : (
        <span title={line.text} className={`truncate ${line.mono ? 'font-mono text-[10.5px]' : 'text-[11px]'} ${line.tone === 'warn' ? 'text-warn' : 'text-ink-3'}`}>{line.text}</span>
      )}
      <span className="sr-only">, {meta.label}</span>
    </>
  );
  // Outside the card: a pick or a key in the menu or the dialog must not reach the card's own handlers.
  const extras = (
    <>
      {menu.open && menu.menu(agentMenuItems(agent, { surface: 'focus_agent_list', archive: () => void archive() }), agentMenuLabel(agent))}
      {archiveDialog}
    </>
  );
  if (current) {
    // Focusable, so the Menu key reaches it like the other cards.
    return (
      <>
        <div
          tabIndex={0}
          aria-current="true"
          {...menu.bind()}
          className="p-2 rounded-md bg-selected border border-line-3 flex flex-col gap-[3px] outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {body}
        </div>
        {extras}
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => onSelect(agent.id)}
        {...menu.bind()}
        className={`p-2 rounded-md border flex flex-col gap-[3px] text-left text-ink ${menu.open ? 'bg-selected border-line-3' : needs ? 'bg-warn-bg border-warn-line hover:bg-warn-bg-2' : 'bg-transparent border-line-2 hover:bg-raised'}`}
      >
        {body}
      </button>
      {extras}
    </>
  );
}

interface SubTreeProps {
  agent: AgentSummary;
  subagentId?: string;
  commandId?: string;
  onSelect(id: string | undefined): void;
  onSelectCommand(id: string): void;
  onStop?(id: string): void;
  stopRequested?: ReadonlySet<string>;
}

/** The lead, its subagents and background commands; a right-click on a subagent row opens its menu (`subagentMenuItems`). */
function SubTree({ agent, subagentId, commandId, onSelect, onSelectCommand, onStop, stopRequested }: SubTreeProps) {
  const lead = !subagentId && !commandId;
  const { running, finished } = splitCommands(agent.backgroundCommands);
  // Finished commands fold away so the list stays short; the one on screen keeps it open.
  const [showFinished, setShowFinished] = useState(false);
  const finishedOpen = showFinished || finished.some((c) => c.id === commandId);
  const menu = useContextMenu<string>({ onOpen: (via) => trackContextMenuOpened('subagent', via) });
  const menuFor = menu.target ? agent.subagents.find((s) => s.id === menu.target) : undefined;
  return (
    <>
      <div role="group" aria-label="Lead agent, its subagents and background commands" className="flex flex-col gap-px mt-1 mb-1.5 ml-3 pl-2 border-l border-line-3">
        <button
          type="button"
          aria-current={lead ? 'true' : undefined}
          onClick={() => onSelect(undefined)}
          className={`h-[26px] flex items-center gap-1.5 px-1.5 border-0 rounded-sm text-ink text-[11.5px] text-left ${lead ? 'bg-selected' : 'bg-transparent hover:bg-raised'}`}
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
              className={`h-[26px] flex items-center gap-1.5 px-1.5 border-0 rounded-sm text-[11.5px] text-left ${cur || menuOn ? 'bg-selected text-ink' : 'bg-transparent text-ink-2 hover:bg-raised'}`}
            >
              <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: subagentStatusMeta(s.status).color }} />
              <span className="flex-1 truncate">{s.name}</span>
              <span className="sr-only">, {subagentStatusMeta(s.status).label}</span>
              <span className="font-mono text-[9.5px] text-ink-3">{modelLetter(s.model)}</span>
            </button>
          );
        })}
        {running.map((c) => (
          <CommandRow key={c.id} command={c} current={c.id === commandId} onSelect={onSelectCommand} />
        ))}
        {finished.length > 0 && (
          <>
            <button
              type="button"
              aria-expanded={finishedOpen}
              onClick={() => setShowFinished(!finishedOpen)}
              className="h-[22px] flex items-center gap-1 px-1.5 border-0 rounded-sm bg-transparent text-ink-3 text-[10.5px] text-left hover:bg-raised hover:text-ink-2"
            >
              <Icon name={finishedOpen ? 'chevron-down' : 'chevron-right'} size={12} />
              <span className="flex-1">Finished</span>
              <span className="font-mono text-[9.5px]">{finished.length}</span>
            </button>
            {finishedOpen && finished.map((c) => <CommandRow key={c.id} command={c} current={c.id === commandId} onSelect={onSelectCommand} />)}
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
    </>
  );
}

/** One background command under the lead: terminal icon, status dot, its name, how long it ran. Finished ones fade. */
function CommandRow({ command: c, current, onSelect }: { command: BackgroundCommandInfo; current: boolean; onSelect(id: string): void }) {
  const running = isCommandRunning(c);
  // Only a running row ticks (its own clock), so the rest of the list stays still.
  const now = useSecondClock(running);
  const meta = commandStatusMeta(c.status);
  const label = commandLabel(c);
  return (
    <button
      type="button"
      aria-current={current ? 'true' : undefined}
      onClick={() => onSelect(c.id)}
      title={c.command}
      className={`h-[26px] flex items-center gap-1.5 px-1.5 border-0 rounded-sm text-[11.5px] text-left ${current ? 'bg-selected text-ink' : 'bg-transparent text-ink-2 hover:bg-raised'} ${running || current ? '' : 'opacity-60'}`}
    >
      <Icon name="terminal" size={12} className="shrink-0 text-ink-3" />
      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: meta.color }} />
      <span className="flex-1 truncate">{label}</span>
      <span className="sr-only">, background command, {meta.label}</span>
      <span className="font-mono text-[9.5px] text-ink-3 shrink-0">{clockText(commandElapsed(c, now))}</span>
    </button>
  );
}
