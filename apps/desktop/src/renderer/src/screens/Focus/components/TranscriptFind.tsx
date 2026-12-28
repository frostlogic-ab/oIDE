/**
 * Find in transcript (Focus). Ctrl/Cmd+F (`focus.find`, rebindable in Settings › Keys) opens a
 * small bar pinned to the top of the transcript. Matching runs over the row model (model/find.ts),
 * so rows the virtualizer has not rendered are found; navigating scrolls the virtualizer to the row.
 * Visible occurrences are painted with the CSS Custom Highlight API (no DOM changes to the rows).
 *
 * By touch it opens from the header (More › Find in transcript, SessionHeader.tsx).
 *
 * Keys: Enter next, Shift+Enter previous, Esc closes and gives focus back to where it was.
 * Ctrl/Cmd+F is left alone in text fields, editors and terminals other than the bar's own input.
 * Telemetry: one `focus_transcript_find` (bucketed result count, never the query) per search
 * session, sent when the bar closes or the transcript goes away.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Icon, IconButton, Spinner, isPhone } from '@oide/ui';
import { isEditableTarget } from '../../../lib/keymap';
import { onResize } from '../../../lib/roomAbove';
import { trackTranscriptFind } from '../../../lib/telemetry';
import { useKeymapScope } from '../../../lib/useKeymap';
import { countLabel, findMatches, relocate, startIndex, stepIndex, type FindAnchor, type FindMatch } from '../model/find';
import type { ViewRow } from './rows';

export const FIND_HIGHLIGHT = 'oide-transcript-find';
export const FIND_HIGHLIGHT_CURRENT = 'oide-transcript-find-current';

/**
 * Ctrl/Cmd+F belongs to whatever text field, editor or terminal has focus, except the bar's own input
 * and fields marked `data-transcript-find` (the composer: it has no find of its own and is usually focused).
 */
function keepsFindKey(target: EventTarget | null, own: HTMLInputElement | null): boolean {
  if (!target || target === own) return false;
  const el = target as Element;
  if (typeof el.closest === 'function' && el.closest('[data-transcript-find]') !== null) return false;
  if (isEditableTarget(target)) return true;
  return typeof el.closest === 'function' && el.closest('.xterm') !== null;
}

export interface TranscriptFind {
  open: boolean;
  query: string;
  matches: FindMatch[];
  /** Index into `matches`, -1 when none. */
  current: number;
  /** Row keys with at least one match. */
  matchKeys: ReadonlySet<string>;
  currentKey?: string;
  currentOccurrence: number;
  inputRef: RefObject<HTMLInputElement | null>;
  setQuery(q: string): void;
  step(dir: 1 | -1): void;
  /** Opens the bar, or goes back to its field when it is open. */
  show(): void;
  close(): void;
}

export interface UseTranscriptFindOptions {
  rows: readonly ViewRow[];
  /** Scroll the virtualizer to a row (and stop following the tail). */
  scrollToRow(index: number): void;
  /** First row in view, where a new search starts. */
  firstVisibleRow(): number;
  /** Where focus goes on close when the element that had it is gone. */
  fallbackFocus(): void;
}

