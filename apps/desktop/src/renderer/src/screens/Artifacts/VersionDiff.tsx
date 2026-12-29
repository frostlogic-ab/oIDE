/**
 * The diff of two artifact versions: Monaco's diff editor (read only, lazy, the same setup and theme
 * as the Review split view), side by side or inline. Reports added / removed line counts and the
 * number of changes once computed, and steps through the changes (`step`, the screen's Previous /
 * Next change and the `[` / `]` keys): each step reveals the change in the middle of the view and
 * reports which one it is (`onCurrent`, 0-based).
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Spinner, cn } from '@oide/ui';
import { useTouch } from '../../lib/phone';
import { PHONE_EDGES } from './phoneClasses';
import type { SourceLanguage } from './model';

type MonacoModule = typeof import('../Files/monaco/setup');
type Monaco = MonacoModule['monaco'];
type DiffEditor = import('../Files/monaco/setup').monaco.editor.IStandaloneDiffEditor;
type LineChange = import('../Files/monaco/setup').monaco.editor.ILineChange;

export interface VersionDiffStats {
  additions: number;
  deletions: number;
  /** How many separate changes (hunks) there are. */
  changes: number;
}

export interface VersionDiffProps {
  original: string;
  modified: string;
  language: SourceLanguage;
  label: string;
  /** One column (removed lines above added ones) instead of two side by side. */
  inline?: boolean;
  onStats?: (s: VersionDiffStats) => void;
  /** The change last stepped to (0-based), or null before any step and after the diff changes. */
  onCurrent?: (index: number | null) => void;
}

export interface VersionDiffHandle {
  /** Reveal the next (1) or previous (-1) change, wrapping around at either end. */
  step: (dir: 1 | -1) => void;
}

/** Counts from Monaco's line changes (a pure insertion has no original lines, a pure deletion no modified ones). */
export function diffStats(changes: readonly Pick<LineChange, 'originalStartLineNumber' | 'originalEndLineNumber' | 'modifiedStartLineNumber' | 'modifiedEndLineNumber'>[]): VersionDiffStats {
  let additions = 0;
  let deletions = 0;
  for (const c of changes) {
    if (c.modifiedEndLineNumber >= c.modifiedStartLineNumber && c.modifiedEndLineNumber > 0) additions += c.modifiedEndLineNumber - c.modifiedStartLineNumber + 1;
    if (c.originalEndLineNumber >= c.originalStartLineNumber && c.originalEndLineNumber > 0) deletions += c.originalEndLineNumber - c.originalStartLineNumber + 1;
  }
  return { additions, deletions, changes: changes.length };
}

/** The change after (dir 1) or before (dir -1) `current` among `count`, wrapping; null with none. */
export function nextChange(current: number | null, count: number, dir: 1 | -1): number | null {
  if (count <= 0) return null;
  if (current === null) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}

const VersionDiff = forwardRef<VersionDiffHandle, VersionDiffProps>(function VersionDiff({ original, modified, language, label, inline = false, onStats, onCurrent }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const editorRef = useRef<{ monaco: Monaco; editor: DiffEditor; textSize: MonacoModule['textSize'] } | null>(null);
  const statsRef = useRef(onStats);
  statsRef.current = onStats;
  const currentRef = useRef(onCurrent);
  currentRef.current = onCurrent;
  const touch = useTouch();
  const touchRef = useRef(touch);
  touchRef.current = touch;
  const changes = useRef<LineChange[]>([]);
  const current = useRef<number | null>(null);

  useImperativeHandle(ref, () => ({
    step: (dir) => {
      const r = editorRef.current;
      const next = nextChange(current.current, changes.current.length, dir);
      if (!r || next === null) return;
      current.current = next;
      const c = changes.current[next]!;
      // A pure deletion has no modified lines: its start is the line it was removed after.
      const line = Math.max(1, c.modifiedStartLineNumber);
      const ed = r.editor.getModifiedEditor();
      ed.revealLineInCenter(line);
      ed.setPosition({ lineNumber: line, column: 1 });
      currentRef.current?.(next);
    },
  }));

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    (import('../Files/monaco/setup') as Promise<MonacoModule>)
      .then(({ monaco, BASE_OPTIONS, textSize }) => {
        if (disposed || !host.current) return;
        const editor = monaco.editor.createDiffEditor(host.current, {
          ...BASE_OPTIONS,
          ...textSize(touchRef.current),
          readOnly: true,
          originalEditable: false,
          renderSideBySide: !inline,
          useInlineViewWhenSpaceIsLimited: false,
          renderOverviewRuler: false,
          ignoreTrimWhitespace: false,
          diffAlgorithm: 'advanced',
          wordWrap: language === 'markdown' ? 'on' : 'off',
          ariaLabel: label,
        });
        const sub = editor.onDidUpdateDiff(() => {
          changes.current = editor.getLineChanges() ?? [];
          current.current = null;
          currentRef.current?.(null);
          statsRef.current?.(diffStats(changes.current));
        });
        editorRef.current = { monaco, editor, textSize };
        setState('ready');
        cleanup = () => {
          sub.dispose();
          const m = editor.getModel();
          editor.dispose();
          m?.original.dispose();
          m?.modified.dispose();
          editorRef.current = null;
        };
      })
      .catch((err) => {
        console.warn('[artifacts] diff failed to load', err);
        if (!disposed) setState('error');
      });
    return () => {
      disposed = true;
      cleanup();
    };
    // The layout is applied below without a new editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  useEffect(() => {
    editorRef.current?.editor.updateOptions({ renderSideBySide: !inline });
  }, [inline, state]);

  // A trackpad came or went.
  useEffect(() => {
    const r = editorRef.current;
    r?.editor.updateOptions(r.textSize(touch));
  }, [touch]);

  useEffect(() => {
    const r = editorRef.current;
    if (!r) return;
    const prev = r.editor.getModel();
    r.editor.setModel({
      original: r.monaco.editor.createModel(original, language),
      modified: r.monaco.editor.createModel(modified, language),
    });
    prev?.original.dispose();
    prev?.modified.dispose();
  }, [original, modified, language, state]);

  return (
    <div className={cn('relative flex-1 min-w-0 min-h-0 rounded-lg border border-line-3 bg-ground overflow-hidden', PHONE_EDGES)}>
      {state === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Spinner label="Loading the comparison" />
        </div>
      )}
      {state === 'error' && <div className="p-4 text-[12.5px] text-bad">The comparison could not load.</div>}
      <div ref={host} className="absolute inset-0" data-testid="artifact-version-diff" />
    </div>
  );
});

export default VersionDiff;
