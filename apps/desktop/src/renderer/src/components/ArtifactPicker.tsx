import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { MESSAGE_ARTIFACT_LIMIT, type ArtifactMeta } from '@oide/protocol';
import { Icon, isTouch } from '@oide/ui';
import { invokeOr, ipcErrorMessage } from '../lib/bridge';
import { useRoomAbove } from '../lib/roomAbove';

export interface ArtifactPickerProps {
  /** The popover's id (the trigger's `aria-controls`). */
  id: string;
  projectId: string;
  /** The button that opens the picker: clicking it is the trigger's own toggle, not an outside click. */
  triggerRef: RefObject<HTMLElement | null>;
  /** Artifact ids not to list: the ones already attached and the host's own artifact. */
  exclude?: readonly string[];
  /** How many more artifacts it may add; the rest of the rows go disabled once that many are ticked. */
  max?: number;
  /** The per-message limit the note names ("Up to N artifacts per message"). */
  limit?: number;
  /** The ticked artifacts, in the order they were ticked. */
  onPick(list: ArtifactMeta[]): void;
  /** `restoreFocus`: Esc or Cancel hand focus back to the trigger; an outside click leaves it where the user clicked. */
  onClose(restoreFocus: boolean): void;
  /** Where the popover sits against its host (absolute positioning classes). */
  className?: string;
  /**
   * Inline in a panel (the Context row's Add context) instead of a popover: full width, no shadow,
   * no outside-click close (the panel has its own Cancel and Esc), a group rather than a dialog.
   */
  inline?: boolean;
  /** The confirm button's verb: "Attach" (default), "Add" (the Context row). */
  verb?: string;
  /** The note at the limit; default "Up to {limit} artifacts per message". */
  limitNote?: string;
  /** What shows when every artifact is excluded; default "Every artifact here is already attached." */
  allTakenNote?: string;
}

/**
 * Attach artifact: a popover that ticks several of the project's artifacts (`artifacts.list`) at once.
 * A filter field on top, a multi-select listbox of title and kind, then Attach N and Cancel.
 * Keyboard: the filter has focus first; ArrowDown (or Tab) goes into the list, arrows move, Space
 * ticks a row, Enter attaches (on a row with nothing ticked, that row), Esc closes and returns focus
 * to the trigger. Past `max` the unticked rows are disabled and a note says why. On a phone it takes the window's
 * width and only the height above the message box, where the list scrolls.
 */
