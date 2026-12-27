import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Button, IconButton, isTouch } from '@oide/ui';
import type { FileDiff, ReviewComment } from '@oide/protocol';
import { commentLine, displayText, parseHunks, toRows, type DiffLine, type DiffRow } from './diff';
import { isImeComposing } from '../../lib/ime';

/** Rows above this count are virtualized (only the visible window is in the DOM). */
export const VIRTUALIZE_AFTER = 400;

/** A row's height before it is measured: taller for a finger (`touch:min-h-8`). */
const rowHeight = () => (isTouch() ? 32 : 20);
/** Keys that scroll the focused diff. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** Canvas colours (Review.dc.html): hunk header, context, addition, deletion. */
const ROW_STYLE: Record<DiffLine['kind'] | 'hunk', CSSProperties> = {
  hunk: { color: '#9AA3AE', background: '#131822' },
  context: { color: '#B8BFC9' },
  add: { background: '#12261D', color: '#A8E0C6' },
  del: { background: '#2A1618', color: '#F4B8B8' },
  'no-newline': { color: '#9AA3AE' },
};

export interface Composer {
  path: string;
  rowKey: string;
  line: number;
  removed: boolean;
  /** Rewording this comment, not adding one: its id and the text it has. */
  editing?: { id: string; body: string };
}

/** Key of an unsent comment draft: one per file, side and line. */
export const draftKey = (path: string, removed: boolean, line: number) => `${path}\u0000${removed ? 'old' : 'new'}:${line}`;

/** Key of the unsaved new text of a comment that is being reworded. */
export const editKey = (commentId: string) => `edit:${commentId}`;

/** Where a composer's text is kept until it is added. */
export const composerKey = (c: Composer) => (c.editing ? editKey(c.editing.id) : draftKey(c.path, c.removed, c.line));

export interface UnifiedDiffHandle {
  scrollToHunk(index: number): void;
  /** Scroll to a line: `new` numbers (default) or, for comments on removed lines, `old` numbers. */
  scrollToLine(line: number, side?: 'old' | 'new'): void;
}

export interface UnifiedDiffProps {
  file: FileDiff;
  comments: ReviewComment[];
  composer: Composer | null;
  onOpenComposer(c: Composer): void;
  /** Cancel: closes the composer and discards its draft. */
  onCancelComposer(): void;
  /** Esc: closes the composer but keeps its draft (the line shows a draft marker). Defaults to cancel. */
  onCloseComposer?(): void;
  /** Unsent text for a composer location (see `draftKey`); seeds the composer when it reopens. */
  getDraft?(key: string): string;
  /** Called on every edit of the composer text so the parent can keep it across line and file switches. */
  onDraftChange?(key: string, body: string): void;
  /** Draft keys that currently hold text; those lines show a draft marker. */
  draftKeys?: ReadonlySet<string>;
  onAddComment(body: string): Promise<void> | void;
  onDeleteComment?(id: string): void;
  /**
   * The comment box sits under the diff instead of in it (a phone): it and its buttons stay in view above the keyboard
   * wherever the diff is scrolled, and the line it is about is marked and kept in view.
   */
  docked?: boolean;
  /** Called with the hunk index nearest the top as the user scrolls. */
  onHunkInView?(index: number): void;
}

/**
 * Custom unified diff from a FileDiff patch: hunk headers, one new-side line-number column (removed
 * lines have none, as on the canvas), add/del colours, click a line to comment on it, existing
 * comment threads inline. Long diffs are virtualized.
 */
