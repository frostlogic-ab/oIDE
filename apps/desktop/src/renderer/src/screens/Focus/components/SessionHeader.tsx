import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { AgentSummary, PermissionMode, SubagentInfo } from '@oide/protocol';
import { Badge, Button, ContextRing, ContextRingButton, Icon, IconButton, Menu, type MenuItem, Tooltip, cn, contextFraction, contextPercent, contextTooltip, modelFamily, subagentStatusMeta } from '@oide/ui';
import { useAgents } from '../../../stores/agents';
import { useAgy } from '../../../stores/agy';
import { useCodex } from '../../../stores/codex';
import { toast } from '../../../stores/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { ARCHIVE_REASON_LABEL, formatEnded } from '../../../stores/archive';
import { canArchive, shownPr } from '../../Wall/logic';
import { PrLink } from '../../../components/PrLink';
import { formatDuration, formatTokens } from '../../../lib/format';
import { usePhone, useTouch } from '../../../lib/phone';
import { lineMarkOf, type LinePlace } from '../../../lib/line';
import { MARK_COLOR, statusTime } from '../../../lib/lineStatus';
import type { WorktreeAction } from '../../../lib/telemetry';
import { useRenameRequest } from '../actions';
import { useModelLabel } from '../modelLabel';
import { MODE_LABEL, type ModeChoice, isSubagentActive, modelEffort, routeLabel, runningText, subagentStatusText, tokenCount } from '../model/focus';
import { budgetTip, startedByAutopilotTip, startedByScheduleTip } from '../../../lib/badgeTips';
// The status sets the header and the agent's right-click menu share.
import { PAUSABLE, RERUNNABLE, RESUMABLE, STOPPABLE } from '../../../lib/agentMenu';
import { MoreMenu, PhoneActions, copyItems, findItem } from './PhoneActions';
import { AgentListButton, InspectorButton, useSidePanelsContext } from './SidePanels';
import { StepTracker } from './StepTracker';

const SEP = (
  <span aria-hidden="true" className="text-ink-3 shrink-0">
    ·
  </span>
);

/**
 * The header's rows do not wrap (main is a size container, see index.tsx): below 700px of session width the title and
 * meta truncate, secondary meta drops, and Raw terminal / Pause / "Context" / "Own context" keep only their icon (the
 * words stay as the accessible name). Where the session is the only column (`NARROW_ROW`), the buttons are a row of their
 * own and the title gets the full width under them. On a phone that row is Agents, one action and More (PhoneActions.tsx).
 */
export const HEADER_ROW = 'flex items-center gap-3 @max-[700px]:gap-2 px-5 py-3 turned:pt-4 border-b border-line min-w-0';
/** `reading-flow`: Tab follows the order on screen. */
export const NARROW_ROW = 'focus-narrow:flex-wrap focus-narrow:[reading-flow:flex-visual] turned:flex-nowrap';
export const NARROW_TITLE = 'focus-narrow:order-last focus-narrow:basis-full turned:order-none turned:basis-0';
const NARROW_LABEL = '@max-[700px]:sr-only';
/** Meta line: one line; items keep their size except the one marked to shrink. */
const META = 'flex items-center gap-2 text-[12px] text-ink-3 whitespace-nowrap overflow-hidden min-w-0 py-0.5 -my-0.5 px-0.5 -mx-0.5';
const ACTION = '!h-[30px] !rounded-[7px] @max-[700px]:!px-2 shrink-0';

/** The other agents that need the person, for "Next that needs you". */
export interface NeedsYouNext {
  count: number;
  /** The key that does the same, as the keymap has it now. */
  shortcut: string;
  onNext(): void;
  buttonRef?: Ref<HTMLButtonElement>;
}