export function useTranscriptFind({ rows, scrollToRow, firstVisibleRow, fallbackFocus }: UseTranscriptFindOptions): TranscriptFind {
  const [open, setOpen] = useState(false);
  const [query, setQueryState] = useState('');
  const [anchor, setAnchor] = useState<FindAnchor | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  /** Result count of the session's last non-blank query; null until one was typed. */
  const lastResults = useRef<number | null>(null);

  const matches = useMemo(() => (open ? findMatches(rows, query) : []), [open, rows, query]);
  const current = useMemo(() => relocate(matches, anchor), [matches, anchor]);
  const matchKeys = useMemo(() => new Set(matches.map((m) => m.key)), [matches]);

  useEffect(() => {
    if (open && query.trim()) lastResults.current = matches.length;
  }, [open, query, matches.length]);

  // Navigating away with the bar open still ends the session.
  useEffect(
    () => () => {
      if (lastResults.current !== null) trackTranscriptFind(lastResults.current);
      lastResults.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open]);

  const goTo = useCallback(
    (m: FindMatch | undefined) => {
      setAnchor(m ?? null);
      if (m) scrollToRow(m.rowIndex);
    },
    [scrollToRow],
  );

  const setQuery = useCallback(
    (q: string) => {
      setQueryState(q);
      const next = findMatches(rows, q);
      // Search on from the current match (typing narrows it), or from the top of the view.
      const from = current >= 0 ? matches[current]!.rowIndex : firstVisibleRow();
      goTo(next[startIndex(next, from)]);
    },
    [rows, current, matches, firstVisibleRow, goTo],
  );

  const step = useCallback(
    (dir: 1 | -1) => {
      const i = stepIndex(current, matches.length, dir);
      if (i >= 0) goTo(matches[i]);
    },
    [current, matches, goTo],
  );

  const openFind = useCallback(() => {
    if (open) {
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }
    const active = document.activeElement;
    returnTo.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setOpen(true);
  }, [open]);

  const close = useCallback(() => {
    if (lastResults.current !== null) trackTranscriptFind(lastResults.current);
    lastResults.current = null;
    // Drawn at once: a phone's message box is hidden while the bar is open, and may be what gets the focus back.
    flushSync(() => {
      setOpen(false);
      setQueryState('');
      setAnchor(null);
    });
    const back = returnTo.current;
    returnTo.current = null;
    if (back?.isConnected) back.focus();
    else fallbackFocus();
  }, [fallbackFocus]);

  useKeymapScope('transcript-find', {
    'focus.find': (e) => {
      if (keepsFindKey(e.target, inputRef.current)) return false;
      openFind();
    },
  });
  // While open, Esc anywhere in Focus closes the bar before it would go back to the Wall.
  useKeymapScope('transcript-find-open', { 'view.back': () => close() }, { enabled: open });

  const m = current >= 0 ? matches[current] : undefined;
  return { open, query, matches, current, matchKeys, currentKey: m?.key, currentOccurrence: m?.occurrence ?? -1, inputRef, setQuery, step, show: openFind, close };
}

export interface FindBarProps {
  find: TranscriptFind;
  hasMore: boolean;
  loading: boolean;
  onLoadOlder(): void;
}

