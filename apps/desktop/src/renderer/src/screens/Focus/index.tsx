/**
 * Focus: one agent in depth (docs/wiki/raw/design/Focus.dc.html, docs/wiki/pages/screen-focus.md).
 *
 *   [Agents on the line 216] [Session: header · transcript · what it asks · composer] [Inspector 300–340]
 *
 * Without the room for that, the panels open over the session from its header (components/SidePanels.tsx).
 *
 * The transcript is the agent's full event log (`agents.events`, paged backwards) plus the live
 * tail, virtualized. Selecting a subagent (route param `subagentId`) shows its own transcript:
 * events tagged with its Task tool_use id.
 */
import './focus.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { goalEditable, type AgentSummary, type PermissionMode, type SubagentInfo } from '@oide/protocol';
import { Button, EmptyState, contextFraction } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { useKeymapScope, useShortcutLabel } from '../../lib/useKeymap';
import { INTERRUPTED_PERMISSION_NOTE, isNeedsYou, nextNeedOfKind, stepAgent, useAgent, useAgentsInScope } from '../../stores/agents';
import { deleteAgentPermanently, unarchiveAgent, useArchive } from '../../stores/archive';
import { useCli } from '../../stores/cli';
import { projectName as nameOf, useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSetting } from '../../stores/settings';
import { vaultCallWaits, waitsForVault } from '../../stores/vaultRequests';
import { toast } from '../../stores/ui';
import { copyTranscript, renameAgent, runAgain, stopSubagent, worktreeAction } from './actions';
import { CardChangeNote, StoppedForNote } from '../../components/CardChangeNote';
import { WorktreeRecreatedNote, archivedResumeNote } from '../../components/WorktreeRecreatedNote';
import { BudgetNote } from '../../components/BudgetNote';
import { AgentList, type AgentListGroup } from './components/AgentList';
import { AutoBlockedBanner } from './components/AutoBlockedBanner';
import { CompactDialog } from './components/CompactDialog';
import { AskCard } from './components/AskCard';
import { Composer, type ComposerHandle } from './components/Composer';
import { usePhoneDock } from './components/phoneDock';
import { Inspector, type InspectorTab } from './components/Inspector';
import { BackgroundCommandView, StopCommandDialog, type CommandStopState } from './components/BackgroundCommand';
import { commandLabel, commandsByToolUse } from '../../lib/background';
import { lineGroups, placeOf, type LineMark } from '../../lib/line';
import { trackFocusNextNeedsYou } from '../../lib/telemetry';
import { QueuedGoal } from './components/QueuedGoal';
import type { RowContext, ViewRow } from './components/rows';
import { LeadHeader, SubagentHeader, type NeedsYouNext } from './components/SessionHeader';
import { SidePanelsProvider, useSidePanels, useSidePanelsContext } from './components/SidePanels';
import { Streaming } from './components/Streaming';
import { isVideoExport, VIDEO_REPLY_PLACEHOLDER } from '../Wall/logic';
import { useArchiveAgent } from '../Wall/components/VideoTakes';
import { useWall } from '../Wall/wallState';
import { Transcript, type TranscriptHandle } from './components/Transcript';
import { DEFAULT_SLASH_COMMANDS, modeChoices, nextMode, type ModeChoice } from './model/focus';
import { loadOlder, useHeldHistory, useTranscriptHistory } from './model/history';
import { buildRows, eventsFor, groupByParent, reportedSlashCommands } from './model/transcript';