export interface LeadHeaderProps {
  agent: AgentSummary;
  project: string;
  now: number;
  warnAt?: number;
  dangerAt?: number;
  modeShortcut: string;
  /** The modes the menu offers (modeChoices), in Shift+Tab order. */
  modes: readonly ModeChoice[];
  onSetMode(mode: PermissionMode): void;
  needs?: NeedsYouNext;
  /** Opens Find in transcript: in More on a phone and by touch, where there is no Ctrl+F. */
  onFind?(): void;
  onCompact(): void;
  onRawTerminal(): void;
  onPause(): void;
  onResume(): void;
  onStop(): void;
  /** Opens the diff: a phone's main action for work that is ready for review. */
  onReview?(): void;
  /** Finished or stopped agents: move to Wall › Archived. */
  onArchive?(): void;
  /** Archived agent (read-only): back to the Wall, or delete permanently. */
  onUnarchive?(): void;
  onDelete?(): void;
  /** Save a new title (empty or unchanged titles never reach it). Without it the title is not editable. */
  onRename?(title: string): void;
  /** Spawn again with this agent's goal (shown for archived, errored and stopped agents). */
  onRunAgain?(): void;
  onCopyTranscript?(): void;
  /** Copy branch / worktree path, reveal or open the worktree: items of the More menu. */
  onWorktreeAction?(action: WorktreeAction): void;
}

/**
 * The permission mode in the meta line: a menu of every mode, so any mode can be picked at any
 * time (Plan, then Manual after the plan is approved, then Auto or Bypass). Shift+Tab still cycles.
 */
function ModeMenu({ current, modes, shortcut, onSetMode }: { current: PermissionMode; modes: readonly ModeChoice[]; shortcut: string; onSetMode(mode: PermissionMode): void }) {
  return (
    <Menu
      portal
      label={`Permission mode: ${MODE_LABEL[current]}`}
      triggerTitle={`Change mode (${shortcut} cycles)`}
      className="min-w-0"
      triggerClassName="max-w-full !h-auto !px-0 !border-0 !bg-transparent !text-ink-3 !text-[12px] hover:!text-ink hover:underline !gap-0.5"
      trigger={
        <>
          <span className="truncate">{MODE_LABEL[current]}</span>
          <Icon name="chevron-down" size={12} />
        </>
      }
      items={modes.map((c) => ({
        id: c.mode,
        label: MODE_LABEL[c.mode],
        checked: c.mode === current,
        ...(c.disabled ? { disabled: true, hint: c.disabled.hint, title: c.disabled.reason } : {}),
        onSelect: () => c.mode !== current && onSetMode(c.mode),
      }))}
    />
  );
}

/**
 * The agent's title. A pencil button or a double-click turns it into an input (also from the command
 * bar, through `useRenameRequest`): Enter or leaving the field saves, Esc cancels. Without `onRename` it is plain text.
 * `noPencil`: a phone has Rename in More, which gets the focus back.
 */
function AgentTitle({ agent, onRename, noPencil }: { agent: AgentSummary; onRename?(title: string): void; noPencil?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(agent.title);
  const finished = useRef(false);
  const refocus = useRef(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const panels = useSidePanelsContext();
  const nonce = useRenameRequest((s) => s.nonce);

  const start = () => {
    if (!onRename) return;
    finished.current = false;
    setDraft(agent.title);
    setEditing(true);
  };
  // A request for this agent, also one made just before Focus opened (the agent menu's Rename… navigates, then
  // asks): taken once, so a later mount does not act on it again.
  useEffect(() => {
    if (!onRename || !useRenameRequest.getState().take(agent.id)) return;
    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce, agent.id]);
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      (noPencil ? panels?.buttons.inspector : pencil)?.current?.focus();
    }
  }, [editing, noPencil, panels]);

  const finish = (save: boolean, viaKeyboard: boolean) => {
    if (finished.current) return;
    finished.current = true;
    refocus.current = viaKeyboard;
    setEditing(false);
    const next = draft.trim();
    if (save && next && next !== agent.title) onRename?.(next);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false, true);
    }
  };

  if (editing) {
    return (
      <input
        aria-label="Agent title"
        value={draft}
        maxLength={200}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        onBlur={() => finish(true, false)}
        className="m-0 flex-1 min-w-0 h-[26px] touch:h-11 px-1.5 -ml-1.5 rounded-sm border border-accent bg-card text-ink text-[17px] font-semibold tracking-[-0.01em] outline-none"
      />
    );
  }
  return (
    <>
      <h1
        className="m-0 min-w-0 text-[17px] font-semibold tracking-[-0.01em] truncate focus-narrow:whitespace-normal focus-narrow:line-clamp-2 focus-narrow:max-w-[calc(100%-32px)] phone:max-w-full!"
        title={agent.title}
        onDoubleClick={start}
      >
        {agent.title}
      </h1>
      {onRename && !noPencil && <IconButton ref={pencil} icon="pencil" iconSize={14} size={28} aria-label="Rename agent" title="Rename agent" onClick={start} className="shrink-0 !w-6 !h-6" />}
    </>
  );
}