export function ArtifactPicker({
  id,
  projectId,
  triggerRef,
  exclude = [],
  max = MESSAGE_ARTIFACT_LIMIT,
  limit = MESSAGE_ARTIFACT_LIMIT,
  onPick,
  onClose,
  className,
  inline = false,
  verb = 'Attach',
  limitNote,
  allTakenNote = 'Every artifact here is already attached.',
}: ArtifactPickerProps) {
  const [all, setAll] = useState<ArtifactMeta[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  /** Ticked ids, in the order ticked. */
  const [picked, setPicked] = useState<string[]>([]);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const filterId = useId();
  const listId = useId();
  const noteId = useId();

  useEffect(() => {
    let cancelled = false;
    invokeOr('artifacts.list', projectId ? { projectId } : {}, [] as ArtifactMeta[]).then(
      (l) => !cancelled && setAll(l),
      (err: unknown) => !cancelled && setError(ipcErrorMessage(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // Focus moves into the picker at once (the filter field) so Esc is handled here and does not
  // fall through to the global view.back. By touch the picker itself takes it: a field would open the keyboard over the list.
  useEffect(() => {
    (isTouch() && !inline ? wrap : filterRef).current?.focus();
  }, [inline]);
  const maxHeight = useRoomAbove(wrap, !inline);

  useEffect(() => {
    if (inline) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wrap.current?.contains(t) || triggerRef.current?.contains(t)) return;
      onClose(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [inline, onClose, triggerRef]);

  const excluded = useMemo(() => new Set(exclude), [exclude]);
  const available = useMemo(() => (all ?? []).filter((a) => !excluded.has(a.id)), [all, excluded]);
  const q = query.trim().toLowerCase();
  const rows = q ? available.filter((a) => a.title.toLowerCase().includes(q) || a.kind.includes(q)) : available;
  const atLimit = picked.length >= Math.max(0, max);
  const isDisabled = (a: ArtifactMeta) => atLimit && !picked.includes(a.id);

  const toggle = (a: ArtifactMeta) => {
    if (picked.includes(a.id)) setPicked((p) => p.filter((x) => x !== a.id));
    else if (!isDisabled(a)) setPicked((p) => [...p, a.id]);
  };

  const attach = (ids: readonly string[]) => {
    const byId = new Map((all ?? []).map((a) => [a.id, a]));
    const list = ids.map((x) => byId.get(x)).filter((a): a is ArtifactMeta => !!a);
    if (list.length) onPick(list);
  };

  const focusRow = (i: number) => {
    const n = Math.max(0, Math.min(rows.length - 1, i));
    setActive(n);
    rowRefs.current[n]?.focus();
  };

  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && rows.length) {
      e.preventDefault();
      focusRow(0);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      attach(picked);
    }
  };

  const onRowKey = (e: KeyboardEvent<HTMLDivElement>, i: number, a: ArtifactMeta) => {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusRow(i + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (i === 0) filterRef.current?.focus();
        else focusRow(i - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusRow(0);
        break;
      case 'End':
        e.preventDefault();
        focusRow(rows.length - 1);
        break;
      case ' ':
        e.preventDefault();
        toggle(a);
        break;
      case 'Enter':
        e.preventDefault();
        if (picked.length) attach(picked);
        else if (!isDisabled(a)) attach([a.id]);
        break;
    }
  };

  const activeRow = Math.min(active, Math.max(0, rows.length - 1));

  return (
    <div
      ref={wrap}
      id={id}
      role={inline ? 'group' : 'dialog'}
      aria-label={inline ? 'Pick artifacts' : 'Attach artifacts'}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose(true);
        }
      }}
      style={{ maxHeight }}
      className={
        inline
          ? `${className ?? ''} flex flex-col rounded-lg border border-line-3 bg-card focus:outline-none`
          : `${className ?? 'absolute bottom-[calc(100%+6px)] right-10'} z-30 w-[300px] phone:left-2 phone:right-2 phone:w-auto flex flex-col rounded-[10px] border border-line-3 bg-card shadow-dialog focus:outline-none`
      }
    >
      <div className="shrink-0 px-2 pt-2 pb-1.5 border-b border-line">
        <label htmlFor={filterId} className="sr-only">
          Filter artifacts
        </label>
        <div className="flex items-center gap-1.5 h-[28px] touch:h-11 px-2 rounded-md border border-line-3 bg-panel focus-within:border-accent">
          <Icon name="search" size={13} className="text-ink-3 shrink-0" />
          <input
            ref={filterRef}
            id={filterId}
            type="text"
            value={query}
            placeholder="Filter artifacts"
            autoComplete="off"
            spellCheck={false}
            aria-controls={listId}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onFilterKey}
            className="flex-1 min-w-0 touch:h-full border-0 outline-none bg-transparent text-[12.5px] text-ink placeholder:text-ink-3 focus-visible:outline-none"
          />
        </div>
      </div>
      <div className="max-h-[220px] phone:max-h-[calc(var(--app-height)*0.5)] min-h-0 overflow-auto overscroll-contain py-1">
        {error && <div className="px-3 py-2 text-[12px] text-bad">{error}</div>}
        {!all && !error && <div className="px-3 py-2 text-[12px] text-ink-3">Loading…</div>}
        {all && all.length === 0 && <div className="px-3 py-2 text-[12px] text-ink-3">No artifacts in this project yet.</div>}
        {all && all.length > 0 && available.length === 0 && <div className="px-3 py-2 text-[12px] text-ink-3">{allTakenNote}</div>}
        {available.length > 0 && rows.length === 0 && <div className="px-3 py-2 text-[12px] text-ink-3">No artifact matches “{query.trim()}”.</div>}
        {rows.length > 0 && (
          <div id={listId} role="listbox" aria-label="Artifacts" aria-multiselectable="true" {...(atLimit ? { 'aria-describedby': noteId } : {})}>
            {rows.map((a, i) => {
              const on = picked.includes(a.id);
              const off = isDisabled(a);
              return (
                <div
                  key={a.id}
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  role="option"
                  aria-selected={on}
                  aria-disabled={off || undefined}
                  tabIndex={i === activeRow ? 0 : -1}
                  onFocus={() => setActive(i)}
                  onClick={() => toggle(a)}
                  onKeyDown={(e) => onRowKey(e, i, a)}
                  className={`w-full flex items-center gap-2 h-9 touch:h-11 px-3 text-[12.5px] text-ink outline-none select-none ${off ? 'opacity-50 cursor-default' : 'cursor-pointer hover:bg-selected'} focus-visible:bg-selected`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-[14px] h-[14px] shrink-0 rounded-[4px] border flex items-center justify-center ${on ? 'bg-accent border-accent text-on-accent' : 'border-line-3'}`}
                  >
                    {on && <Icon name="check" size={11} />}
                  </span>
                  <span className="flex-1 truncate">{a.title}</span>
                  <span className="text-[11px] text-ink-3 capitalize">{a.kind}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {atLimit && available.length > 0 && (
        <div id={noteId} className="shrink-0 px-3 py-1.5 border-t border-line text-[11.5px] text-ink-3">
          {limitNote ?? `Up to ${limit} artifacts per message`}
        </div>
      )}
      <div className="shrink-0 flex items-center justify-end gap-2 px-2 py-2 border-t border-line">
        <button
          type="button"
          onClick={() => onClose(true)}
          className="h-[28px] touch:h-11 px-2.5 touch:px-4 rounded-[7px] border border-line-3 bg-transparent text-ink-2 text-[12px] hover:bg-raised"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={picked.length === 0}
          onClick={() => attach(picked)}
          className="h-[28px] touch:h-11 px-2.5 touch:px-4 rounded-[7px] border-0 bg-accent text-on-accent text-[12px] font-medium hover:brightness-110 disabled:opacity-50"
        >
          {picked.length ? `${verb} ${picked.length}` : verb}
        </button>
      </div>
    </div>
  );
}