const EMPTY_SUBS: Record<string, SubagentInfo> = {};

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export default function FocusScreen() {
  const route = useRouter((s) => s.route);
  const agentId = route.screen === 'focus' ? route.params.agentId : undefined;
  const subagentId = route.screen === 'focus' ? route.params.subagentId : undefined;
  const commandId = route.screen === 'focus' ? route.params.commandId : undefined;
  const live = useAgent(agentId);
  // Not on the Wall: maybe archived (opens read-only, transcript from the database).
  const archived = useArchive((s) => (agentId && !live ? s.byId[agentId] : undefined));
  const [lookedUp, setLookedUp] = useState<string | null>(null);
  useEffect(() => {
    if (!agentId || live || archived) return;
    let cancelled = false;
    void useArchive
      .getState()
      .fetchOne(agentId)
      .finally(() => !cancelled && setLookedUp(agentId));
    return () => {
      cancelled = true;
    };
  }, [agentId, live, archived]);
  const agent = live ?? archived;
  // A subagent id the agent does not have (stale link, mistyped id) falls back to the lead view.
  const unknownSub = !!agent && !!subagentId && !agent.subagents.some((s) => s.id === subagentId);
  const unknownCommand = !!agent && !!commandId && !agent.backgroundCommands.some((c) => c.id === commandId);
  const scope = useScope((s) => s.scope);
  const inScope = useAgentsInScope(scope);
  const groups = useMemo<AgentListGroup[]>(() => {
    // The agent on screen stays listed even when it is outside the project scope, or not on the line (a reviewer, an archived one).
    const onLine = lineGroups(agent && !inScope.some((a) => a.id === agent.id) ? [...inScope, agent] : inScope);
    return agent && !onLine.some((g) => g.agents.some((a) => a.id === agent.id)) ? [{ agents: [agent] }, ...onLine] : onLine;
  }, [inScope, agent]);
  /** What J, K and N walk: the list from top to bottom. */
  const list = useMemo(() => groups.flatMap((g) => g.agents), [groups]);
  const othersNeed = useMemo(() => list.filter((a) => a.id !== agentId && isNeedsYou(a)).length, [list, agentId]);
  // What the open agent needed last. It stays after the answer, so N goes on to the next one of the same kind.
  const lastNeed = useRef<{ id: string; mark: LineMark } | undefined>(undefined);
  useEffect(() => {
    if (agent && isNeedsYou(agent)) lastNeed.current = { id: agent.id, mark: placeOf(agent).mark };
  }, [agent]);
  // The header starts afresh per agent, so the keyboard focus goes along to the next one's button.
  const nextButton = useRef<HTMLButtonElement>(null);
  const focusNextButton = useRef(false);
  useEffect(() => {
    if (focusNextButton.current) nextButton.current?.focus();
    focusNextButton.current = false;
  }, [agentId]);
  const projects = useProjects((s) => s.list);
  const projectName = useCallback((id: string) => nameOf(projects, id), [projects]);
  const warnAt = useSetting((s) => s.agents.contextWarnAt, undefined);
  const dangerAt = useSetting((s) => s.agents.contextSuggestCompactAt, undefined);
  // Allow Bypass and the auto mode belong to the CLI the agent runs on (ADR 0030, ADR 0040).
  const agy = agent?.provider === 'antigravity';
  const codex = agent?.provider === 'codex';
  const allowBypass = useSetting((s) => (agy ? s.antigravity.allowBypass : codex ? s.codex.allowBypass : s.claude.allowBypass), false);
  const claudeHasAuto = useCli((s) => s.info?.features['mode:auto']);
  const hasAuto = agy || codex ? true : claudeHasAuto;
  const cliLabel = agy ? 'Antigravity' : codex ? 'Codex' : 'Claude Code';
  const { replace, navigate } = useRouter.getState();
  // The Agents screen keeps its view while Focus is open, so Back returns to the one the person left.
  const backLabel = useWall((s) => (s.view === 'line' ? 'The line' : 'Back to wall'));
  const back = useCallback(() => navigate('wall'), [navigate]);
  const stops = useStops(agent);

  useEffect(() => {
    if ((unknownSub || unknownCommand) && agentId) replace('focus', { agentId });
  }, [unknownSub, unknownCommand, agentId, replace]);

  const labels = {
    next: useShortcutLabel('agent.next'),
    prev: useShortcutLabel('agent.prev'),
    needs: useShortcutLabel('agent.nextNeedsYou'),
    back: useShortcutLabel('view.back'),
    mode: useShortcutLabel('agent.cycleMode'),
  };

  const selectAgent = useCallback((id: string) => replace('focus', { agentId: id }), [replace]);
  const go = (a: AgentSummary | undefined) => a && selectAgent(a.id);
  const panels = useSidePanels(agentId);
  const selectSub = useCallback((id: string | undefined) => agentId && replace('focus', id ? { agentId, subagentId: id } : { agentId }), [agentId, replace]);
  const selectCommand = useCallback((id: string) => agentId && replace('focus', { agentId, commandId: id }), [agentId, replace]);

  // Picked in a panel: when that lies over the session it closes, also on what is open already.
  const { close: closePanel } = panels;
  const inPanel = useMemo(() => {
    const thenClose =
      <T,>(select: (id: T) => void) =>
      (id: T) => {
        select(id);
        closePanel();
      };
    return { selectAgent: thenClose(selectAgent), selectSub: thenClose(selectSub), selectCommand: thenClose(selectCommand) };
  }, [selectAgent, selectSub, selectCommand, closePanel]);

  const autoOk = hasAuto !== false;
  const modes = useMemo(() => modeChoices({ allowBypass, hasAuto: autoOk, cliLabel }), [allowBypass, autoOk, cliLabel]);
  const agentKey = agent?.id;
  const currentMode = agent?.mode;
  const setMode = useCallback(
    (mode: PermissionMode) => {
      if (!agentKey) return;
      oide.invoke('agents.setMode', { agentId: agentKey, mode }).catch((err: unknown) => toast(ipcErrorMessage(err), 'error'));
    },
    [agentKey],
  );
  const cycleMode = useCallback(() => {
    if (currentMode) setMode(nextMode(currentMode, { allowBypass, hasAuto: autoOk, cliLabel }));
  }, [currentMode, setMode, allowBypass, autoOk, cliLabel]);

  const goNextNeed = (via: 'button' | 'key') => {
    const kind = lastNeed.current?.id === agentId ? lastNeed.current?.mark : undefined;
    const next = nextNeedOfKind(list, agentId, kind, (a) => placeOf(a).mark);
    if (!next) return;
    focusNextButton.current = via === 'button';
    trackFocusNextNeedsYou(via, placeOf(next).mark === kind);
    selectAgent(next.id);
  };

  useKeymapScope('focus', {
    'agent.next': () => go(stepAgent(list, agentId, 1)),
    'agent.prev': () => go(stepAgent(list, agentId, -1)),
    'agent.nextNeedsYou': () => goNextNeed('key'),
    'view.back': back,
    // Shift+Tab cycles the mode only when nothing has focus; otherwise it moves focus back as usual.
    // In the composer it is handled by the composer itself (as in the CLI).
    'agent.cycleMode': () => {
      const el = document.activeElement;
      if (el && el !== document.body) return false;
      cycleMode();
    },
  });

  if (agentId && !agent && lookedUp !== agentId) return null;
  if (!agentId || !agent) {
    return (
      <EmptyState
        icon="agents"
        title={agentId ? 'This agent is gone' : 'No agent selected'}
        description="Pick an agent on the wall to see it in depth."
        action={
          <Button variant="primary" size={32} onClick={back}>
            {backLabel}
          </Button>
        }
        className="flex-1"
      />
    );
  }

  const openSub = unknownSub || commandId ? undefined : subagentId;
  const openCommand = unknownCommand ? undefined : commandId;
  return (
    <SidePanelsProvider value={panels}>
      {/* The screen's size container: the panels' layouts follow its width (SidePanels.tsx). */}
      <div className="@container/focus relative flex-1 min-w-0 min-h-0 flex">
        {/* Outside the body, which starts afresh per agent: the list keeps its scroll position and its keyboard focus. */}
        <AgentList
          groups={groups}
          currentId={agent.id}
          subagentId={openSub}
          commandId={openCommand}
          backLabel={backLabel}
          onBack={back}
          onSelect={inPanel.selectAgent}
          onSelectSubagent={inPanel.selectSub}
          onStopSubagent={stops.stopSub}
          stopRequested={stops.stopRequested}
          onSelectCommand={inPanel.selectCommand}
          onStopCommand={stops.askStopCommand}
          labels={labels}
          over={panels.open === 'list'}
        />
        <FocusBody
          key={agent.id}
          agent={agent}
          subagentId={openSub}
          commandId={openCommand}
          stops={stops}
          projectName={projectName}
          warnAt={warnAt}
          dangerAt={dangerAt}
          labels={labels}
          needs={{ count: othersNeed, shortcut: labels.needs, onNext: () => goNextNeed('button'), buttonRef: nextButton }}
          onSelectSub={selectSub}
          onSelectCommand={selectCommand}
          inInspector={inPanel}
          onBack={back}
          onCycleMode={cycleMode}
          modes={modes}
          onSetMode={setMode}
        />
      </div>
    </SidePanelsProvider>
  );
}