/** "started by <agent>" for an agent another agent started (ADR 0027); the id when that one is gone. */
function StartedBy({ id }: { id: string }) {
  const title = useAgents((s) => s.byId[id]?.title);
  return (
    <span className="truncate min-w-[3ch]" title={`Started by the agent ${title ?? id}`}>
      started by {title ?? 'another agent'}
    </span>
  );
}

/**
 * Title, status and "Next that needs you"; then what it is and its actions (`children`); then its step on the line.
 * With `phoneActions` these stand beside Agents instead, for every action of the header.
 */
function HeaderFrame({ agent, onRename, status, needs, phoneActions, children }: { agent: AgentSummary; onRename?(title: string): void; status: ReactNode; needs?: NeedsYouNext; phoneActions?: ReactNode; children: ReactNode }) {
  const touch = useTouch();
  return (
    <div className="flex flex-col gap-1.5 px-5 pt-3 pb-1 border-b border-line min-w-0">
      <div className={cn('flex items-center gap-2 min-w-0 h-[30px] focus-narrow:h-auto', NARROW_ROW)}>
        <AgentListButton />
        <div className={cn('flex-1 min-w-0 flex items-center gap-2 focus-narrow:flex-wrap focus-narrow:gap-y-0.5', NARROW_TITLE)}>
          <AgentTitle agent={agent} onRename={onRename} noPencil={!!phoneActions} />
          {status}
        </div>
        {phoneActions}
        {!phoneActions && needs && needs.count > 0 && (
          <Button ref={needs.buttonRef} size={28} className={ACTION} kbd={touch ? undefined : needs.shortcut} onClick={needs.onNext}>
            <span>
              Next <span className={NARROW_LABEL}>that needs you</span> · {needs.count}
            </span>
          </Button>
        )}
        {!phoneActions && <InspectorButton />}
      </div>
      <div className="flex items-center gap-3 @max-[900px]:gap-2 @max-[700px]:gap-1.5 min-w-0 pb-1.5">{children}</div>
      <StepTracker agent={agent} />
    </div>
  );
}

/** "Needs permission · 3m" next to the title, in its colour; the time only where the summary has one. */
function LineStatus({ place, time }: { place: LinePlace; time?: string }) {
  const text = time ? `${place.text} · ${time}` : place.text;
  return (
    <span className="shrink-0 max-w-[60%] flex items-center gap-1.5 text-[12px]" style={{ color: MARK_COLOR[place.mark] }} title={text}>
      <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0 bg-current" />
      <span className="truncate">{text}</span>
    </span>
  );
}