export const UnifiedDiff = forwardRef<UnifiedDiffHandle, UnifiedDiffProps>(function UnifiedDiff(
  { file, comments, composer, onOpenComposer, onCancelComposer, onCloseComposer, getDraft, onDraftChange, draftKeys, onAddComment, onDeleteComment, docked = false, onHunkInView },
  ref,
) {
  const rows = useMemo(() => toRows(parseHunks(file.patch)), [file.patch]);
  const scroller = useRef<HTMLDivElement>(null);
  // Width of the visible diff column: comment cards are sized to it and stick to the left edge,
  // so they stay whole while long lines scroll sideways underneath.
  const [visibleWidth, setVisibleWidth] = useState<number | undefined>(undefined);
  const hasScroller = rows.length > 0 && !file.binary;
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      setVisibleWidth(el.clientWidth);
      // The keyboard, or the box itself, took room: the line it is about may be under it.
      showDockedRow.current();
    });
    ro.observe(el);
    setVisibleWidth(el.clientWidth);
    return () => ro.disconnect();
    // The scroller only exists when there are rows to show.
  }, [hasScroller]);
  const virtual = rows.length > VIRTUALIZE_AFTER;
  const v = useVirtualizer({
    count: virtual ? rows.length : 0,
    getScrollElement: () => scroller.current,
    estimateSize: rowHeight,
    overscan: 40,
  });

  // Threads by side and line: a comment on a removed line sits under that removed line (old number),
  // never under the new-side line that happens to share its number.
  const byLine = useMemo(() => {
    const m = new Map<string, ReviewComment[]>();
    for (const c of comments) if (c.line !== undefined) m.set(threadKey(c.side, c.line), [...(m.get(threadKey(c.side, c.line)) ?? []), c]);
    return m;
  }, [comments]);
  const fileLevel = comments.filter((c) => c.line === undefined);

  const indexOf = (pred: (r: DiffRow) => boolean) => rows.findIndex(pred);
  const scrollToIndex = (i: number) => {
    if (i < 0) return;
    steppedTo.current = null;
    if (virtual) v.scrollToIndex(i, { align: 'start' });
    else scroller.current?.querySelector<HTMLElement>(`[data-row="${i}"]`)?.scrollIntoView({ block: 'start' });
  };
  // The change stepped to. The last changes of a file cannot reach the top, so until the person scrolls, where the
  // scrolling ended does not say which one is current (Next would find the same change again and never the next file).
  const steppedTo = useRef<number | null>(null);
  useImperativeHandle(ref, () => ({
    scrollToHunk: (h) => {
      scrollToIndex(indexOf((r) => r.type === 'hunk' && r.hunk === h));
      steppedTo.current = h;
    },
    scrollToLine: (n, side = 'new') =>
      scrollToIndex(indexOf((r) => r.type === 'line' && (side === 'old' ? r.line.kind === 'del' && r.line.oldLine === n : r.line.kind !== 'del' && r.line.newLine === n))),
  }));

  // Another file starts at its top, not where the last one was scrolled to.
  useLayoutEffect(() => {
    steppedTo.current = null;
    scroller.current?.scrollTo?.({ top: 0, left: 0 });
  }, [file.path]);

  const dockedRow = docked && composer?.path === file.path ? composer.rowKey : undefined;
  const showDockedRow = useRef(() => {});
  showDockedRow.current = () => {
    if (dockedRow === undefined) return;
    scroller.current?.querySelector(`[data-row="${indexOf((r) => r.key === dockedRow)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  };
  useEffect(() => showDockedRow.current(), [dockedRow]);

  // Report the hunk at the top of the viewport (for hunk navigation).
  useEffect(() => {
    const el = scroller.current;
    if (!el || !onHunkInView) return;
    const onScroll = () => {
      if (steppedTo.current !== null) return onHunkInView(steppedTo.current);
      const top = el.getBoundingClientRect().top;
      // The first row in view knows its hunk, also when that hunk's header is far above and not in the DOM.
      const first = [...el.querySelectorAll<HTMLElement>('[data-row]')].find((node) => node.getBoundingClientRect().bottom - top > 4);
      onHunkInView(rows[Number(first?.dataset.row ?? 0)]?.hunk ?? 0);
    };
    const onPersonScrolls = (e: Event) => {
      if (!(e instanceof KeyboardEvent) || SCROLL_KEYS.has(e.key)) steppedTo.current = null;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) el.addEventListener(type, onPersonScrolls, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) el.removeEventListener(type, onPersonScrolls);
    };
  }, [onHunkInView, rows]);

  const renderRow = (row: DiffRow, index: number): ReactNode => {
    if (row.type === 'hunk') {
      return (
        <div className="flex min-h-5 touch:min-h-8" style={ROW_STYLE.hunk} data-hunk-header={row.hunk}>
          <span className="w-11 flex-[0_0_44px]" aria-hidden="true" />
          <span className={`${CODE} pl-2.5`}>{row.text}</span>
        </div>
      );
    }
    const { line } = row;
    const n = commentLine(line);
    const removed = line.kind === 'del';
    const open = !docked && composer?.rowKey === row.key && composer.path === file.path;
    const thread = removed ? (line.oldLine !== undefined ? byLine.get(threadKey('old', line.oldLine)) : undefined) : line.newLine !== undefined ? byLine.get(threadKey('new', line.newLine)) : undefined;
    const clickable = n !== undefined && line.kind !== 'no-newline';
    const hasDraft = clickable && !open && !!draftKeys?.has(draftKey(file.path, removed, n!));
    const openComposer = () => clickable && onOpenComposer({ path: file.path, rowKey: row.key, line: n!, removed });
    return (
      <>
        <div
          className={`flex min-h-5 touch:min-h-8 ${row.key === dockedRow ? 'shadow-[inset_2px_0_0_var(--color-accent)] ' : ''}${clickable ? 'cursor-pointer hover:shadow-[inset_2px_0_0_var(--color-accent)]' : ''}`}
          style={ROW_STYLE[line.kind]}
          data-kind={line.kind}
          onClick={(e) => {
            if (window.getSelection()?.toString()) return; // let people select text
            if ((e.target as HTMLElement).closest('button')) return;
            openComposer();
          }}
        >
          {clickable ? (
            <button
              type="button"
              className="w-11 flex-[0_0_44px] text-right pr-2.5 text-ink-3 select-none bg-transparent border-0 p-0 font-mono text-[12px] leading-5 cursor-pointer touch:flex touch:justify-end touch:items-start touch:pt-1.5 focus-visible:outline focus-visible:outline-accent"
              aria-label={`${removed ? `Comment on removed line ${n}` : `Comment on line ${n}`}${hasDraft ? ' (draft)' : ''}`}
              onClick={openComposer}
            >
              {hasDraft && <span aria-hidden="true" className="inline-block w-1.5 h-1.5 mr-1 rounded-full bg-accent align-middle" />}
              {line.kind === 'del' ? '' : line.newLine}
            </button>
          ) : (
            <span className="w-11 flex-[0_0_44px] text-right pr-2.5 text-ink-3 select-none" />
          )}
          <span className={`${CODE} pl-2.5`}>{displayText(line)}</span>
        </div>
        {(!!thread?.length || (open && !!composer)) && (
          <div className="sticky left-0" style={{ width: visibleWidth ?? '100%' }}>
            {thread?.map((c) => (
              <CommentCard
                key={c.id}
                c={c}
                onDelete={onDeleteComment}
                unsaved={draftKeys?.has(editKey(c.id))}
                onEdit={() => onOpenComposer({ path: file.path, rowKey: row.key, line: n!, removed, editing: { id: c.id, body: c.body } })}
              />
            ))}
            {open && composerBox(`${index}:`)}
          </div>
        )}
      </>
    );
  };

  const composerBox = (place: string) =>
    composer && (
      <CommentComposer
        key={`${place}${composerKey(composer)}`}
        composer={composer}
        docked={docked}
        initialBody={getDraft?.(composerKey(composer)) || (composer.editing?.body ?? '')}
        // Text that is back to what the comment says is no draft.
        onDraftChange={(body) => onDraftChange?.(composerKey(composer), body === composer.editing?.body ? '' : body)}
        onCancel={onCancelComposer}
        onClose={onCloseComposer ?? onCancelComposer}
        onAdd={onAddComment}
      />
    );

  if (file.binary) return <Notice>Binary file. Open it in the editor to see it.</Notice>;
  if (!rows.length) return <Notice>{file.status === 'renamed' ? `Renamed from ${file.oldPath ?? 'another path'}, no content changes.` : 'No content changes (mode only).'}</Notice>;

  return (
    <>
      <div
        ref={scroller}
        className="font-mono flex-1 min-h-0 overflow-auto [scrollbar-width:auto] text-[12px] leading-5 py-2.5"
        role="region"
        aria-label={`Changes in ${file.path}`}
        tabIndex={0}
      >
        {fileLevel.map((c) => (
          <CommentCard key={c.id} c={c} onDelete={onDeleteComment} />
        ))}
        {virtual ? (
          <div style={{ height: v.getTotalSize(), position: 'relative', width: '100%' }} className={FULL_LINES}>
            {v.getVirtualItems().map((vi) => (
              <div
                key={rows[vi.index]!.key}
                data-index={vi.index}
                data-row={vi.index}
                ref={v.measureElement}
                style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vi.start}px)` }}
              >
                {renderRow(rows[vi.index]!, vi.index)}
              </div>
            ))}
          </div>
        ) : (
          <div className={`${FULL_LINES} w-full`}>
            {rows.map((r, i) => (
              <div key={r.key} data-row={i}>
                {renderRow(r, i)}
              </div>
            ))}
          </div>
        )}
      </div>
      {dockedRow !== undefined && composerBox('')}
    </>
  );
});

