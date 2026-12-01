import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentSummary, PermissionMode, SubagentInfo } from '@oide/protocol';
import {
  Badge,
  Button,
  ContextRing,
  ContextRingButton,
  Icon,
  IconButton,
  Menu,
  type MenuItem,
  Tooltip,
  contextFraction,
  contextPercent,
  contextTooltip,
  modelFamily,
  subagentStatusMeta,
} from '@oide/ui';
import { useAgents } from '../../../stores/agents';
import { useAgy } from '../../../stores/agy';
import { toast } from '../../../stores/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { ARCHIVE_REASON_LABEL, formatEnded } from '../../../stores/archive';
import { canArchive } from '../../Wall/logic';
import { PrLink } from '../../../components/PrLink';
import { formatTokens } from '../../../lib/format';
import type { WorktreeAction } from '../../../lib/telemetry';
import { useRenameRequest } from '../actions';
import {
  MODE_LABEL,
  type ModeChoice,
  isSubagentActive,
  modelEffort,
  routeLabel,
  runningText,
  subagentStatusText,
  tokenCount,
} from '../model/focus';

const SEP = (
  <span aria-hidden="true" className="text-ink-3 shrink-0">
    ·
  </span>
);

/**
 * The header stays one row down to the 1100px window minimum (main is a size container, see
 * index.tsx): below 700px of session width the title and meta truncate, secondary meta drops,
 * and Raw terminal / Pause / "Context" / "Own context" keep only their icon (the words stay as
 * the accessible name).
 */
const ROW = 'flex items-center gap-3 @max-[700px]:gap-2 px-5 py-3 border-b border-line min-w-0';
const NARROW_LABEL = '@max-[700px]:sr-only';
/** Meta line: one line; items keep their size except the one marked to shrink. */
const META =
  'flex items-center gap-2 text-[12px] text-ink-3 whitespace-nowrap overflow-hidden min-w-0 py-0.5 -my-0.5 px-0.5 -mx-0.5';
const ACTION = '!h-[30px] !rounded-[7px] shrink-0';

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
  onCompact(): void;
  onRawTerminal(): void;
  onPause(): void;
  onResume(): void;
  onStop(): void;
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

/** Statuses where "Run again" sits in the header (archived agents always have it). */
const RERUNNABLE = new Set(['error', 'stopped']);

const RESUMABLE = new Set(['paused', 'stopped', 'error', 'rate-limited']);
/** Statuses where supervisor.pause() means something (a queued agent is shown disabled). Done, review and question states have nothing to pause. */
const PAUSABLE = new Set(['running', 'starting', 'needs-permission', 'queued']);
const STOPPABLE = new Set(['running', 'starting', 'needs-permission', 'queued']);

/**
 * The permission mode in the meta line: a menu of every mode, so any mode can be picked at any
 * time (Plan, then Manual after the plan is approved, then Auto or Bypass). Shift+Tab still cycles.
 */