export function LeadHeader(props: LeadHeaderProps) {
  const { agent, project, now, warnAt, dangerAt, modeShortcut, modes, onSetMode, needs, onFind, onCompact, onRawTerminal, onPause, onResume, onStop, onArchive, onUnarchive, onDelete, onRename, onRunAgain, onCopyTranscript, onWorktreeAction } = props;
  const phoneActions = usePhone() ? <PhoneActions {...props} buttonClass={ACTION} /> : undefined;
  const more = [...(useTouch() && onFind ? [findItem(onFind)] : []), ...copyItems(agent, onCopyTranscript, onWorktreeAction)];
  const worktree = agent.branch ? agent.branch.split('/').pop() : undefined;
  const resumeBlocked = RESUMABLE.has(agent.status) ? agent.resumeBlocked : undefined;
  const resumable = RESUMABLE.has(agent.status) && !resumeBlocked;
  if (agent.archived) {
    return <ArchivedHeader agent={agent} project={project} worktree={worktree} needs={needs} phoneActions={phoneActions} more={more} onUnarchive={onUnarchive} onDelete={onDelete} onRename={onRename} onRunAgain={onRunAgain} />;
  }
  const place = lineMarkOf(agent);
  const cliMenu = agent.provider === 'antigravity' || agent.provider === 'codex' ? agent.provider : undefined;
  return (
    <HeaderFrame agent={agent} onRename={onRename} needs={needs} phoneActions={phoneActions} status={place && <LineStatus place={place} time={statusTime(agent, place.mark, now)} />}>
      <span className={cn(META, 'shrink-[9999]')}>
        <span className="shrink-0 @max-[700px]:shrink min-w-[3ch] truncate" title={project}>
          {project}
        </span>
        {/* Not on a phone: beside a long project name one or two letters were left. Inspector › Details has it in full. */}
        {worktree && (
          <span className="contents phone:hidden">
            {SEP}
            <span className="font-mono truncate min-w-[3ch] shrink-[99]" title={`worktree ${worktree}`}>
              <span className="@max-[900px]:hidden">worktree </span>
              {worktree}
            </span>
          </span>
        )}
        {agent.startedBy && (
          <span className="contents @max-[700px]:hidden">
            {SEP}
            <StartedBy id={agent.startedBy} />
          </span>
        )}
        {agent.autopilot && (
          <span className="contents @max-[700px]:hidden">
            {SEP}
            <span className="truncate min-w-[3ch]" title={[startedByAutopilotTip(agent.autopilot.cardTitle ?? agent.autopilot.cardId)[0], ...budgetTip(agent.budget)].join(' ')}>
              Started by Autopilot{agent.autopilot.cardTitle ? ` · ${agent.autopilot.cardTitle}` : ''}
            </span>
          </span>
        )}
        {agent.schedule && (
          <span className="contents @max-[700px]:hidden">
            {SEP}
            <span className="truncate min-w-[3ch]" title={startedByScheduleTip(agent.budget).join(' ')}>
              Started by schedule
            </span>
          </span>
        )}
        {!cliMenu && (
          <span className="contents @max-[700px]:hidden">
            {SEP}
            <span className="shrink-0">{modelFamily(agent.model)}</span>
          </span>
        )}
        {/* Its status is next to the title. An agent that is not on the line (a reviewer) has it here. */}
        <span className={place ? 'contents @max-[900px]:hidden' : 'contents'}>
          {SEP}
          <span className="shrink-0">{place ? `created ${formatDuration(now - agent.createdAt)} ago` : runningText(agent, now)}</span>
        </span>
      </span>
      {/* Outside the meta text, which is cut when the actions need the room: a menu never is. */}
      <span className="mr-auto flex items-center gap-2 min-w-0 text-[12px] text-ink-3 whitespace-nowrap">
        <ModeMenu current={agent.mode} modes={modes} shortcut={modeShortcut} onSetMode={onSetMode} />
        {/* Antigravity and Codex agents (ADR 0030, 0040): the CLI and a menu of its models (from the next turn), at every width. */}
        {cliMenu && (
          <>
            {SEP}
            <CliModelMenu agent={agent} provider={cliMenu} />
          </>
        )}
      </span>
      {!phoneActions && (
        <>
          <ContextRingButton
            variant="header"
            used={contextFraction(agent.contextUsed, agent.contextWindow)}
            warnAt={warnAt}
            dangerAt={dangerAt}
            tooltip={contextTooltip({ used: agent.contextUsed, window: agent.contextWindow, baseline: agent.contextBaseline, suffix: 'click to /compact this session' })}
            onClick={onCompact}
            className="shrink-0"
            labelClassName={NARROW_LABEL}
          />
          <Button size={28} className={ACTION} icon="terminal" onClick={onRawTerminal} title="Raw terminal">
            <span className={NARROW_LABEL}>Raw terminal</span>
          </Button>
          {resumable ? (
            <Button size={28} className={ACTION} icon="play" onClick={onResume} title="Resume">
              <span className={NARROW_LABEL}>Resume</span>
            </Button>
          ) : resumeBlocked ? (
            // aria-disabled (not disabled) keeps the button focusable, so the reason is reachable by keyboard
            // and read out by screen readers through the tooltip's aria-describedby.
            <Tooltip content={resumeBlocked} placement="bottom-end">
              <Button size={28} className={`${ACTION} opacity-50 cursor-not-allowed`} icon="play" aria-disabled="true" onClick={(e) => e.preventDefault()}>
                <span className={NARROW_LABEL}>Resume</span>
              </Button>
            </Tooltip>
          ) : PAUSABLE.has(agent.status) ? (
            <Button size={28} className={ACTION} icon="pause" onClick={onPause} disabled={agent.status === 'queued'} title={agent.status === 'queued' ? 'Queued: nothing to pause until it starts' : 'Pause'}>
              <span className={NARROW_LABEL}>Pause</span>
            </Button>
          ) : null}
          {shownPr(agent) && <PrLink pr={shownPr(agent)!} className="shrink-0 @max-[700px]:hidden" />}
          {onRunAgain && RERUNNABLE.has(agent.status) && (
            <Button size={28} className={ACTION} icon="refresh" onClick={onRunAgain} title="Run again: start a new agent with this goal">
              <span className={NARROW_LABEL}>Run again</span>
            </Button>
          )}
          {onArchive && canArchive(agent) && (
            <Button size={28} className={ACTION} icon="archive" onClick={onArchive} title="Archive">
              <span className={NARROW_LABEL}>Archive</span>
            </Button>
          )}
          <Button size={28} variant="danger" className={ACTION} onClick={onStop} disabled={!STOPPABLE.has(agent.status)} title={STOPPABLE.has(agent.status) ? 'Stop this agent' : 'Nothing to stop: the agent is not running'}>
            Stop
          </Button>
          <MoreMenu items={more} className={ACTION} />
        </>
      )}
    </HeaderFrame>
  );
}