/** Stops of the open agent's subagents and background commands (ADR 0054), asked from the list, the headers or the Inspector. */
interface Stops {
  /** Subagents a stop was already sent to. */
  stopRequested: ReadonlySet<string>;
  stopSub(subagentId: string): void;
  /** The command waiting on "Stop this command?", and each Stop's state. */
  confirmStop: string | null;
  commandStops: Readonly<Record<string, CommandStopState>>;
  askStopCommand(commandId: string): void;
  cancelStopCommand(): void;
  stopCommand(): void;
}

const NO_STOPS = { stopRequested: new Set<string>(), confirmStop: null, commandStops: {} } satisfies Pick<Stops, 'stopRequested' | 'confirmStop' | 'commandStops'>;

function useStops(agent: AgentSummary | undefined): Stops {
  const [state, setState] = useState<Pick<Stops, 'stopRequested' | 'confirmStop' | 'commandStops'>>(NO_STOPS);
  const agentId = agent?.id;
  // Another agent starts afresh; reset while rendering, so its first paint never shows the last one's dialog.
  const [of, setOf] = useState(agentId);
  if (of !== agentId) {
    setOf(agentId);
    setState(NO_STOPS);
  }

  const stopSub = (id: string) => {
    if (!agent) return;
    setState((s) => ({ ...s, stopRequested: new Set([...s.stopRequested, id]) }));
    void stopSubagent(agent.id, { id, name: agent.subagents.find((x) => x.id === id)?.name }).then((ok) => {
      if (!ok) setState((s) => ({ ...s, stopRequested: new Set([...s.stopRequested].filter((x) => x !== id)) }));
    });
  };

  const stopCommand = () => {
    const id = state.confirmStop;
    setState((s) => ({ ...s, confirmStop: null }));
    if (!id || !agent) return;
    const name = commandLabel(agent.backgroundCommands.find((c) => c.id === id) ?? { command: 'the command' });
    const done = (stop: CommandStopState) => setState((s) => ({ ...s, commandStops: { ...s.commandStops, [id]: stop } }));
    done({ pending: true });
    oide.invoke('agents.stopBackgroundCommand', { agentId: agent.id, commandId: id }).then(
      (r) => {
        if (r.outcome === 'failed') {
          const error = r.message ?? 'The CLI did not stop it; it is still running.';
          done({ error });
          toast(`Could not stop ${name}: ${error}`, 'error');
        } else {
          done({});
          toast(r.outcome === 'already_ended' ? `${name} had already ended.` : `Stopped ${name}. The agent keeps running.`, 'info');
        }
      },
      (err: unknown) => {
        const error = ipcErrorMessage(err);
        done({ error });
        toast(`Could not stop ${name}: ${error}`, 'error');
      },
    );
  };

  return {
    ...state,
    stopSub,
    stopCommand,
    askStopCommand: (confirmStop) => setState((s) => ({ ...s, confirmStop })),
    cancelStopCommand: () => setState((s) => ({ ...s, confirmStop: null })),
  };
}

