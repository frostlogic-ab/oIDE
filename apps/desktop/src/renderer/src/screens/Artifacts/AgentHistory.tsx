/**
 * The Agent panel's History (artifacts.md › The artifact agent › History): every conversation the
 * artifact had, newest first, live and ended. Each row: a title from its first message, when it started
 * and was last active, its model and status, the versions it wrote with Compare, and Delete for an
 * ended one. A row opens that conversation in the panel (an ended one read-only, with Continue).
 *
 * Keyboard: the History button's shortcut (`artifacts.agentHistory`, Ctrl/Cmd+Shift+H) opens and closes
 * it, Up / Down / Home / End move between rows, Enter opens one, Esc closes and returns to the button.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { AgentSummary, ArtifactMeta, ArtifactVersion } from '@oide/protocol';
import { Button, Dialog, IconButton, StatusDot, cn, modelFamily } from '@oide/ui';
import { useShortcutLabel } from '../../lib/useKeymap';
import { useAgents } from '../../stores/agents';
import { deleteAgentPermanently, useArchive } from '../../stores/archive';
import { toast } from '../../stores/ui';
import { artifactConversations, conversationCompare, conversationVersionsLabel, relativeTime, type ConversationRow } from './model';

/** The History button's state, shared by the panel's three views (no agent, the live one, an ended one). */
export interface HistoryControl {
  open: boolean;
  toggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  listId: string;
}

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function HistoryButton({ control }: { control: HistoryControl }) {
  const keys = useShortcutLabel('artifacts.agentHistory');
  return (
    <IconButton
      ref={control.buttonRef}
      icon="history"
      aria-label="Conversation history"
      aria-expanded={control.open}
      aria-controls={control.open ? control.listId : undefined}
      title={`Conversation history${keys ? ` (${keys})` : ''}`}
      onClick={control.toggle}
      className={control.open ? '!bg-selected !text-ink' : undefined}
    />
  );
}

const STATE_LABEL: Record<ConversationRow['state'], string> = { live: 'Live', idle: 'Idle', ended: 'Ended' };

function modelLabel(a: AgentSummary): string {
  return a.provider === 'antigravity' || a.provider === 'codex' ? a.model : modelFamily(a.model);
}

export interface HistoryListProps {
  meta: ArtifactMeta;
  id: string;
  versions: readonly ArtifactVersion[];
  /** The conversation the panel shows (its row is marked and focused first). */
  current?: string;
  onOpen: (agent: AgentSummary) => void;
  /** Compare two versions in the open view; left out where it has no Compare (boards). */
  onCompare?: (from: number, to: number) => void;
  onClose: () => void;
}