/** Focus header of an archived agent: read-only (transcript from the database), Unarchive or Delete permanently. */
function ArchivedHeader({
  agent,
  project,
  worktree,
  needs,
  phoneActions,
  more,
  onUnarchive,
  onDelete,
  onRename,
  onRunAgain,
}: { agent: AgentSummary; project: string; worktree?: string; phoneActions?: ReactNode; more: MenuItem[] } & Pick<LeadHeaderProps, 'needs' | 'onUnarchive' | 'onDelete' | 'onRename' | 'onRunAgain'>) {
  const info = agent.archived!;
  return (
    <HeaderFrame
      agent={agent}
      onRename={onRename}
      needs={needs}
      phoneActions={phoneActions}
      status={
        <Badge tone={info.reason === 'merged' ? 'ok' : info.reason === 'completed' ? 'review' : 'neutral'} icon="archive" className="shrink-0">
          {ARCHIVE_REASON_LABEL[info.reason]}
        </Badge>
      }
    >
      <span className={cn(META, 'flex-1')}>
        <span className="shrink-0 phone:shrink phone:min-w-[3ch] phone:truncate" title={project}>
          {project}
        </span>
        {worktree && (
          <span className="contents phone:hidden">
            {SEP}
            <span className="font-mono truncate min-w-[3ch]" title={`worktree ${worktree}`}>{worktree}</span>
          </span>
        )}
        {SEP}
        <span className="shrink-0">Ended {formatEnded(info.at)}</span>
        {info.mergeCommit && (
          <>
            {SEP}
            <span className="font-mono shrink-0" title={`Merge commit ${info.mergeCommit}`}>
              {info.mergeCommit.slice(0, 7)}
            </span>
          </>
        )}
        <span className="contents @max-[700px]:hidden">
          {SEP}
          <span className="shrink-0">Read only</span>
        </span>
      </span>
      {!phoneActions && (
        <>
          {shownPr(agent) && <PrLink pr={shownPr(agent)!} className="shrink-0" />}
          {onRunAgain && (
            <Button size={28} className={ACTION} icon="refresh" onClick={onRunAgain} title="Run again: start a new agent with this goal">
              <span className={NARROW_LABEL}>Run again</span>
            </Button>
          )}
          <Button size={28} className={ACTION} icon="archive" onClick={onUnarchive}>
            Unarchive
          </Button>
          <Button size={28} variant="danger" className={ACTION} icon="trash" onClick={onDelete} title="Delete permanently">
            <span className={NARROW_LABEL}>Delete permanently</span>
          </Button>
          <MoreMenu items={more} className={ACTION} />
        </>
      )}
    </HeaderFrame>
  );
}

export interface SubagentHeaderProps {
  agent: AgentSummary;
  sub: SubagentInfo;
  now: number;
  onLead(): void;
  onStop(): void;
  stopRequested: boolean;
  /** Find in transcript, on a phone and by touch. */
  onFind?(): void;
}

