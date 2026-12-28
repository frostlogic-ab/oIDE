import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AGENT_PROVIDER_LABELS, providerOf, type AgentEvent, type AgentSummary, type ArtifactMeta, type ArtifactUse, type BackgroundCommandInfo, type FileDiff } from '@oide/protocol';
import { Button, ContextMeter, EmptyState, Icon, Kbd, Spinner, Tabs, cn, contextFraction, contextPercent, modelFamily, subagentStatusMeta, tabPanelProps } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../../lib/bridge';
import { formatDuration, formatTokens } from '../../../lib/format';
import { projectName, useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { useVault } from '../../../stores/vault';
import { useVaultRequests } from '../../../stores/vaultRequests';
import { isSubagentActive, modelEffort, routeLabel, routingLine, subagentStatusText, subagentSummary, subagentTokenShare, timeline, tokenCount } from '../model/focus';
import { clockText } from '../../../lib/format';
import { subagentFiles } from '../model/transcript';
import { isVaultAsk } from '../model/vaultCall';
import { commandElapsed, commandLabel, commandStatusMeta, commandStatusText, isCommandRunning, splitCommands } from '../../../lib/background';
import { useSecondClock } from '../../../lib/useSecondClock';
import type { CommandStopState } from './BackgroundCommand';
import { InspectorPanelFrames, useInspectorPanels } from '../../../extensions/InspectorPanels';
import { useProjectExtensions } from '../../../extensions/useProjectExtensions';
import { useModelLabel } from '../modelLabel';
import { PlanWithComments } from './PlanComments';
import { ClosePanelButton, PANEL_ID } from './SidePanels';
import { ResizableAside } from '../../../components/ResizableAside';
import { PANELS } from '../../../lib/panels';
import { OnceTip } from '../../../components/OnceTip';
import { BoardLink } from '../../../components/CardLink';

import { TerminalTabs } from '../../../components/terminal/TerminalTabs';

/** `ext:<extension>::<panel id>`: an extension panel (`contributes.panels`, location "inspector"). */
export type InspectorTab = 'plan' | 'subs' | 'changes' | 'artifacts' | 'term' | `ext:${string}`;

export interface InspectorProps {
  agent: AgentSummary;
  /** Lead + subagent events held by the transcript (for artifact use and subagent files). */
  events: readonly AgentEvent[];
  subEvents: ReadonlyMap<string, AgentEvent[]>;
  tab: InspectorTab;
  onTab(tab: InspectorTab): void;
  now: number;
  stopRequested: ReadonlySet<string>;
  onOpenSubagent(id: string): void;
  onStopSubagent(id: string): void;
  /** Background commands (ADR 0054): Stop state per command id, Open and Stop (Stop asks first). */
  commandStops?: Readonly<Record<string, CommandStopState>>;
  onOpenCommand?(id: string): void;
  onStopCommand?(id: string): void;
  /** Opened over the session, where a narrow window has no room for it (SidePanels.tsx). */
  over?: boolean;
}

const ID = 'focus-insp';

export function Inspector({ agent, events, subEvents, tab, onTab, now, stopRequested, onOpenSubagent, onStopSubagent, commandStops, onOpenCommand, onStopCommand, over = false }: InspectorProps) {
  const [termMounted, setTermMounted] = useState(tab === 'term');
  useEffect(() => {
    if (tab === 'term') setTermMounted(true);
  }, [tab]);

  const tabsRef = useRef<HTMLDivElement>(null);
  // Over the session a shell must not hold the keyboard: it gets Esc and Tab, so this is the way out to the tabs.
  const leaveTerminal = (e: KeyboardEvent) => {
    if (e.key !== 'F6' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    tabsRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  };
  const extTabs = useInspectorPanels(agent, onTab, ID);
  const isExt = tab.startsWith('ext:');
  const subsCount = agent.subagents.length + agent.backgroundCommands.length;
  const tabs: Array<{ id: InspectorTab; label: string }> = [
    // The id stays `plan` (the tab's first name): saved state, tips and links use it.
    { id: 'plan', label: 'Details' },
    // Counts the subagents and the background commands both (the tab lists them together).
    { id: 'subs', label: `Subagents${subsCount ? ` ${subsCount}` : ''}` },
    { id: 'changes', label: 'Changes' },
    { id: 'artifacts', label: 'Artifacts' },
    { id: 'term', label: 'Terminal' },
    ...extTabs.map((t) => ({ id: t.id, label: t.label })),
  ];

  return (
    // A size container: at its default 340px and below the five tabs tighten their padding, and near the 300px
    // minimum their text too, so they stay on one row with "Subagents 99" and "Terminal" is never clipped.
    <ResizableAside
      panel={PANELS.focusInspector}
      id={PANEL_ID.inspector}
      aria-label="Inspector"
      className={cn(
        '@container flex flex-col bg-panel border-l border-line box-border min-h-0 @max-[1045px]/focus:absolute @max-[1045px]/focus:inset-y-0 @max-[1045px]/focus:right-0 @max-[1045px]/focus:z-30 @max-[1045px]/focus:max-w-full @max-[1045px]/focus:shadow-dialog phone:w-full! phone:border-l-0',
        !over && '@max-[1045px]/focus:hidden',
      )}
      handleClassName="@max-[1045px]/focus:hidden"
    >
      <div className="hidden @max-[1045px]/focus:flex shrink-0 h-11 items-center gap-2 pl-4 pr-1">
        <h2 className="m-0 flex-1 min-w-0 truncate text-[15px] font-semibold">Inspector</h2>
        {tab === 'term' && (
          <span className="flex items-center gap-1.5 text-[11.5px] text-ink-3 touch:hidden">
            <Kbd>F6</Kbd> leaves the terminal
          </span>
        )}
        <ClosePanelButton label="Close the inspector" className="@max-[1045px]/focus:flex" />
      </div>
      <div ref={tabsRef} className="px-2 @max-[339px]:px-1 pt-2 @max-[1045px]/focus:pt-0 border-b border-line">
        <Tabs
          tabs={tabs}
          value={tab}
          onChange={onTab}
          label="Inspector"
          idPrefix={ID}
          // Extension panels add tabs: tighter padding. The row wraps when it must, so every tab stays visible
          // (a hidden-scrollbar row clipped "Preview" past the panel edge at 1440 and 1100).
          className="flex-wrap"
          tabClassName={extTabs.length ? 'px-1' : '@max-[359px]:px-1 @max-[319px]:px-[3px] @max-[319px]:text-[11.5px]'}
        />
      </div>
      <OnceTip id="focus.inspector" anchorRef={tabsRef} placement="left" closeOnAnchorClick={false} title="Everything about this agent">
        Details is the overview: its plan (comment on it before you approve it), what it changed, and the board, project
        and CLI behind it. Subagents are its helpers, Changes the files it touched, Artifacts what it read or made, and
        Terminal a shell in its worktree.
      </OnceTip>
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col" hidden={tab === 'term' || isExt}>
        {tab === 'plan' && <DetailsPanel agent={agent} events={events} onTab={onTab} />}
        {tab === 'subs' && (
          <SubagentsPanel
            agent={agent}
            subEvents={subEvents}
            now={now}
            stopRequested={stopRequested}
            onOpen={onOpenSubagent}
            onStop={onStopSubagent}
            commandStops={commandStops}
            onOpenCommand={onOpenCommand}
            onStopCommand={onStopCommand}
          />
        )}
        {tab === 'changes' && <ChangesPanel agent={agent} />}
        {tab === 'artifacts' && <ArtifactsPanel agent={agent} events={events} />}
      </div>
      {termMounted && (
        <div {...tabPanelProps(ID, 'term')} onKeyDownCapture={over ? leaveTerminal : undefined} hidden={tab !== 'term'} className="flex-1 min-h-0 flex flex-col" style={tab !== 'term' ? { display: 'none' } : undefined}>
          {agent.worktreePath ? (
            // Several shells per agent, in its worktree (xterm loads with the first one shown).
            <TerminalTabs key={agent.id} group={`agent:${agent.id}`} label="Terminals in the agent's worktree" newCwd={agent.worktreePath} autoStart autoFocus={!over} visible={tab === 'term'} />
          ) : (
            <EmptyState icon="terminal" title="No worktree yet" description="The terminal opens in the agent's worktree once it has one." className="flex-1" />
          )}
        </div>
      )}
      <InspectorPanelFrames agent={agent} tabs={extTabs} tab={tab} idPrefix={ID} />
      {tab !== 'term' && !isExt && <AgentTools projectId={agent.projectId} />}
    </ResizableAside>
  );
}

function Panel({ id, children, className }: { id: InspectorTab; children: ReactNode; className?: string }) {
  return (
    <div {...tabPanelProps(ID, id)} className={`flex flex-col outline-none ${className ?? ''}`}>
      {children}
    </div>
  );
}

const SECTION = 'px-4 pt-2 pb-1 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

// ---------- Details ----------

/** One section of the Details tab: 24px below the one before it, as the design draws them. */
function DetailsSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const id = `${ID}-details-${title.toLowerCase().replaceAll(' ', '-')}`;
  return (
    <section aria-labelledby={id} className="pt-3 last:pb-2">
      <div className="flex items-center justify-between gap-2 min-h-7 pr-2.5">
        <h3 id={id} className={`${SECTION} m-0 !py-0`}>
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** The agent at a glance: how far its plan is, how much it changed, where the work came from, the artifacts it used. */
function DetailsPanel({ agent, events, onTab }: { agent: AgentSummary; events: readonly AgentEvent[]; onTab(tab: InspectorTab): void }) {
  const diff = agent.diff?.files ? agent.diff : undefined;
  return (
    <Panel id="plan">
      <DetailsSection title="Plan">
        {agent.todos.length === 0 && !agent.planText && <p className="m-0 px-4 py-1 text-[12px] text-ink-3">No plan yet.</p>}
        {agent.todos.length > 0 && <TodoList todos={agent.todos} />}
        {/* Select text to comment on it; the comments go to the agent together (PlanComments.tsx). */}
        {agent.planText && (
          <div className="pt-1.5">
            <PlanWithComments agent={agent} plan={agent.planText} />
          </div>
        )}
      </DetailsSection>
      <DetailsSection
        title="Changes"
        action={
          diff && (
            <button type="button" onClick={() => onTab('changes')} className="h-7 touch:h-11 px-1.5 border-0 rounded-sm bg-transparent text-[12px] text-link hover:text-link-hover hover:bg-raised">
              Open Changes
            </button>
          )
        }
      >
        {diff && (
          <p className="m-0 px-4 py-1 flex justify-between gap-2 text-[12.5px] text-ink-2">
            <span>{diff.files === 1 ? '1 file' : `${diff.files} files`}</span>{' '}
            <span className="font-mono text-[12px]">
              <span className="text-ok">+{diff.additions}</span> <span className="text-bad">−{diff.deletions}</span>
            </span>
          </p>
        )}
        <ChangesList agent={agent} />
      </DetailsSection>
      <DetailsSection title="Details">
        <DetailRows agent={agent} events={events} />
      </DetailsSection>
      <DetailsSection title="Artifacts in use">
        <ArtifactsList agent={agent} events={events} />
      </DetailsSection>
    </Panel>
  );
}

function TodoList({ todos }: { todos: AgentSummary['todos'] }) {
  return (
    <ul aria-label="Plan" className="m-0 list-none flex flex-col gap-2.5 px-4 py-1.5 text-[12.5px]">
      {todos.map((t, i) => {
        const done = t.status === 'completed';
        const current = t.status === 'in_progress';
        return (
          <li key={i} aria-current={current ? 'step' : undefined} className={`flex gap-[9px] items-start ${done ? 'text-ink-2' : current ? 'font-semibold text-ink' : 'text-ink-3'}`}>
            <span
              aria-hidden="true"
              className={`w-4 h-4 rounded-full box-border shrink-0 grid place-items-center border-[1.5px] ${done ? 'border-ok bg-ok text-on-accent' : current ? 'border-ink' : 'border-line-hover'}`}
            >
              {done && <Icon name="check" size={10} strokeWidth={3} />}
            </span>
            <span className="min-w-0 break-words">{t.content}</span>
            <span className="sr-only">({done ? 'done' : current ? 'in progress' : 'to do'})</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Where the work came from and what it runs on. A row only shows for what is known. */
function DetailRows({ agent, events }: Pick<InspectorProps, 'agent' | 'events'>) {
  const project = useProjects((s) => projectName(s.list, agent.projectId));
  const model = useModelLabel(agent);
  return (
    <dl className="m-0 px-4 py-1 flex flex-col gap-2 text-[12.5px]">
      {agent.autopilot && (
        <DetailRow label="Board">
          <BoardLink mark={agent.autopilot} />
        </DetailRow>
      )}
      <DetailRow label="Project">{project}</DetailRow>
      {/* On a phone only here: the header's line has no room for it. */}
      {agent.branch && (
        <DetailRow label="Branch">
          <span className="font-mono text-[12px]">{agent.branch}</span>
        </DetailRow>
      )}
      <DetailRow label="Runs on">
        {AGENT_PROVIDER_LABELS[providerOf(agent)]} · {model}
      </DetailRow>
      {/* 0 until the CLI's first report. */}
      {agent.contextUsed > 0 && <DetailRow label="Context">{contextPercent(contextFraction(agent.contextUsed, agent.contextWindow))}% full</DetailRow>}
      <VaultRow agent={agent} events={events} />
    </dl>
  );
}

/** What the agent may use from the Vault, once it has asked for something or was given it. */
function VaultRow({ agent, events }: Pick<InspectorProps, 'agent' | 'events'>) {
  const state = useVault((s) => s.status?.state);
  const { data } = useVaultRequests(state === 'unlocked');
  const asked = useMemo(() => events.some((e) => e.type === 'tool-use' && isVaultAsk(e.name)), [events]);
  // Its card is gone by now, but access for the project stays: that one is only for who it was given to.
  const alone = !!agent.autopilot || !!agent.schedule;
  const access = data?.access.filter(({ holder }) => (holder.kind === 'agent' ? holder.id === agent.id : holder.id === agent.projectId && (holder.unattended || !alone))) ?? [];
  if (!state || state === 'off' || state === 'none' || !(asked || agent.vaultWait || access.length)) return null;
  if (state === 'locked') return <DetailRow label="Vault">Locked</DetailRow>;
  if (!data) return null;
  if (!access.length) return <DetailRow label="Vault">No access given</DetailRow>;
  return (
    <DetailRow label="Vault">
      <ul className="m-0 p-0 list-none flex flex-col gap-0.5">
        {access.map((a) => (
          <li key={a.id}>
            {data.entries.find((e) => e.id === a.entry)?.name ?? 'An entry'}, <span className="text-ink-3">{a.how === 'once' ? 'once' : a.how === 'session' ? 'this session' : a.holder.kind === 'project' ? `always, by ${a.holder.name}’s access` : 'always'}</span>
          </li>
        ))}
      </ul>
    </DetailRow>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="shrink-0 text-ink-3">{label}</dt>
      <dd className="m-0 min-w-0 text-right break-words text-ink">{children}</dd>
    </div>
  );
}

// ---------- Subagents ----------

function SubagentsPanel({
  agent,
  subEvents,
  now,
  stopRequested,
  onOpen,
  onStop,
  commandStops,
  onOpenCommand,
  onStopCommand,
}: {
  agent: AgentSummary;
  subEvents: ReadonlyMap<string, AgentEvent[]>;
  now: number;
  stopRequested: ReadonlySet<string>;
  onOpen(id: string): void;
  onStop(id: string): void;
  commandStops?: Readonly<Record<string, CommandStopState>>;
  onOpenCommand?(id: string): void;
  onStopCommand?(id: string): void;
}) {
  const subs = agent.subagents;
  const commands = agent.backgroundCommands.length ? (
    <BackgroundCommandsSection commands={agent.backgroundCommands} stops={commandStops} onOpen={onOpenCommand} onStop={onStopCommand} />
  ) : null;
  if (!subs.length) {
    return (
      <Panel id="subs" className={commands ? 'gap-3 px-4 py-3.5' : undefined}>
        {commands ?? <EmptyState icon="subagents" title="No subagents" description="When this agent hands a task to a subagent, it shows here with its own transcript and context." className="py-10" />}
      </Panel>
    );
  }
  const summary = subagentSummary(subs);
  const { bars, spanMs } = timeline(agent.createdAt, subs, now);
  const share = Math.round(subagentTokenShare(agent) * 100);
  const mins = Math.max(1, Math.round(spanMs / 60_000));
  return (
    <Panel id="subs" className="gap-3 px-4 py-3.5">
      <span className="text-[12.5px] text-ink-2">
        {summary.total}
        {summary.parts.map((p, i) => (
          <span key={i}>
            {' · '}
            <span className={p.warn ? 'text-warn' : undefined}>{p.text}</span>
          </span>
        ))}
      </span>
      <span className="text-[11.5px] text-ink-3 leading-[1.5]">{routingLine(agent.model, subs)}</span>

      <div role="img" aria-label={`Timeline of subagents over this agent's ${mins} minutes`} className="flex flex-col gap-[5px] p-2.5 rounded-[10px] border border-line-2 bg-card">
        <div className="flex items-center gap-2 text-[10.5px] text-ink-3">
          <span className="w-[92px] truncate">Lead · {modelFamily(agent.model)}</span>
          <span className="flex-1 h-1.5 rounded-[3px] bg-[#4A5568]" />
        </div>
        {subs.map((s, i) => (
          <div key={s.id} className="flex items-center gap-2 text-[10.5px] text-ink-2">
            <span className="w-[92px] truncate">{s.name}</span>
            <span className="flex-1 h-1.5 rounded-[3px] bg-line-6 relative">
              <span className="absolute top-0 bottom-0 rounded-[3px]" style={{ left: `${bars[i]!.left}%`, width: `${bars[i]!.width}%`, background: subagentStatusMeta(s.status).color }} />
            </span>
          </div>
        ))}
        <div className="font-mono flex justify-between pl-[100px] text-[10px] text-ink-3">
          <span>0m</span>
          <span>{formatDuration(spanMs / 2)}</span>
          <span>now {formatDuration(spanMs)}</span>
        </div>
      </div>

      {subs.map((s) => {
        const meta = subagentStatusMeta(s.status);
        const need = s.status === 'needs-permission';
        const requested = stopRequested.has(s.id);
        return (
          <div key={s.id} className={`flex flex-col gap-2 p-2.5 rounded-[10px] border ${need ? 'border-warn-line bg-warn-bg' : 'border-line-2 bg-card'}`}>
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="w-[7px] h-[7px] rounded-full" style={{ background: meta.color }} />
              <span className="flex-1 font-semibold text-[12.5px] truncate">{s.name}</span>
              <ContextMeter used={contextFraction(s.contextUsed ?? 0, s.contextWindow ?? agent.contextWindow)} color="var(--color-accent)" />
            </div>
            <span className="text-[11.5px] text-ink-3">
              {modelEffort(s, ', ')} · routed as {routeLabel(s)}
            </span>
            <span className="text-[11.5px]" style={{ color: meta.color }}>
              {subagentStatusText(s, now)} ·{' '}
              <span className="text-ink-3">
                {formatTokens(tokenCount(s.usage))} tokens · {subagentFiles(subEvents.get(s.id) ?? [])}
              </span>
            </span>
            <div className="flex gap-1.5">
              <Button size={28} className="!h-[26px] !px-[9px] !text-[11.5px]" onClick={() => onOpen(s.id)} aria-label={`Open subagent ${s.name}`}>
                Open
              </Button>
              {isSubagentActive(s) && (
                <Button
                  size={28}
                  variant="danger"
                  className="!h-[26px] !px-[9px] !text-[11.5px]"
                  disabled={requested}
                  onClick={() => onStop(s.id)}
                  aria-label={`Stop subagent ${s.name}`}
                  title="Takes effect at its next tool call"
                >
                  {requested ? 'Stopping…' : 'Stop'}
                </Button>
              )}
            </div>
          </div>
        );
      })}
      <span className="text-[11.5px] text-ink-3">Subagents have used {share}% of this agent's tokens so far.</span>
      {commands}
    </Panel>
  );
}

/** The commands the agent left running in the background (ADR 0054), running first, with Open and Stop. */
function BackgroundCommandsSection({
  commands,
  stops,
  onOpen,
  onStop,
}: {
  commands: readonly BackgroundCommandInfo[];
  stops?: Readonly<Record<string, CommandStopState>>;
  onOpen?(id: string): void;
  onStop?(id: string): void;
}) {
  const { running, finished } = splitCommands(commands);
  const now = useSecondClock(running.length > 0);
  return (
    <section aria-label="Background commands" className="flex flex-col gap-2">
      <h3 className="m-0 pt-1 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">Background commands</h3>
      {[...running, ...finished].map((c) => {
        const meta = commandStatusMeta(c.status);
        const label = commandLabel(c);
        const live = isCommandRunning(c);
        const stopping = stops?.[c.id]?.pending || c.stopRequested;
        return (
          <div key={c.id} className={`flex flex-col gap-1.5 p-2.5 rounded-[10px] border border-line-2 bg-card ${live ? '' : 'opacity-70'}`}>
            <div className="flex items-center gap-2 min-w-0">
              <Icon name="terminal" size={13} className="text-ink-3 shrink-0" />
              <span aria-hidden="true" className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: meta.color }} />
              <span className="flex-1 font-semibold text-[12.5px] truncate" title={c.command}>
                {label}
              </span>
              <span className="font-mono text-[10.5px] text-ink-3 shrink-0">{clockText(commandElapsed(c, now))}</span>
            </div>
            <span className="font-mono text-[11px] text-ink-3 truncate" title={c.command}>
              {c.command}
            </span>
            <span className="text-[11.5px]" style={{ color: meta.color }}>
              {commandStatusText(c, now)}
            </span>
            {stops?.[c.id]?.error && <span className="text-[11.5px] text-bad">{stops[c.id]!.error}</span>}
            <div className="flex gap-1.5">
              {onOpen && (
                <Button size={28} className="!h-[26px] !px-[9px] !text-[11.5px]" onClick={() => onOpen(c.id)} aria-label={`Open background command ${label}`}>
                  Open
                </Button>
              )}
              {live && onStop && (
                <Button size={28} variant="danger" className="!h-[26px] !px-[9px] !text-[11.5px]" disabled={stopping} onClick={() => onStop(c.id)} aria-label={`Stop background command ${label}`}>
                  {stopping ? 'Stopping…' : 'Stop'}
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}

// ---------- Changes ----------

function ChangesPanel({ agent }: { agent: AgentSummary }) {
  return (
    <Panel id="changes">
      <div className={`${SECTION} pt-3.5`}>Changed files</div>
      <ChangesList agent={agent} showReviewAll />
    </Panel>
  );
}

function ChangesList({ agent, showReviewAll }: { agent: AgentSummary; showReviewAll?: boolean }) {
  const [files, setFiles] = useState<FileDiff[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const diffKey = `${agent.diff?.files ?? 0}:${agent.diff?.additions ?? 0}:${agent.diff?.deletions ?? 0}`;
  const [bump, setBump] = useState(0);

  useEffect(() => oide.on('git.changed', ({ projectId }) => projectId === agent.projectId && setBump((n) => n + 1)), [agent.projectId]);
  useEffect(() => {
    let cancelled = false;
    invokeOr('git.diff', { agentId: agent.id }, [] as FileDiff[]).then(
      (f) => !cancelled && (setFiles(f), setError(null)),
      (err: unknown) => !cancelled && setError(ipcErrorMessage(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [agent.id, diffKey, bump]);

  return (
    <>
      {error && <div className="px-4 py-2 text-[12px] text-bad">{error}</div>}
      {!files && !error && (
        <div className="px-4 py-3">
          <Spinner size={14} />
        </div>
      )}
      {files?.length === 0 && <div className="px-4 py-2 text-[12px] text-ink-3">No changes in this worktree yet.</div>}
      <ul className="m-0 p-0 px-2.5 pb-3 list-none font-mono flex flex-col gap-0.5 text-[11.5px]">
        {files?.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              onClick={() => navigate('review', { agentId: agent.id, path: f.path })}
              title={`Open ${f.path} in Review`}
              className="w-full flex gap-2 p-1.5 touch:min-h-11 touch:items-center border-0 rounded-sm bg-transparent text-ink-2 text-left font-mono text-[11.5px] hover:bg-raised"
            >
              <span className="flex-1 min-w-0 truncate">{f.path}</span>
              {f.additions > 0 && <span className="text-ok">+{f.additions}</span>}
              {f.deletions > 0 && <span className="text-bad">−{f.deletions}</span>}
              {f.additions === 0 && f.deletions === 0 && <span className="text-ink-3">{f.status}</span>}
            </button>
          </li>
        ))}
      </ul>
      {showReviewAll && files && files.length > 0 && (
        <div className="px-4 pb-3">
          <Button size={28} onClick={() => navigate('review', { agentId: agent.id })}>
            Review all changes
          </Button>
        </div>
      )}
    </>
  );
}

// ---------- Artifacts ----------

const ARTIFACT_TOOLS: Record<string, ArtifactUse['op']> = {
  mcp__oide__artifacts_read: 'read',
  mcp__oide__artifacts_write: 'write',
  mcp__oide__artifacts_create: 'create',
};

/** Artifact ids this agent touched, from its oIDE MCP tool calls (fallback when main has no uses log). */
export function artifactUsesFromEvents(events: readonly AgentEvent[]): Map<string, Set<ArtifactUse['op']>> {
  const out = new Map<string, Set<ArtifactUse['op']>>();
  for (const e of events) {
    if (e.type !== 'tool-use') continue;
    const op = ARTIFACT_TOOLS[e.name];
    const id = e.input && typeof e.input === 'object' ? (e.input as Record<string, unknown>).id : undefined;
    if (!op || typeof id !== 'string') continue;
    if (!out.has(id)) out.set(id, new Set());
    out.get(id)!.add(op);
  }
  return out;
}

function ArtifactsPanel({ agent, events }: { agent: AgentSummary; events: readonly AgentEvent[] }) {
  return (
    <Panel id="artifacts">
      <div className={`${SECTION} pt-3.5`}>Artifacts in use</div>
      <ArtifactsList agent={agent} events={events} />
    </Panel>
  );
}

function ArtifactsList({ agent, events }: { agent: AgentSummary; events: readonly AgentEvent[] }) {
  const [list, setList] = useState<ArtifactMeta[] | null>(null);
  const [uses, setUses] = useState<Record<string, ArtifactUse[]>>({});
  const fromEvents = useMemo(() => artifactUsesFromEvents(events), [events]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const all = await invokeOr('artifacts.list', { projectId: agent.projectId }, [] as ArtifactMeta[]).catch(() => [] as ArtifactMeta[]);
      const u = all.length ? await invokeOr('artifacts.uses', { ids: all.map((a) => a.id).slice(0, 500) }, {} as Record<string, ArtifactUse[]>).catch(() => ({})) : {};
      if (!cancelled) {
        setList(all);
        setUses(u);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [agent.projectId, agent.id]);

  const used = useMemo(() => {
    if (!list) return null;
    return list
      .map((a) => {
        const ops = new Set<ArtifactUse['op']>(fromEvents.get(a.id) ?? []);
        for (const u of uses[a.id] ?? []) if (u.agentId === agent.id) ops.add(u.op);
        return { a, ops: [...ops].filter((o) => o !== 'list') };
      })
      .filter((x) => x.ops.length > 0);
  }, [list, uses, fromEvents, agent.id]);

  return (
    <>
      {!used && (
        <div className="px-4 py-3">
          <Spinner size={14} />
        </div>
      )}
      {used?.length === 0 && <div className="px-4 py-2 text-[12px] text-ink-3">This agent has not used any artifacts. Attach one from the composer.</div>}
      <ul className="m-0 list-none flex flex-col gap-2 px-4 pt-1 pb-3">
        {used?.map(({ a, ops }) => (
          <li key={a.id}>
            <button
              type="button"
              onClick={() => navigate('artifacts', { artifactId: a.id })}
              className="w-full flex gap-2.5 items-center p-2 border border-line-2 rounded-[10px] bg-card text-left text-ink hover:border-line-hover"
            >
              <ArtifactThumb kind={a.kind} />
              <span className="flex flex-col gap-0.5 min-w-0">
                <span className="font-semibold truncate">{a.title}</span>
                <span className="text-[11.5px] text-ink-3">
                  {a.kind === 'design' ? 'Design' : a.kind === 'doc' ? 'Doc' : a.kind === 'board' ? 'Board' : 'Whiteboard'} · {ops.join(', ')}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function ArtifactThumb({ kind }: { kind: ArtifactMeta['kind'] }) {
  if (kind === 'whiteboard') {
    return (
      <span aria-hidden="true" className="w-[50px] h-9 rounded-sm bg-raised relative shrink-0">
        <span className="absolute left-[5px] top-[11px] w-[15px] h-3 border-[1.5px] border-link rounded-[3px]" />
        <span className="absolute left-5 top-[17px] w-2.5 h-[1.5px] bg-ink-4" />
        <span className="absolute left-[30px] top-[11px] w-[15px] h-3 border-[1.5px] border-ok rounded-sm" />
      </span>
    );
  }
  if (kind === 'doc') {
    return (
      <span aria-hidden="true" className="w-[50px] h-9 rounded-sm bg-raised flex flex-col gap-[3px] p-[6px] box-border shrink-0">
        <span className="h-[3px] w-3/4 bg-line-3 rounded-[2px]" />
        <span className="h-[3px] w-full bg-line-5 rounded-[2px]" />
        <span className="h-[3px] w-2/3 bg-line-5 rounded-[2px]" />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="w-[50px] h-9 rounded-sm bg-raised flex gap-[3px] p-[5px] box-border shrink-0">
      <span className="w-[30%] bg-line-3 rounded-[2px]" />
      <span className="flex-1 bg-line-5 rounded-[2px]" />
    </span>
  );
}

// ---------- Agent tools ----------

function AgentTools({ projectId }: { projectId: string }) {
  const { data } = useProjectExtensions(projectId);
  const enabled = data ? data.installed.filter((e) => data.on.has(e.id)) : [];
  return (
    <div className="px-4 py-3 border-t border-line flex flex-col gap-2">
      <span className="text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">Agent tools</span>
      <div className="flex gap-1.5 flex-wrap touch:items-center">
        {enabled.map((e) => (
          <span key={e.id} className="px-2 py-[3px] rounded-sm bg-selected text-[12px] text-ink-2">
            {e.displayName}
          </span>
        ))}
        <button type="button" onClick={() => navigate('marketplace', {})} className="px-2 py-[3px] touch:min-h-11 rounded-sm border border-dashed border-line-hover bg-transparent text-[12px] text-ink-2 hover:bg-raised">
          + Marketplace
        </button>
      </div>
    </div>
  );
}