function ModeMenu({
  current,
  modes,
  shortcut,
  onSetMode,
}: {
  current: PermissionMode;
  modes: readonly ModeChoice[];
  shortcut: string;
  onSetMode(mode: PermissionMode): void;
}) {
  return (
    <Menu
      portal
      label={`Permission mode: ${MODE_LABEL[current]}`}
      triggerTitle={`Change mode (${shortcut} cycles)`}
      className="shrink-0"
      triggerClassName="!h-auto !px-0 !border-0 !bg-transparent !text-ink-3 !text-[12px] hover:!text-ink hover:underline !gap-0.5"
      trigger={
        <>
          {MODE_LABEL[current]}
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
 */
function AgentTitle({ agent, onRename }: { agent: AgentSummary; onRename?(title: string): void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(agent.title);
  const finished = useRef(false);
  const refocus = useRef(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const nonce = useRenameRequest((s) => s.nonce);
  const seen = useRef(nonce);

  const start = () => {
    if (!onRename) return;
    finished.current = false;
    setDraft(agent.title);
    setEditing(true);
  };
  useEffect(() => {
    if (nonce === seen.current) return;
    seen.current = nonce;
    if (useRenameRequest.getState().agentId === agent.id) start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      pencil.current?.focus();
    }
  }, [editing]);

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
        className="m-0 flex-1 min-w-0 h-[26px] px-1.5 -ml-1.5 rounded-sm border border-accent bg-card text-ink text-[17px] font-semibold tracking-[-0.01em] outline-none"
      />
    );
  }
  return (
    <>
      <h1
        className="m-0 min-w-0 text-[17px] font-semibold tracking-[-0.01em] truncate"
        title={agent.title}
        onDoubleClick={start}
      >
        {agent.title}
      </h1>
      {onRename && (
        <IconButton
          ref={pencil}
          icon="pencil"
          iconSize={14}
          size={28}
          aria-label="Rename agent"
          title="Rename agent"
          onClick={start}
          className="shrink-0 !w-6 !h-6"
        />
      )}
    </>
  );
}

/** "···": copy the transcript, the branch and the worktree path, reveal or open the worktree. */
function MoreMenu({
  agent,
  onCopyTranscript,
  onWorktreeAction,
}: {
  agent: AgentSummary;
  onCopyTranscript?(): void;
  onWorktreeAction?(action: WorktreeAction): void;
}) {
  const items: MenuItem[] = [];
  if (onCopyTranscript)
    items.push({
      id: 'transcript',
      label: 'Copy transcript as Markdown',
      icon: 'copy',
      onSelect: onCopyTranscript,
    });
  if (onWorktreeAction) {
    const folderGone = Boolean(agent.archived?.worktreeRemoved);
    if (agent.branch)
      items.push({
        id: 'branch',
        label: 'Copy branch name',
        icon: 'branch',
        onSelect: () => onWorktreeAction('copy-branch'),
      });
    if (agent.worktreePath) {
      items.push({
        id: 'path',
        label: 'Copy worktree path',
        icon: 'copy',
        onSelect: () => onWorktreeAction('copy-path'),
      });
      if (!folderGone) {
        items.push({
          id: 'reveal',
          label: 'Reveal worktree folder',
          icon: 'folder',
          onSelect: () => onWorktreeAction('reveal'),
        });
        items.push({
          id: 'files',
          label: 'Open worktree in Files',
          icon: 'file',
          onSelect: () => onWorktreeAction('open-files'),
        });
      }
    }
  }
  if (!items.length) return null;
  return (
    <Menu
      portal
      align="end"
      label="More actions"
      triggerTitle="More actions"
      className="shrink-0"
      triggerClassName={`${ACTION} !w-[30px] !px-0 justify-center`}
      trigger={<Icon name="more" size={16} />}
      items={items}
    />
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

export function LeadHeader({
  agent,
  project,
  now,
  warnAt,
  dangerAt,
  modeShortcut,
  modes,
  onSetMode,
  onCompact,
  onRawTerminal,
  onPause,
  onResume,
  onStop,
  onArchive,
  onUnarchive,
  onDelete,
  onRename,
  onRunAgain,
  onCopyTranscript,
  onWorktreeAction,
}: LeadHeaderProps) {
  const worktree = agent.branch ? agent.branch.split('/').pop() : undefined;
  const resumeBlocked = RESUMABLE.has(agent.status) ? agent.resumeBlocked : undefined;
  const resumable = RESUMABLE.has(agent.status) && !resumeBlocked;
  if (agent.archived) {
    return (
      <ArchivedHeader
        agent={agent}
        project={project}
        worktree={worktree}
        onUnarchive={onUnarchive}
        onDelete={onDelete}
        onRename={onRename}
        onRunAgain={onRunAgain}
        onCopyTranscript={onCopyTranscript}
        onWorktreeAction={onWorktreeAction}
      />
    );
  }
  return (
    <div className={ROW}>
      <div className="flex flex-col gap-[3px] flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <AgentTitle agent={agent} onRename={onRename} />
        </div>
        <span className={META}>
          <span className="shrink-0">{project}</span>
          {worktree && (
            <>
              {SEP}
              <span className="font-mono truncate min-w-[3ch]" title={`worktree ${worktree}`}>
                <span className="@max-[700px]:hidden">worktree </span>
                {worktree}
              </span>
            </>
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
              <span
                className="truncate min-w-[3ch]"
                title={`Started by Autopilot for the card ${agent.autopilot.cardTitle ?? agent.autopilot.cardId}, which you approved`}
              >
                Started by Autopilot{agent.autopilot.cardTitle ? ` · ${agent.autopilot.cardTitle}` : ''}
              </span>
            </span>
          )}
          {agent.schedule && (
            <span className="contents @max-[700px]:hidden">
              {SEP}
              <span
                className="truncate min-w-[3ch]"
                title="Started by one of your schedules (Settings › Agents › Schedules), with nobody watching"
              >
                Started by schedule
              </span>
            </span>
          )}
          {SEP}
          <ModeMenu current={agent.mode} modes={modes} shortcut={modeShortcut} onSetMode={onSetMode} />
          {/* Antigravity agents (ADR 0030): the CLI and a menu of agy's models (applies from the next turn), at every width. */}
          {agent.provider === 'antigravity' ? (
            <>
              {SEP}
              <AgyModelMenu agent={agent} />
            </>
          ) : (
            <span className="contents @max-[700px]:hidden">
              {SEP}
              <span className="shrink-0">{modelFamily(agent.model)}</span>
            </span>
          )}
          {SEP}
          <span className="shrink-0">{runningText(agent, now)}</span>
        </span>
      </div>
      <ContextRingButton
        variant="header"
        used={contextFraction(agent.contextUsed, agent.contextWindow)}
        warnAt={warnAt}
        dangerAt={dangerAt}
        tooltip={contextTooltip({
          used: agent.contextUsed,
          window: agent.contextWindow,
          baseline: agent.contextBaseline,
          suffix: 'click to /compact this session',
        })}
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
          <Button
            size={28}
            className={`${ACTION} opacity-50 cursor-not-allowed`}
            icon="play"
            aria-disabled="true"
            onClick={(e) => e.preventDefault()}
          >
            <span className={NARROW_LABEL}>Resume</span>
          </Button>
        </Tooltip>
      ) : PAUSABLE.has(agent.status) ? (
        <Button
          size={28}
          className={ACTION}
          icon="pause"
          onClick={onPause}
          disabled={agent.status === 'queued'}
          title={agent.status === 'queued' ? 'Queued: nothing to pause until it starts' : 'Pause'}
        >
          <span className={NARROW_LABEL}>Pause</span>
        </Button>
      ) : null}
      {agent.pr && <PrLink pr={agent.pr} className="shrink-0 @max-[700px]:hidden" />}
      {onRunAgain && RERUNNABLE.has(agent.status) && (
        <Button
          size={28}
          className={ACTION}
          icon="refresh"
          onClick={onRunAgain}
          title="Run again: start a new agent with this goal"
        >
          <span className={NARROW_LABEL}>Run again</span>
        </Button>
      )}
      {onArchive && canArchive(agent) && (
        <Button size={28} className={ACTION} icon="archive" onClick={onArchive} title="Archive">
          <span className={NARROW_LABEL}>Archive</span>
        </Button>
      )}
      <Button
        size={28}
        variant="danger"
        className={ACTION}
        onClick={onStop}
        disabled={!STOPPABLE.has(agent.status)}
        title={STOPPABLE.has(agent.status) ? 'Stop this agent' : 'Nothing to stop: the agent is not running'}
      >
        Stop
      </Button>
      <MoreMenu agent={agent} onCopyTranscript={onCopyTranscript} onWorktreeAction={onWorktreeAction} />
    </div>
  );
}

/** Focus header of an archived agent: read-only (transcript from the database), Unarchive or Delete permanently. */
function ArchivedHeader({
  agent,
  project,
  worktree,
  onUnarchive,
  onDelete,
  onRename,
  onRunAgain,
  onCopyTranscript,
  onWorktreeAction,
}: { agent: AgentSummary; project: string; worktree?: string } & Pick<
  LeadHeaderProps,
  'onUnarchive' | 'onDelete' | 'onRename' | 'onRunAgain' | 'onCopyTranscript' | 'onWorktreeAction'
>) {
  const info = agent.archived!;
  return (
    <div className={ROW}>
      <div className="flex flex-col gap-[3px] flex-1 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <AgentTitle agent={agent} onRename={onRename} />
          <Badge
            tone={info.reason === 'merged' ? 'ok' : info.reason === 'completed' ? 'review' : 'neutral'}
            icon="archive"
            className="shrink-0"
          >
            {ARCHIVE_REASON_LABEL[info.reason]}
          </Badge>
        </div>
        <span className={META}>
          <span className="shrink-0">{project}</span>
          {worktree && (
            <>
              {SEP}
              <span className="font-mono truncate min-w-[3ch]" title={`worktree ${worktree}`}>
                {worktree}
              </span>
            </>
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
      </div>
      {agent.pr && <PrLink pr={agent.pr} className="shrink-0" />}
      {onRunAgain && (
        <Button
          size={28}
          className={ACTION}
          icon="refresh"
          onClick={onRunAgain}
          title="Run again: start a new agent with this goal"
        >
          <span className={NARROW_LABEL}>Run again</span>
        </Button>
      )}
      <Button size={28} className={ACTION} icon="archive" onClick={onUnarchive}>
        Unarchive
      </Button>
      <Button
        size={28}
        variant="danger"
        className={ACTION}
        icon="trash"
        onClick={onDelete}
        title="Delete permanently"
      >
        <span className={NARROW_LABEL}>Delete permanently</span>
      </Button>
      <MoreMenu agent={agent} onCopyTranscript={onCopyTranscript} onWorktreeAction={onWorktreeAction} />
    </div>
  );
}

export interface SubagentHeaderProps {
  agent: AgentSummary;
  sub: SubagentInfo;
  now: number;
  onLead(): void;
  onStop(): void;
  stopRequested: boolean;
}

export function SubagentHeader({ agent, sub, now, onLead, onStop, stopRequested }: SubagentHeaderProps) {
  const meta = subagentStatusMeta(sub.status);
  const subWindow = sub.contextWindow ?? agent.contextWindow;
  const used = contextFraction(sub.contextUsed ?? 0, subWindow);
  const active = isSubagentActive(sub);
  return (
    <div className={ROW}>
      <div className="flex flex-col gap-[3px] flex-1 min-w-0">
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-1.5 text-[12px] text-ink-3 min-w-0 whitespace-nowrap"
        >
          <button
            type="button"
            onClick={onLead}
            className="min-w-0 truncate border-0 bg-transparent p-0 text-link text-[12px] text-left hover:text-link-hover"
            title={agent.title}
          >
            {agent.title}
          </button>
          <span aria-hidden="true">›</span>
          <span>Subagent</span>
        </nav>
        <h1 className="m-0 text-[17px] font-semibold tracking-[-0.01em] flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: meta.color }}
          />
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
        content={contextTooltip({
          used: sub.contextUsed ?? 0,
          window: subWindow,
          suffix: 'a subagent has its own context, discarded when it reports back',
        })}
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
        <Tooltip
          content="Takes effect at its next tool call: oIDE denies that call with a stop message, so it reports back early."
          placement="bottom-end"
        >
          <Button size={28} variant="danger" className={ACTION} onClick={onStop} disabled={stopRequested}>
            {stopRequested ? 'Stopping at next tool call…' : 'Stop subagent'}
          </Button>
        </Tooltip>
      )}
      {sub.status === 'done' && <Icon name="check" size={16} className="text-ok" title="Done" />}
    </div>
  );
}

/**
 * The model of an Antigravity agent: agy's models (`agy models`), switched on the live session with
 * `session/set_model` through `agents.setModel`. The slug carries the thinking level.
 */
function AgyModelMenu({ agent }: { agent: AgentSummary }) {
  const models = useAgy((s) => s.info?.models ?? []);
  const label =
    agent.model === 'default'
      ? 'default model'
      : (models.find((m) => m.id === agent.model)?.label ?? agent.model);
  return (
    <label className="shrink-0 inline-flex items-center gap-1">
      <span>Antigravity ·</span>
      <select
        aria-label="Antigravity model"
        title="Model and thinking level, from the next turn"
        className="bg-transparent border-0 text-ink-3 text-[12px] p-0 outline-none hover:text-ink focus-visible:text-ink cursor-pointer max-w-[220px]"
        value={agent.model}
        onChange={(e) => {
          const model = e.target.value;
          oide
            .invoke('agents.setModel', { agentId: agent.id, model })
            .then(() =>
              toast(`${models.find((m) => m.id === model)?.label ?? model} from the next turn.`, 'info'),
            )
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