/** A line's text. On a phone a long line wraps, so it is read without scrolling sideways; elsewhere it stays on one line. */
const CODE = 'flex-1 whitespace-pre touch:py-1.5 phone:min-w-0 phone:whitespace-pre-wrap phone:wrap-anywhere';
/** The rows are as wide as the longest line, which scrolls sideways; a phone wraps lines instead. */
const FULL_LINES = 'min-w-max phone:min-w-0';

const threadKey = (side: 'old' | 'new', line: number) => `${side}:${line}`;

function Notice({ children }: { children: ReactNode }) {
  return <div className="flex-1 px-5 py-6 text-[12.5px] text-ink-3">{children}</div>;
}

const PARTS = 'bg-card font-sans text-[13px] flex flex-col gap-2 whitespace-normal';
const BOX = `my-1.5 mr-5 ml-[54px] phone:mx-2 p-3 border border-line-3 rounded-lg ${PARTS}`;
/** The comment box under the diff: it never gives way, the diff above it does. */
const DOCK = `shrink-0 px-3 py-2.5 border-t border-line-3 ${PARTS}`;

function CommentComposer({
  composer,
  docked,
  initialBody,
  onDraftChange,
  onCancel,
  onClose,
  onAdd,
}: {
  composer: Composer;
  docked: boolean;
  initialBody: string;
  onDraftChange(body: string): void;
  onCancel(): void;
  onClose(): void;
  onAdd(body: string): Promise<void> | void;
}) {
  const [body, setBody] = useState(initialBody);
  const [busy, setBusy] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const id = `comment-${composer.rowKey}`;
  useEffect(() => ta.current?.focus(), []);
  const submit = async () => {
    if (!body.trim() || busy) return;
    setBusy(true);
    try {
      await onAdd(body.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={docked ? DOCK : BOX} data-testid="comment-box" onClick={(e) => e.stopPropagation()}>
      <span className="text-[12px] text-ink-3">
        Your comment on {composer.removed ? 'removed line' : 'line'} {composer.line} · goes to the agent
      </span>
      <label htmlFor={id} className="sr-only">
        Comment for the agent
      </label>
      <textarea
        id={id}
        ref={ta}
        rows={2}
        value={body}
        onChange={(e) => {
          setBody(e.target.value);
          onDraftChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void submit();
          }
        }}
        className="resize-none px-2.5 py-2 rounded-md border border-line-3 bg-chrome text-ink text-[13px] font-sans leading-normal outline-none focus:border-accent"
      />
      <div className="flex gap-2 justify-end">
        <Button variant="secondary" size={28} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" size={28} disabled={!body.trim() || busy} onClick={() => void submit()}>
          {composer.editing ? 'Save' : 'Add to feedback'}
        </Button>
      </div>
    </div>
  );
}

const SEVERITY_COLOR: Record<NonNullable<ReviewComment['severity']>, string> = { blocker: '#F08A8A', major: '#F2C078', minor: '#9AA3AE' };

function CommentCard({ c, onDelete, onEdit, unsaved }: { c: ReviewComment; onDelete?: (id: string) => void; onEdit?: () => void; unsaved?: boolean }) {
  const reviewer = c.author === 'reviewer';
  const where = c.line !== undefined ? `${c.side === 'old' ? 'removed line' : 'line'} ${c.line}` : 'this file';
  const who = reviewer ? 'Reviewer comment' : 'Your comment';
  return (
    <div className={BOX} role="note" aria-label={`${who} on ${where}`}>
      <div className="flex items-center gap-2">
        <span className="text-[12px] text-ink-3 flex-1 flex items-center gap-1.5 flex-wrap">
          {reviewer && <span className="font-semibold text-accent">Reviewer</span>}
          {reviewer && c.severity && (
            <span className="font-semibold" style={{ color: SEVERITY_COLOR[c.severity] }}>
              {c.severity}
            </span>
          )}
          <span>
            {reviewer ? `On ${where}` : `Your comment on ${where}`} · {c.sent ? 'sent to the agent' : 'not sent yet'}
            {unsaved && ' · edit not saved'}
          </span>
        </span>
        {/* Only by touch or in a phone's window: at a desk Review stays as it is on the canvas. */}
        {!c.sent && !reviewer && onEdit && (
          <span className="hidden touch:contents phone:contents">
            <IconButton icon="pencil" aria-label="Edit comment" size={28} onClick={onEdit} />
          </span>
        )}
        {!c.sent && onDelete && <IconButton icon="trash" aria-label="Delete comment" size={28} onClick={() => onDelete(c.id)} />}
      </div>
      <span className="text-ink-2 leading-normal whitespace-pre-wrap">{c.body}</span>
    </div>
  );
}