export function FindBar({ find, hasMore, loading, onLoadOlder }: FindBarProps) {
  const { query, matches, current, inputRef, setQuery, step, close } = find;
  const label = countLabel(current, matches.length, query);
  const none = matches.length === 0;
  // A phone's session scrolls as a whole: the bar and the transcript under it come to its top, also once the keyboard opens.
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bar.current;
    if (el && isPhone()) return onResize([el.closest('main')], () => el.scrollIntoView?.({ block: 'start' }));
  }, []);

  const onBarKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  };

  return (
    // On a phone a row above the transcript: laid over it, the bar would hide a large part of what is left with the keyboard open.
    <div ref={bar} role="search" aria-label="Find in transcript" onKeyDown={onBarKey} className="absolute top-2 right-5 z-10 flex flex-col items-end gap-1 phone:static phone:order-first phone:shrink-0 phone:items-stretch phone:px-2 phone:py-1.5">
      <div className="flex items-center gap-1 h-9 touch:h-[46px] pl-2 pr-1 touch:pr-0 rounded-lg border border-line-3 bg-card shadow-dialog phone:shadow-none">
        <Icon name="search" size={14} className="text-ink-3 phone:hidden" />
        <input
          ref={inputRef}
          type="text"
          aria-label="Find in transcript"
          placeholder="Find in transcript"
          spellCheck={false}
          autoComplete="off"
          enterKeyHint="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onInputKey}
          className="w-[200px] phone:w-auto phone:flex-1 phone:min-w-0 h-7 touch:h-11 px-1.5 rounded-sm border border-transparent bg-chrome text-[12.5px] text-ink placeholder:text-ink-4 outline-none focus:border-accent"
        />
        <span aria-live="polite" className={`min-w-[64px] phone:min-w-0 px-1 text-[11.5px] tabular-nums text-right whitespace-nowrap ${query.trim() && none ? 'text-bad' : 'text-ink-3'}`}>
          {label}
        </span>
        <IconButton icon="arrow-up" iconSize={14} aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={none} onClick={() => step(-1)} />
        <IconButton icon="arrow-down" iconSize={14} aria-label="Next match" title="Next match (Enter)" disabled={none} onClick={() => step(1)} />
        <IconButton icon="close" iconSize={14} aria-label="Close find" title="Close (Esc)" onClick={close} />
      </div>
      {(hasMore || loading) && (
        <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-line-2 bg-card text-[11.5px] text-ink-3">
          <span>Searching loaded messages</span>
          <span aria-hidden="true">·</span>
          {loading ? (
            <span className="flex items-center gap-1.5">
              <Spinner size={11} label="Loading older messages" /> Loading…
            </span>
          ) : (
            <button type="button" onClick={onLoadOlder} className="border-0 bg-transparent p-0 touch:min-h-11 touch:px-2 text-link text-[11.5px] hover:text-link-hover">
              Load older
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface HighlightRegistry {
  set(name: string, value: unknown): void;
  delete(name: string): void;
}
type HighlightCtor = new (...ranges: Range[]) => unknown;

/**
 * Paint the occurrences of `query` inside the rendered rows that match, with the CSS Custom
 * Highlight API (styled in focus.css). The current occurrence is the nth one in the current row's
 * text; the DOM text differs a little from the searched text (rendered Markdown), so that is best
 * effort. No-op where the API is missing (jsdom).
 *
 * The walk reads the rendered DOM, which changes with scrolling and streaming tokens without any of
 * the find state changing, so it re-checks after every render, but at most once per animation frame:
 * renders in between coalesce into one pass. With find closed (or an empty query) nothing is
 * scheduled at all.
 */
export function useFindHighlights(container: RefObject<HTMLElement | null>, rows: readonly ViewRow[], find: TranscriptFind): void {
  const { open, query, matchKeys, currentKey, currentOccurrence } = find;
  const latest = useRef({ open, query, matchKeys, currentKey, currentOccurrence, rows });
  latest.current = { open, query, matchKeys, currentKey, currentOccurrence, rows };
  const frame = useRef(0);

  useEffect(() => {
    const registry = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
    const Highlight = (globalThis as { Highlight?: HighlightCtor }).Highlight;
    if (!registry || !Highlight) return;
    const clear = () => {
      registry.delete(FIND_HIGHLIGHT);
      registry.delete(FIND_HIGHLIGHT_CURRENT);
    };
    if (!open || !query.trim() || !matchKeys.size) {
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
      clear();
      return;
    }
    if (frame.current) return; // a pass is already queued; it reads the latest state
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const root = container.current;
      const { open: isOpen, query: text, matchKeys: keys, currentKey: curKey, currentOccurrence: curOcc, rows: viewRows } = latest.current;
      const q = text.toLowerCase();
      if (!root || !isOpen || !q.trim() || !keys.size) {
        clear();
        return;
      }
      const all: Range[] = [];
      const cur: Range[] = [];
      for (const el of root.querySelectorAll<HTMLElement>('[data-index]')) {
        const row = viewRows[Number(el.dataset.index)];
        if (!row || !keys.has(row.key)) continue;
        const isCurrent = row.key === curKey;
        let n = 0;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const nodeText = node.nodeValue ?? '';
          const lower = nodeText.toLowerCase();
          if (lower.length !== nodeText.length) continue; // case mapping changed offsets
          for (let at = lower.indexOf(q); at !== -1; at = lower.indexOf(q, at + q.length)) {
            const r = document.createRange();
            r.setStart(node, at);
            r.setEnd(node, at + q.length);
            (isCurrent && n === curOcc ? cur : all).push(r);
            n++;
          }
        }
      }
      registry.set(FIND_HIGHLIGHT, new Highlight(...all));
      registry.set(FIND_HIGHLIGHT_CURRENT, new Highlight(...cur));
    });
  });
  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
      const registry = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
      registry?.delete(FIND_HIGHLIGHT);
      registry?.delete(FIND_HIGHLIGHT_CURRENT);
    },
    [],
  );
}
