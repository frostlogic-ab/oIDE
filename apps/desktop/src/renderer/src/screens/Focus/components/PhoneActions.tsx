import type { ReactNode } from 'react';
import type { AgentSummary } from '@oide/protocol';
import { Button, Icon, Menu, contextFraction, contextPercent, type MenuItem } from '@oide/ui';
import { prMenuItems } from '../../../components/PrLink';
import { PAUSABLE, RERUNNABLE, RESUMABLE, STOPPABLE } from '../../../lib/agentMenu';
import { useTouch } from '../../../lib/phone';
import type { WorktreeAction } from '../../../lib/telemetry';
import { toast } from '../../../stores/ui';
import { canArchive, isVideoExport, shownPr } from '../../Wall/logic';
import { useRenameRequest } from '../actions';
import type { LeadHeaderProps } from './SessionHeader';
import { useSidePanelsContext } from './SidePanels';

/** "···" at the end of the session header. */
export function MoreMenu({ items, className, triggerRef }: { items: MenuItem[]; className: string; triggerRef?(el: HTMLButtonElement | null): void }) {
  if (!items.length) return null;
  return (
    <Menu
      portal
      align="end"
      label="More actions"
      triggerTitle="More actions"
      triggerRef={triggerRef}
      className="shrink-0"
      triggerClassName={`${className} !w-[30px] !px-0 justify-center`}
      trigger={<Icon name="more" size={16} />}
      items={items}
    />
  );
}

/** Copy the transcript, the branch and the worktree path, reveal or open the worktree. */
export function copyItems(agent: AgentSummary, onCopyTranscript?: () => void, onWorktreeAction?: (action: WorktreeAction) => void): MenuItem[] {
  const items: MenuItem[] = [];
  if (onCopyTranscript) items.push({ id: 'transcript', label: 'Copy transcript as Markdown', icon: 'copy', onSelect: onCopyTranscript });
  if (onWorktreeAction) {
    const folderGone = Boolean(agent.archived?.worktreeRemoved);
    if (agent.branch) items.push({ id: 'branch', label: 'Copy branch name', icon: 'branch', onSelect: () => onWorktreeAction('copy-branch') });
    if (agent.worktreePath) {
      items.push({ id: 'path', label: 'Copy worktree path', icon: 'copy', onSelect: () => onWorktreeAction('copy-path') });
      if (!folderGone) {
        items.push({ id: 'reveal', label: 'Reveal worktree folder', icon: 'folder', onSelect: () => onWorktreeAction('reveal') });
        items.push({ id: 'files', label: 'Open worktree in Files', icon: 'file', onSelect: () => onWorktreeAction('open-files') });
      }
    }
  }
  return items;
}

export const findItem = (onFind: () => void): MenuItem => ({ id: 'find', label: 'Find in transcript', icon: 'search', onSelect: onFind });

/**
 * The session header's actions on a phone: one button for the state (Resume, Stop or Review; Unarchive on an archived
 * agent; Run again when it cannot be resumed) and every other action in More, the pull request included. The mode
 * and model menus stay in the header: they say what is set.
 */
export function PhoneActions(props: LeadHeaderProps & { buttonClass: string }) {
  const { agent, needs, buttonClass } = props;
  const panels = useSidePanelsContext();
  const touch = useTouch();
  const { status, archived } = agent;
  const resumable = !archived && RESUMABLE.has(status);
  const blocked = resumable ? agent.resumeBlocked : undefined;
  const canRunAgain = props.onRunAgain && (archived || RERUNNABLE.has(status)) ? props.onRunAgain : undefined;
  const pr = shownPr(agent);

  let main: { id: string; button: ReactNode } | undefined;
  const button = (id: string, label: string, onClick: (() => void) | undefined, look: Partial<Parameters<typeof Button>[0]>) => ({
    id,
    button: (
      <Button size={28} className={buttonClass} onClick={onClick} {...look}>
        {label}
      </Button>
    ),
  });
  if (archived) main = button('unarchive', 'Unarchive', props.onUnarchive, { icon: 'archive' });
  else if (resumable && !blocked) main = button('resume', 'Resume', props.onResume, { icon: 'play' });
  else if (STOPPABLE.has(status)) main = button('stop', 'Stop', props.onStop, { variant: 'danger' });
  else if (props.onReview && status === 'ready-for-review' && !agent.reviewOf && !isVideoExport(agent)) main = button('review', 'Review', props.onReview, { variant: 'review-outline', icon: 'eye' });
  else if (canRunAgain) main = button('run-again', 'Run again', canRunAgain, { icon: 'refresh' });

  const items: MenuItem[] = [];
  if (needs && needs.count > 0) items.push({ id: 'needs', label: `Next that needs you · ${needs.count}`, icon: 'bell', hint: touch ? undefined : needs.shortcut, onSelect: needs.onNext });
  if (props.onFind) items.push(findItem(props.onFind));
  if (panels) items.push({ id: 'inspector', label: 'Inspector', icon: 'panel-right', onSelect: () => panels.show('inspector') });
  if (pr) items.push(...prMenuItems(pr));
  if (!archived) {
    items.push({ id: 'terminal', label: 'Raw terminal', icon: 'terminal', onSelect: props.onRawTerminal });
    if (blocked) items.push({ id: 'resume-blocked', label: 'Why it cannot be resumed', icon: 'info', onSelect: () => toast(blocked, 'info') });
    if (PAUSABLE.has(status)) items.push({ id: 'pause', label: 'Pause', icon: 'pause', disabled: status === 'queued', hint: status === 'queued' ? 'not started yet' : undefined, onSelect: props.onPause });
    items.push({ id: 'compact', label: 'Compact…', icon: 'collapse-all', hint: `context ${contextPercent(contextFraction(agent.contextUsed, agent.contextWindow))}% full`, onSelect: props.onCompact });
  }
  if (canRunAgain && main?.id !== 'run-again') items.push({ id: 'run-again', label: 'Run again', icon: 'refresh', onSelect: canRunAgain });
  if (props.onRename) items.push({ id: 'rename', label: 'Rename…', icon: 'pencil', onSelect: () => useRenameRequest.getState().request(agent.id) });
  if (props.onArchive && !archived && canArchive(agent)) items.push({ id: 'archive', label: 'Archive', icon: 'archive', onSelect: props.onArchive });
  items.push(...copyItems(agent, props.onCopyTranscript, props.onWorktreeAction));
  if (props.onDelete && archived) items.push({ id: 'delete', label: 'Delete permanently…', icon: 'trash', danger: true, onSelect: props.onDelete });

  return (
    <>
      {main?.button}
      <MoreMenu
        items={items}
        className={buttonClass}
        // It stands for the Inspector's and Next's own buttons: they open from here, and the focus comes back here.
        triggerRef={(el) => {
          if (panels) panels.buttons.inspector.current = el;
          const next = needs?.buttonRef;
          if (typeof next === 'function') next(el);
          else if (next) next.current = el;
        }}
      />
    </>
  );
}