export function SubagentHeader({ agent, sub, now, onLead, onStop, stopRequested, onFind }: SubagentHeaderProps) {
  const phone = usePhone();
  const touch = useTouch();
  const meta = subagentStatusMeta(sub.status);
  const subWindow = sub.contextWindow ?? agent.contextWindow;
  const used = contextFraction(sub.contextUsed ?? 0, subWindow);
  const active = isSubagentActive(sub);
  return (
    <div className={cn(HEADER_ROW, NARROW_ROW)}>
      <AgentListButton />
      <div className={cn('flex flex-col gap-[3px] flex-1 min-w-0', NARROW_TITLE)}>
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[12px] text-ink-3 min-w-0 whitespace-nowrap">
          <button type="button" onClick={onLead} className="min-w-0 truncate border-0 bg-transparent p-0 touch:py-[15px] touch:-my-[15px] text-link text-[12px] text-left hover:text-link-hover" title={agent.title}>
            {agent.title}
          </button>
          <span aria-hidden="true">›</span>
          <span>Subagent</span>
        </nav>
        <h1 className="m-0 text-[17px] font-semibold tracking-[-0.01em] flex items-center gap-2 min-w-0">
          <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0" style={{ background: meta.color }} />
          <span className="truncate">{sub.name}</span>
        </h1>
        <span className={META}>
          <span className="shrink-0">{modelEffort(sub, ', ')}</span>
          <span className="contents @max-[700px]:hidden">
            {SEP}
            <span className="truncate min-w-[3ch]">routed as {routeLabel(sub)}</span>
          </span>
          {SEP}
          <span className="shrink-0" style={{ color: meta.color }}>
            {subagentStatusText(sub, now)}
          </span>
          {SEP}
          <span className="shrink-0">{formatTokens(tokenCount(sub.usage))} tokens</span>
        </span>
      </div>
      <Tooltip
        content={contextTooltip({ used: sub.contextUsed ?? 0, window: subWindow, suffix: 'a subagent has its own context, discarded when it reports back' })}
        placement="bottom-end"
      >
        <span
          tabIndex={0}
          aria-label={`Subagent context ${contextPercent(used)}% full`}
          className="h-[30px] shrink-0 flex items-center gap-1.5 pl-[5px] pr-2.5 border border-line-2 rounded-full text-ink-2 text-[12px] hover:bg-selected hover:border-line-3 focus-visible:bg-selected"
        >
          <ContextRing used={used} size={22} color="var(--color-accent)" />
          <span>
            <span className={NARROW_LABEL}>Own context </span>
            <span className="font-mono">{contextPercent(used)}%</span>
          </span>
        </span>
      </Tooltip>
      {active && (
        <Tooltip content="Takes effect at its next tool call: oIDE denies that call with a stop message, so it reports back early." placement="bottom-end">
          <Button size={28} variant="danger" className={ACTION} onClick={onStop} disabled={stopRequested}>
            {stopRequested ? 'Stopping at next tool call…' : 'Stop subagent'}
          </Button>
        </Tooltip>
      )}
      {sub.status === 'done' && <Icon name="check" size={16} className="text-ok" title="Done" />}
      {onFind && (phone || touch) && <IconButton icon="search" variant="outline" aria-label="Find in transcript" className="!rounded-[7px]" onClick={onFind} />}
      <InspectorButton />
    </div>
  );
}

/**
 * The model of an Antigravity or Codex agent: its CLI's models (`agy models`, `codex debug models`), switched on the
 * live session through `agents.setModel` (agy: `session/set_model`; Codex: the next `turn/start`). An agy slug
 * carries the thinking level.
 */
function CliModelMenu({ agent, provider }: { agent: AgentSummary; provider: 'antigravity' | 'codex' }) {
  const agyModels = useAgy((s) => s.info?.models);
  const codexModels = useCodex((s) => s.info?.models);
  const models = (provider === 'codex' ? codexModels : agyModels) ?? [];
  const name = provider === 'codex' ? 'Codex' : 'Antigravity';
  const label = useModelLabel(agent);
  return (
    <label className="min-w-0 inline-flex items-center gap-1">
      <span className="@max-[700px]:hidden">{name} ·</span>
      <select
        aria-label={`${name} model`}
        title={provider === 'codex' ? 'Model, from the next turn' : 'Model and thinking level, from the next turn'}
        className="bg-transparent border-0 text-ink-3 text-[12px] p-0 outline-none hover:text-ink focus-visible:text-ink cursor-pointer min-w-0 max-w-[220px]"
        value={agent.model}
        onChange={(e) => {
          const model = e.target.value;
          oide
            .invoke('agents.setModel', { agentId: agent.id, model })
            .then(() => toast(`${models.find((m) => m.id === model)?.label ?? model} from the next turn.`, 'info'))
            .catch((err: unknown) => toast(ipcErrorMessage(err), 'error'));
        }}
      >
        {!models.some((m) => m.id === agent.model) && <option value={agent.model}>{label}</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </label>
  );
}