interface BodyProps {
  agent: AgentSummary;
  subagentId?: string;
  commandId?: string;
  stops: Stops;
  projectName(id: string): string;
  warnAt?: number;
  dangerAt?: number;
  labels: { next: string; prev: string; needs: string; back: string; mode: string };
  needs: NeedsYouNext;
  onSelectSub(id: string | undefined): void;
  onSelectCommand(id: string): void;
  /** The same two, from the Inspector. */
  inInspector: { selectSub(id: string): void; selectCommand(id: string): void };
  onBack(): void;
  onCycleMode(): void;
  modes: readonly ModeChoice[];
  onSetMode(mode: PermissionMode): void;
}

function FocusBody({ agent, subagentId, commandId, stops, projectName, warnAt, dangerAt, labels, needs, onSelectSub, onSelectCommand, inInspector, onBack, onCycleMode, modes, onSetMode }: BodyProps) {
  useTranscriptHistory(agent.id);
  const projectTrusted = useProjects((s) => s.list.find((p) => p.id === agent.projectId)?.trusted);
  const { events, hasMore, loading } = useHeldHistory(agent.id);
  const now = useNow();
  const [tab, setTab] = useState<InspectorTab>(agent.subagents.length || agent.backgroundCommands.some((c) => c.status === 'running') ? 'subs' : 'plan');
  const panels = useSidePanelsContext();
  const showTab = (to: InspectorTab) => {
    setTab(to);
    panels?.show('inspector');
  };
  const [compactOpen, setCompactOpen] = useState(false);
  // A video export session asks before it closes and says where its takes stay (ADR 0052).
  const { archive: archiveVideoOrAgent, dialog: archiveDialog } = useArchiveAgent(agent);
  const { stopRequested, stopSub, confirmStop, commandStops } = stops;
  const command = commandId ? agent.backgroundCommands.find((c) => c.id === commandId) : undefined;
  const commandStarter = command?.subagentId ? agent.subagents.find((s) => s.id === command.subagentId) : undefined;
  // Only the launch ids matter to the transcript rows: a new output tail must not re-render them.
  const commandKey = agent.backgroundCommands.map((c) => `${c.toolUseId}=${c.id}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the launch ids only (commandKey)
  const commandByToolUse = useMemo(() => commandsByToolUse(agent.backgroundCommands), [commandKey]);

  const subs = useMemo(() => Object.fromEntries(agent.subagents.map((s) => [s.id, s])) as Record<string, SubagentInfo>, [agent.subagents]);
  const sub = subagentId ? subs[subagentId] : undefined;
  const subEvents = useMemo(() => groupByParent(events), [events]);
  const leadEvents = useMemo(() => eventsFor(events), [events]);
  const leadRows = useMemo(() => buildRows(leadEvents), [leadEvents]);
  const ownSubEvents = subagentId ? subEvents.get(subagentId) : undefined;
  const rows = useMemo<ViewRow[]>(() => {
    if (!subagentId) return leadRows;
    const inner = buildRows(ownSubEvents ?? []);
    return [
      { kind: 'sub-intro', key: `intro:${subagentId}`, seq: -1, v: 0, task: sub?.task ?? '' },
      ...inner,
      { kind: 'sub-outro', key: `outro:${subagentId}`, seq: Number.MAX_SAFE_INTEGER, v: sub?.status === 'done' ? 1 : 0, done: sub?.status === 'done', report: sub?.report },
    ];
  }, [subagentId, leadRows, ownSubEvents, sub?.task, sub?.status, sub?.report]);

  const commands = useMemo(() => reportedSlashCommands(leadEvents) ?? [...DEFAULT_SLASH_COMMANDS], [leadEvents]);
  const pending = agent.pendingPermission;
  const vaultWaits = vaultCallWaits(agent);

  const ctx = useMemo<RowContext>(
    () => ({
      agentId: agent.id,
      subagents: agent.subagents.length ? subs : EMPTY_SUBS,
      subEvents,
      pendingToolUseId: pending?.toolUseId,
      waitsForVault: vaultWaits,
      autoBlockedToolUseId: agent.autoBlocked?.last.toolUseId,
      now,
      onOpenSubagent: (id) => onSelectSub(id),
      onOpenReview: () => useRouter.getState().navigate('review', { agentId: agent.id }),
      commandByToolUse,
      onOpenCommand: onSelectCommand,
    }),
    [agent.id, agent.subagents.length, subs, subEvents, pending?.toolUseId, vaultWaits, agent.autoBlocked?.last.toolUseId, now, onSelectSub, commandByToolUse, onSelectCommand],
  );

  // Polite announcement of new assistant text (not history loaded on open).
  const announceFrom = useRef<number | null>(null);
  const [announce, setAnnounce] = useState('');
  useEffect(() => {
    const last = [...leadRows].reverse().find((r) => r.kind === 'assistant');
    if (!last) return;
    if (announceFrom.current === null) {
      announceFrom.current = last.seq;
      return;
    }
    if (last.seq > announceFrom.current && last.kind === 'assistant') {
      announceFrom.current = last.seq;
      setAnnounce(last.text.length > 300 ? `${last.text.slice(0, 300)}…` : last.text);
    }
  }, [leadRows]);

  const doCompact = () => {
    setCompactOpen(false);
    oide.invoke('agents.compact', { agentId: agent.id }).then(
      () => toast(`Sent /compact to ${agent.title}. Compacting…`, 'info'),
      (err: unknown) => toast(ipcErrorMessage(err), 'error'),
    );
  };
  const act = (cmd: 'agents.pause' | 'agents.resume' | 'agents.stop') => oide.invoke(cmd, { agentId: agent.id }).catch((err: unknown) => toast(ipcErrorMessage(err), 'error'));
  const readOnly = Boolean(agent.archived);
  const merged = agent.archived?.reason === 'merged';
  const canWrite = !readOnly || merged;
  const askRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const sessionRef = useRef<HTMLElement>(null);
  const transcriptRef = useRef<TranscriptHandle>(null);
  const find = () => transcriptRef.current?.find();
  const asksRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  usePhoneDock({ session: sessionRef, asks: asksRef, dock: dockRef, askId: pending?.requestId ?? (!readOnly && waitsForVault(agent) ? 'vault' : undefined) });
  // The answered card goes away with its button. The keyboard focus then goes to the message field, unless the person
  // already moved on to something else.
  const onAnswered = useCallback(() => {
    const at = document.activeElement;
    if (!at || at === document.body || askRef.current?.contains(at)) composerRef.current?.focus();
  }, []);
  const pendingSub = pending?.subagentId ? subs[pending.subagentId] : undefined;
  const queued = agent.status === 'queued';
  const placeholder = sub ? `Message the lead agent about ${sub.name}` : isVideoExport(agent) ? VIDEO_REPLY_PLACEHOLDER : 'Steer this agent, or type / for commands';
  const used = contextFraction(agent.contextUsed, agent.contextWindow);

  return (
    <>
      {/* A size container: the header and the permission prompt adapt to the session width. */}
      <main
        ref={sessionRef}
        className="group/session @container flex-1 min-w-[360px] min-h-0 flex flex-col @max-[705px]/focus:min-w-0 @max-[705px]/focus:overflow-x-hidden @max-[705px]/focus:overflow-y-auto phone:scroll-pb-28"
        onPointerDown={panels?.leave}
        onFocus={panels?.leave}
        aria-label={command ? `Background command ${commandLabel(command)}` : sub ? `Subagent ${sub.name}` : agent.title}
      >
        {command ? (
          <BackgroundCommandView agent={agent} command={command} startedBy={commandStarter} stop={commandStops[command.id]} onLead={() => onSelectSub(undefined)} onStop={() => stops.askStopCommand(command.id)} />
        ) : sub ? (
          <SubagentHeader agent={agent} sub={sub} now={now} onLead={() => onSelectSub(undefined)} onStop={() => stopSub(sub.id)} stopRequested={stopRequested.has(sub.id)} onFind={find} />
        ) : (
          <LeadHeader
            agent={agent}
            project={projectName(agent.projectId)}
            now={now}
            warnAt={warnAt}
            dangerAt={dangerAt}
            modeShortcut={labels.mode}
            modes={modes}
            onSetMode={onSetMode}
            needs={needs}
            onFind={find}
            onReview={ctx.onOpenReview}
            onCompact={() => setCompactOpen(true)}
            onRawTerminal={() => showTab('term')}
            onPause={() => act('agents.pause')}
            onResume={() => act('agents.resume')}
            onStop={() => act('agents.stop')}
            onArchive={() => void archiveVideoOrAgent()}
            onUnarchive={() => void unarchiveAgent(agent.id, agent.title)}
            onDelete={() => void deleteAgentPermanently(agent.id).then((ok) => ok && onBack())}
            onRename={(title) => void renameAgent(agent, title)}
            onRunAgain={() => void runAgain(agent.id)}
            onCopyTranscript={() => void copyTranscript(agent.id)}
            onWorktreeAction={(action) => void worktreeAction(agent, action)}
          />
        )}
        {!command && (
          <Transcript
            ref={transcriptRef}
            rows={rows}
            ctx={ctx}
            resetKey={`${agent.id}:${subagentId ?? ''}`}
            hasMore={!subagentId && hasMore}
            loading={!subagentId && loading}
            onLoadOlder={() => void loadOlder()}
            footer={<Streaming agentId={agent.id} parent={subagentId} />}
            label={sub ? `Transcript of subagent ${sub.name}` : 'Transcript'}
          />
        )}
        <div aria-live="polite" className="sr-only">
          {announce}
        </div>
        {/* What it asks, then the message box, 10px apart. Two boxes: on a phone the second stays in view when the session scrolls. */}
        <div ref={asksRef} className={`px-5 phone:px-2 pt-1 ${canWrite ? '' : 'pb-1.5'}`}>
          <div className="max-w-[860px] mx-auto flex flex-col *:mb-2.5">
            {!pending && agent.interruptedPermission && (
              <div role="note" aria-label="Unanswered permission prompt" className="flex flex-col gap-1 px-3.5 py-2.5 rounded-lg border border-warn-line bg-card text-[12.5px] leading-normal">
                <span className="text-warn">{INTERRUPTED_PERMISSION_NOTE}</span>
                <span className="text-ink-3">
                  It was asking to use <span className="font-mono text-ink-2">{agent.interruptedPermission.toolName}</span>
                  {agent.interruptedPermission.summary ? `: ${agent.interruptedPermission.summary}` : ''}. The agent was told no; tell it what to do next.
                </span>
              </div>
            )}
            {!readOnly && !pending && <AutoBlockedBanner agent={agent} surface="focus" />}
            {!readOnly && !sub && <WorktreeRecreatedNote agent={agent} />}
            {!readOnly && !sub && <StoppedForNote agent={agent} />}
            {!readOnly && !sub && <BudgetNote agent={agent} compact />}
            {!readOnly && !sub && <CardChangeNote agent={agent} />}
            {!readOnly && !sub && goalEditable(agent) && <QueuedGoal key={agent.id} agent={agent} />}
            {!readOnly && (
              <div ref={askRef} className="empty:hidden">
                <AskCard
                  agent={agent}
                  inSubagent={!!sub}
                  projectName={projectName(agent.projectId)}
                  subagentName={pendingSub?.name}
                  onViewSubagent={pendingSub ? () => onSelectSub(pendingSub.id) : undefined}
                  onCommentPlan={() => showTab('plan')}
                  onAnswered={onAnswered}
                />
              </div>
            )}
            {readOnly && (
              <div role="note" className="px-3.5 py-2.5 rounded-lg border border-line bg-card text-[12.5px] text-ink-3">
                {merged ? '' : 'This agent is archived; its transcript is read-only. '}
                {archivedResumeNote(agent, projectTrusted)}
              </div>
            )}
          </div>
        </div>
        {/* On a phone Find in transcript takes its room. Hidden, not unmounted: the text, files and artifacts in it stay. */}
        {canWrite && (
          <div ref={dockRef} className="px-5 pb-4 phone:p-0 phone:sticky phone:bottom-0 phone:z-20 phone:group-has-[[role=search]]/session:hidden">
            <div className="max-w-[860px] mx-auto">
              <Composer
                ref={composerRef}
                agentId={agent.id}
                projectId={agent.projectId}
                placeholder={placeholder}
                commands={commands}
                subagentName={sub?.name}
                disabledReason={merged ? 'Merged. This session is read-only.' : queued ? 'It can take messages once it starts' : undefined}
                onCompact={() => setCompactOpen(true)}
                onCycleMode={sub ? undefined : onCycleMode}
              />
            </div>
          </div>
        )}
      </main>
      <Inspector
        agent={agent}
        events={events}
        subEvents={subEvents}
        tab={tab}
        onTab={setTab}
        now={now}
        stopRequested={stopRequested}
        onOpenSubagent={inInspector.selectSub}
        onStopSubagent={stopSub}
        commandStops={commandStops}
        onOpenCommand={inInspector.selectCommand}
        onStopCommand={stops.askStopCommand}
        over={panels?.open === 'inspector'}
      />
      <StopCommandDialog command={confirmStop ? agent.backgroundCommands.find((c) => c.id === confirmStop) : undefined} onCancel={stops.cancelStopCommand} onConfirm={stops.stopCommand} />
      {archiveDialog}
      <CompactDialog open={compactOpen} agentName={agent.title} used={used} warnAt={warnAt} dangerAt={dangerAt} onCancel={() => setCompactOpen(false)} onConfirm={doCompact} />
    </>
  );
}