export function HistoryList({ meta, id, versions, current, onOpen, onCompare, onClose }: HistoryListProps) {
  const live = useAgents((s) => s.byId);
  const held = useArchive((s) => s.byId);
  const [loaded, setLoaded] = useState(false);
  const now = useNow();
  useEffect(() => {
    let on = true;
    void useArchive
      .getState()
      .loadArtifact(meta.id)
      .finally(() => on && setLoaded(true));
    return () => {
      on = false;
    };
  }, [meta.id]);
  const rows = useMemo(() => artifactConversations(Object.values(live), Object.values(held), meta.id, versions), [live, held, meta.id, versions]);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);

  // On open (once the rows are in): the row of the conversation shown, else the newest.
  useEffect(() => {
    if (focused.current) return;
    if (!rows.length) {
      if (loaded) listRef.current?.focus();
      return;
    }
    focused.current = true;
    const i = Math.max(0, rows.findIndex((r) => r.agent.id === current));
    rowRefs.current[i]?.focus();
  }, [rows, current, loaded]);

  // Main asks "Delete this conversation permanently?" first (a native dialog); nothing is deleted on one click.
  const deleteConversation = async (a: AgentSummary) => {
    if (!(await deleteAgentPermanently(a.id))) return;
    toast(`Deleted the conversation "${a.title}".`, 'info');
    // Its row (and maybe the focused button) is gone: keep focus in the list.
    listRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    const buttons = rowRefs.current.slice(0, rows.length).filter((b): b is HTMLButtonElement => !!b);
    if (!buttons.length) return;
    const at = buttons.findIndex((b) => b === document.activeElement || b.parentElement?.contains(document.activeElement));
    let next = -1;
    if (e.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(buttons.length - 1, at + 1);
    else if (e.key === 'ArrowUp') next = at < 0 ? 0 : Math.max(0, at - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = buttons.length - 1;
    if (next < 0) return;
    e.preventDefault();
    buttons[next]!.focus();
  };

  return (
    <div
      ref={listRef}
      id={id}
      role="region"
      aria-label="Conversation history"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="absolute inset-x-0 top-11 bottom-0 z-20 flex flex-col bg-panel outline-none"
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line shrink-0">
        <h4 className="m-0 text-[12.5px] font-semibold text-ink">History</h4>
        <span className="text-[11.5px] text-ink-3">{rows.length === 1 ? '1 conversation' : `${rows.length} conversations`}</span>
        <span className="flex-1" />
        <IconButton icon="close" iconSize={13} aria-label="Close history" title="Close history (Esc)" onClick={onClose} />
      </div>
      {rows.length === 0 ? (
        <p className="m-0 px-4 py-4 text-[12px] text-ink-3">{loaded ? 'No conversations with this artifact yet. Your first message starts one.' : 'Loading…'}</p>
      ) : (
        <ul aria-label="Conversations, newest first" className="m-0 p-0 list-none flex-1 min-h-0 overflow-auto">
          {rows.map((row, i) => {
            const a = row.agent;
            const label = conversationVersionsLabel(row.versions);
            const compare = conversationCompare(row.versions);
            const isCurrent = a.id === current;
            return (
              <li key={a.id} className={cn('flex items-start gap-1 px-2 py-1.5 border-b border-line-2', isCurrent && 'bg-selected')}>
                <button
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  type="button"
                  aria-current={isCurrent ? 'true' : undefined}
                  onClick={() => onOpen(a)}
                  className="flex-1 min-w-0 flex flex-col gap-0.5 text-left rounded-md border-0 bg-transparent px-1.5 py-1 hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    {row.state === 'ended' ? <span aria-hidden="true" className="w-2 h-2 shrink-0 rounded-full border border-line-3" /> : <StatusDot status={a.status} size={8} />}
                    <span className="truncate text-[12.5px] font-medium text-ink" title={a.title}>
                      {a.title}
                    </span>
                  </span>
                  <span className="text-[11.5px] text-ink-3 truncate">
                    {STATE_LABEL[row.state]} · started {relativeTime(a.createdAt, now)} · active {relativeTime(a.archived?.at && a.archived.at > a.updatedAt ? a.archived.at : a.updatedAt, now)} · {modelLabel(a)}
                  </span>
                  <span className="text-[11.5px] text-ink-3">{label ? `Wrote ${label}` : 'Wrote no versions'}</span>
                </button>
                {compare && onCompare && (
                  <Button
                    size={28}
                    variant="ghost"
                    className="shrink-0 mt-0.5"
                    aria-label={`Compare v${compare.from} with v${compare.to} (${a.title})`}
                    title={`Compare v${compare.from} with v${compare.to}: what this conversation changed`}
                    onClick={() => {
                      onCompare(compare.from, compare.to);
                      onClose();
                    }}
                  >
                    Compare
                  </Button>
                )}
                {row.state === 'ended' && (
                  <IconButton
                    icon="trash"
                    iconSize={14}
                    className="mt-0.5"
                    aria-label={`Delete ${a.title} permanently…`}
                    title="Delete this conversation permanently… (asks first)"
                    onClick={() => void deleteConversation(a)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * "Stop it and …?": asked before New conversation or Continue end a conversation that is still working.
 */
export function StopFirstDialog({ open, title, action, onCancel, onConfirm }: { open: boolean; title: string; action: string; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={`Stop it and ${action}?`}
      description={`"${title}" is still working. Stopping ends its turn; the conversation stays in History and you can continue it later.`}
      footer={
        <>
          <Button size={32} variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size={32} variant="danger" onClick={onConfirm}>
            Stop and {action}
          </Button>
        </>
      }
    />
  );
}
