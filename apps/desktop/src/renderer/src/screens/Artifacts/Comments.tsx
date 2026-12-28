/**
 * Point and comment, and Select (Artifacts › open view › Preview). Comment: the user points at a part
 * of the preview and writes what should change there. Each comment becomes a numbered pin
 * (feedbackStore.ts) that the Agent panel's Feedback tray sends to the artifact agent. Select (designs
 * only): click an element to inspect it in the Design panel (DesignPanel.tsx). The two tools are one
 * switch, Select (V) | Comment (C): at most one is on. Esc leaves either, except that with a
 * selection the first Esc clears it (Select stays on, the Design panel shows Styles) and the next
 * one leaves Select; a click on the empty page clears it too.
 *
 * - Design: the preview is the user's or an agent's page in a sandboxed, opaque-origin frame. Every
 *   HTML page main serves loads a picker script. The screen tells the frame the pick mode and the
 *   pins of its page (`oide-pick-mode`, `oide-pins`); the frame answers with `oide-picked` (selector,
 *   tag, text, page, rect), `oide-pick-cancel` (Esc with nothing selected), `oide-deselected` (Esc
 *   with a selection, a click on the empty page, or the screen's `oide-select-clear`) and
 *   `oide-picker-ready` (each load, so mode and pins are sent again). The markers link both ways: a
 *   click on one (`oide-pin-clicked`) opens its comment in the Feedback tray, and a tray row asks this
 *   preview to outline and scroll to its element (`oide-highlight`, through feedbackStore `focus`).
 *   Once the page settles the frame reports the pins it could not place (`oide-pins-placed`), which
 *   the tray flags; Re-pin turns Comment on and the next pick moves that pin instead of adding one.
 *   Select sends `oide-select-mode` and `oide-select-nav` (breadcrumb, keys); the
 *   frame answers with `oide-selected`, `oide-measure` / `oide-measure-end` (Alt) and `oide-tool` (V, C
 *   pressed in the frame). A message counts only when it comes from that frame's window and parses
 *   with `PreviewPickerMessage`; its text only ever fills a note the user writes and chooses to send,
 *   or the read-only Design panel.
 *   The srcdoc fallback (past versions, the dev mock without a URL) runs no scripts: no picker.
 *   The same frame runs the design checks (Preview › Check, DesignCheck.tsx): `oide-check` with an
 *   id, answered by `oide-check-result` for that id; `oide-highlight` outlines a finding's element.
 *   The Design panel's Styles (DesignStyles.tsx) sends `oide-set-vars` to show variable edits live,
 *   again after every `oide-picker-ready` (another page) until they are saved or discarded. They are
 *   kept in draftStore.ts (`designVars`), so Select off, a selection or leaving the view keeps them
 *   (live in the frame, Unsaved in the header); the Design panel's footer shows them whatever is selected.
 *   Its direct edits (useDesignEditing.ts) send `oide-apply-style` the same way; the frame answers
 *   `oide-text-edited` (text edited in place), `oide-history` (Ctrl/Cmd+Z) and `oide-save` (Ctrl/Cmd+S).
 *   The Layers panel (LayersPanel.tsx, useLayers.ts) sits left of the frame while open: it sends
 *   `oide-tree-watch`, `oide-select-node`, `oide-hide` and (through the direct edits) `oide-structure`;
 *   the frame answers `oide-tree`, `oide-layers-key` (Ctrl/Cmd+D, Del, … on the selection) and
 *   `oide-layers-toggle` (Alt+1). The Insert tools (the toolbar's Insert group, F / T here or in the
 *   frame: `oide-insert-key`) and the Layers panel's Assets tab (AssetsPanel.tsx; a block or image
 *   dropped on the preview) add elements through the direct edits (`oide-structure` `insert`). A drag
 *   over the preview sends `oide-drop-probe` (the point in the page's pixels); the frame draws the
 *   insertion line and answers `oide-drop-place`, where the drop then goes. Frame or Text with
 *   nothing selected places by a click (`oide-place-mode`; the frame answers `oide-drop-place` with
 *   `final`, or `oide-place-cancel`).
 * - Doc: the rendered Markdown is in the renderer's own DOM, so a click on a block picks it directly
 *   (its text and the nearest heading above); markers are drawn on the picked blocks.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { PreviewPickerMessage, type ArtifactMeta, type DesignAssets, type DesignBlock, type PreviewDropPlace, type PreviewMeasure, type PreviewMultiSelected, type PreviewPicked, type PreviewSelected, type PreviewSourceMap, type PreviewTool } from '@oide/protocol';
import { Button, cn, isPhone } from '@oide/ui';
import { trackArtifactPinReview, trackDesignCheck, trackDesignSelect } from '../../lib/telemetry';
import { usePhone, useTouch } from '../../lib/phone';
import { useKeymapScope } from '../../lib/useKeymap';
import { toast } from '../../stores/ui';
import { DesignPanel, type SelectNav } from './DesignPanel';
import { StylesTab, useDesignStyleFiles, useRulesColours, type VariableEdits } from './DesignStyles';
import { discardDesignDrafts } from './designDrafts';
import { useArtifactFeedback, useMarkerPins } from './feedbackStore';
import { PHONE_EDGES } from './phoneClasses';
import { DesignFrame, MarkdownView, type DesignSource } from './Preview';
import { jumpToHeading } from './DocOutline';
import { findingCounts, findingPin, pinWhere, scanDesignStyles, snippet, unsentPins, validVariableValue, type FeedbackPin, type FrameFit } from './model';
import { CheckFindings, type CheckState } from './DesignCheck';
import { isImeComposing } from '../../lib/ime';
import { useDesignEditing, type InsertAt, type InsertOptions, type SourceAt } from './useDesignEditing';
import { LayersPanel } from './LayersPanel';
import { useLayers } from './useLayers';
import { ASSET_DRAG_TYPE, AssetsPanel } from './AssetsPanel';
import { blocksWithPending, pendingAssets, readImage } from './designInsert';
import type { InsertWhat, PendingAsset } from './designEdits';
import { useArtifactDrafts } from './draftStore';
import { invokeOr } from '../../lib/bridge';
import { useCanvas } from './useCanvas';

/** Speech-bubble stroke icon (same style as @oide/ui icons: viewBox 24, stroke 1.7). */
export function CommentIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" className={cn('ico shrink-0', className)} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" />
      <path d="M8 8.5h8M8 12h5" />
    </svg>
  );
}

/** Pointer-arrow stroke icon for the Select tool (viewBox 24, stroke 1.7). */
export function SelectIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" className={cn('ico shrink-0', className)} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 3.5l13 7.2-5.6 1.6 3.4 6.2-2.6 1.4-3.4-6.2-4.3 3.9z" />
    </svg>
  );
}

/** One toggle of the preview toolbar (icon, text and its key, aria-pressed). */
function ToolToggle({ on, label, compact, keyHint, icon, title, hintId, disabledReason, onClick }: { on: boolean; label: string; compact?: boolean; keyHint: string; icon: ReactNode; title: string; hintId: string; disabledReason?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-keyshortcuts={keyHint}
      aria-label={compact ? label : undefined}
      aria-describedby={disabledReason ? hintId : undefined}
      disabled={!!disabledReason}
      title={disabledReason ?? (on ? `Stop (Esc)` : `${title} (${keyHint})`)}
      onClick={onClick}
      className={cn(
        'h-7 touch:min-h-11 px-2.5 rounded-md border text-[12px] flex items-center gap-1.5 shrink-0 disabled:opacity-50',
        compact && 'min-w-11 justify-center',
        on ? 'border-accent bg-selected text-ink' : 'border-line-3 bg-transparent text-ink-2 hover:bg-raised',
      )}
    >
      {icon}
      {!compact && label}
      {!compact && (
        <span aria-hidden className="touch:hidden text-[10.5px] text-ink-3 font-mono">
          {keyHint}
        </span>
      )}
    </button>
  );
}

/**
 * The preview toolbar's tool switch: Select (V, designs only) | Comment (C). At most one is on; a
 * click on the one that is on turns it off (as Esc does).
 */
export function PreviewToolSwitch({
  tool,
  onTool,
  select,
  disabledReason,
  commentDisabledReason,
  compact,
}: {
  tool: PreviewTool | null;
  onTool: (tool: PreviewTool | null) => void;
  select: boolean;
  disabledReason?: string;
  /** Comment only (Select stays on): the preview shows unsaved edits, which comments cannot point at. */
  commentDisabledReason?: string;
  /** Icons only (a phone's row of tools). */
  compact?: boolean;
}) {
  const hintId = useId();
  const toggle = (t: PreviewTool) => onTool(tool === t ? null : t);
  return (
    <div role="group" aria-label="Preview tool" className="flex items-center gap-1.5">
      {select && (
        <ToolToggle on={tool === 'select'} compact={compact} label="Select" keyHint="V" icon={<SelectIcon />} title="Click an element to inspect its size, layout, type and colours" hintId={hintId} disabledReason={disabledReason} onClick={() => toggle('select')} />
      )}
      <ToolToggle on={tool === 'comment'} compact={compact} label="Comment" keyHint="C" icon={<CommentIcon />} title="Point at the preview and say what should change" hintId={hintId} disabledReason={disabledReason ?? commentDisabledReason} onClick={() => toggle('comment')} />
      {(disabledReason ?? commentDisabledReason) && (
        <span id={hintId} className="sr-only">
          {disabledReason ?? commentDisabledReason}
        </span>
      )}
    </div>
  );
}

const FORM_W = 300;
const FORM_H = 168;

/** Marks the comment form, so what it covers can be measured (`formCover`). */
const FORM_ATTR = 'data-comment-form';
/** On a phone: how much of `box` the open comment form covers from below, with its margins. */
export const formCover = (box: HTMLElement | null) => (box?.querySelector<HTMLElement>(`[${FORM_ATTR}]`)?.offsetHeight ?? 0) + 16;

/**
 * "What should change here?": a small form at the picked point. Esc or Cancel closes it. On a phone it lies along the
 * lower edge of its box, which ends above the keyboard; `inScroll`: that box is the one that scrolls (a doc).
 */
export function CommentForm({ where, quote, style, inScroll, onAdd, onCancel }: { where: string; quote: string; style: CSSProperties; inScroll?: boolean; onAdd: (comment: string) => void; onCancel: () => void }) {
  const phone = usePhone();
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => ref.current?.focus({ preventScroll: isPhone() }), []);
  const add = () => text.trim() && onAdd(text.trim());
  return (
    <div
      role="dialog"
      aria-label="Comment on the preview"
      aria-describedby={`${id}-where`}
      {...{ [FORM_ATTR]: '' }}
      style={phone ? undefined : { width: FORM_W, ...style }}
      className={cn(
        'absolute z-30 flex flex-col gap-2 p-3 rounded-[10px] border border-line-3 bg-card shadow-dialog text-[12.5px] phone:max-h-[calc(100%-16px)] phone:overflow-y-auto',
        inScroll ? 'phone:sticky phone:bottom-2 phone:mx-2 phone:mb-2' : 'phone:inset-x-2 phone:bottom-2',
      )}
      onKeyDown={(e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          add();
        }
      }}
    >
      <div id={`${id}-where`} className="flex flex-col gap-0.5 min-w-0">
        <span className="font-mono text-[11.5px] text-ink-3 truncate" title={where}>
          {where}
        </span>
        {quote && <span className="text-ink-2 truncate">&ldquo;{quote}&rdquo;</span>}
      </div>
      <label htmlFor={`${id}-text`} className="text-ink-2 text-[12px]">
        What should change here?
      </label>
      <textarea
        ref={ref}
        id={`${id}-text`}
        rows={3}
        maxLength={2000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="resize-none rounded-md border border-line-3 bg-chrome text-ink text-[12.5px] leading-[1.45] px-2 py-1.5 outline-none focus:border-accent"
      />
      <div className="flex items-center justify-end gap-2">
        <Button size={28} variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size={28} variant="primary" onClick={add} disabled={!text.trim()}>
          Add
        </Button>
      </div>
    </div>
  );
}

/** Place the form below the picked box (above it when there is no room), inside the preview box. */
function formPosition(box: { w: number; h: number }, target: { x: number; y: number; w: number; h: number }, scrollTop = 0): CSSProperties {
  const left = Math.max(8, Math.min(target.x, box.w - FORM_W - 8));
  const below = target.y + target.h + 6;
  const fitsBelow = below + FORM_H <= scrollTop + box.h;
  const top = fitsBelow || target.y - FORM_H - 6 < scrollTop ? Math.min(below, scrollTop + Math.max(8, box.h - FORM_H - 8)) : target.y - FORM_H - 6;
  return { left, top: Math.max(scrollTop + 8, top) };
}

/** Escape while a tool is on (focus outside the frame and outside a field) stops it, not the Viewer. */
function useStopOnEscape(on: boolean, stop: () => void) {
  useKeymapScope('artifact-commenting', { 'view.back': () => stop() }, { enabled: on });
}

/* ------------------------------------------------------------------ design */

/** The picker draws at most this many markers on a page (main's picker contract). */
const MAX_FRAME_PINS = 100;

export interface DesignCommentPreviewProps {
  meta: ArtifactMeta;
  saved: { version: number; content: string };
  dirty: boolean;
  /**
   * Live preview of unsaved edits (draftStore.ts `usePreviewDraftRev`): set, the frame shows the
   * draft and reloads on each new number. Pins are not drawn on it (they point at saved elements).
   */
  draftRev?: number;
  /** The Preview toolbar's tool (Select or Comment), or null for the plain preview. */
  tool: PreviewTool | null;
  onTool: (tool: PreviewTool | null) => void;
  /** Whether the frame can take comments (main serves it with the picker), for the toolbar. */
  onPickable: (pickable: boolean) => void;
  /** Preview › Check: each new number asks the frame to run the design checks once. */
  checkRequest?: number;
  /** Whether a check is waiting for the frame's answer, for the toolbar. */
  onChecking?: (running: boolean) => void;
  /** The Size's CSS width (Desktop, Tablet, Mobile); undefined at Fit. Pins made now record it. */
  width?: number;
  /** Where the frame sits (its CSS width and scale), for the toolbar's readout. */
  onFit?: (fit: FrameFit) => void;
  /** The Design panel's Styles tab wrote a new version (the Viewer counts it as its own). */
  onStylesSaved?: (meta: ArtifactMeta) => void;
  /** Another page than the entry (a Canvas frame opened in Preview, or Variations › Comment on a variation's page). */
  page?: string;
  /** Save the Design panel's pending edits (the Viewer's Save). */
  onSaveEdits?: () => void;
  /** Whether that save is running. */
  savingEdits?: boolean;
  /** Whether the Layers panel shows (the toolbar's Layers, Alt+1). */
  layersOpen?: boolean;
  onLayersOpen?: (open: boolean) => void;
  /** The toolbar's Insert group (or F / T): each new number inserts `what` (Image: the file picked). */
  insertRequest?: { n: number; what: InsertWhat; file?: File };
  /** Design panel › Show in Code: open Code on the selection's file at its place. */
  onShowInCode?: (at: SourceAt) => void;
}

/** A design's Assets (`artifacts.designAssets`) for its saved version, read while `on`. */
function useDesignAssetList(id: string, version: number, on: boolean): DesignAssets | null {
  const [got, setGot] = useState<{ key: string; assets: DesignAssets } | null>(null);
  const key = `${id}@${version}`;
  useEffect(() => {
    if (!on) return;
    let live = true;
    invokeOr('artifacts.designAssets', { id, version }, { blocks: [], images: [] })
      .then((assets) => live && setGot({ key, assets }))
      .catch(() => live && setGot({ key, assets: { blocks: [], images: [] } }));
    return () => {
      live = false;
    };
  }, [id, version, on, key]);
  return got?.key === key ? got.assets : null;
}

/** How long a tray row's outline stays on its element. */
const PIN_OUTLINE_MS = 2500;
const NO_VARS: VariableEdits = {};
const NO_SCALE: { scale?: number } = {};

/** How long the frame has to answer a check before the list says it did not. */
const CHECK_TIMEOUT_MS = 5000;

/** The design preview (saved version, or the live draft) with the picker wired in, and the Design panel while selecting. */
export function DesignCommentPreview({ meta, saved, dirty, draftRev, tool, onTool, onPickable, width, onFit, checkRequest = 0, onChecking, onStylesSaved, page: openPage, onSaveEdits, savingEdits, layersOpen = false, onLayersOpen, insertRequest, onShowInCode }: DesignCommentPreviewProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const savedPins = useMarkerPins(meta.id);
  // Another page (a Canvas frame) shows its saved version: the live draft is the entry's view.
  const drafting = draftRev !== undefined && !openPage;
  // The comments' markers point at elements of the saved version: not drawn on a draft.
  const pins = useMemo(() => (drafting ? [] : savedPins), [drafting, savedPins]);
  const [page, setPage] = useState('');
  const [picked, setPicked] = useState<PreviewPicked | null>(null);
  const [selection, setSelection] = useState<PreviewSelected | null>(null);
  const [measure, setMeasure] = useState<PreviewMeasure | null>(null);
  const [source, setSource] = useState<DesignSource>('loading');
  /** Whether the page shown carries the source map (direct edits need it). */
  const [sourceMap, setSourceMap] = useState<PreviewSourceMap | undefined>(undefined);
  /** Bumped to load the page again (Undo of a Layers edit). */
  const [reloads, setReloads] = useState(0);
  const [fit, setFit] = useState<FrameFit | null>(null);
  const fitChanged = useCallback(
    (f: FrameFit) => {
      setFit(f);
      onFit?.(f);
    },
    [onFit],
  );
  const phone = usePhone();
  const touch = useTouch();
  /** On a phone: whether the Design sheet is open. It is one of two: with Layers open it is closed. */
  const [designOpen, setDesignOpen] = useState(false);
  const pickable = source === 'url';
  const commenting = tool === 'comment';
  const selecting = tool === 'select' && pickable;
  useEffect(() => onPickable(pickable), [pickable, onPickable]);
  /** Frame or Text waiting for a click on the preview (nothing was selected). */
  const [placing, setPlacing] = useState<'frame' | 'text' | null>(null);
  const placingRef = useRef(placing);
  placingRef.current = placing;
  // Esc outside the frame: placing stops placing only; with a selection, it clears it (Select stays
  // on); else the tool goes off.
  const hasSelection = useRef(false);
  hasSelection.current = selecting && !!selection;
  useStopOnEscape(tool !== null, () => {
    if (placingRef.current) {
      post({ type: 'oide-place-mode', on: false });
      setPlacing(null);
    } else if (hasSelection.current) clearSelection();
    else onTool(null);
  });

  // Styles (the Design panel with nothing selected): the saved files, scanned; variable edits kept in
  // draftStore.ts until saved or discarded, and shown live in the frame (sent again on each page it loads).
  const styleFiles = useDesignStyleFiles(meta, saved, selecting);
  const styles = useMemo(() => (styleFiles.files ? scanDesignStyles(styleFiles.files) : null), [styleFiles.files]);
  const rules = useRulesColours(meta, selecting);
  const varDraft = useArtifactDrafts((s) => s.designVars[meta.id]);
  const edits = varDraft?.edits ?? NO_VARS;
  const setEdits = useCallback(
    (next: VariableEdits) => {
      const cur = useArtifactDrafts.getState().designVars[meta.id];
      useArtifactDrafts.getState().setDesignVars(meta.id, { baseVersion: cur?.baseVersion ?? saved.version, edits: next });
    },
    [meta.id, saved.version],
  );
  /** The values the frame shows now: each edit's last valid value (an invalid one keeps the one before). */
  const liveVars = useRef<Record<string, string>>({});

  const [check, setCheck] = useState<CheckState | null>(null);
  const [added, setAdded] = useState<ReadonlySet<number>>(() => new Set());
  const running = check?.status === 'running';
  useEffect(() => onChecking?.(running), [running, onChecking]);

  /** How large the frame draws the page: by touch a marker is a finger's size on the screen. */
  const pinScale = touch ? { scale: fit?.scale || 1 } : NO_SCALE;
  const live = useRef({ tool, pins, page, check, drafting, width, pinScale, layersOpen });
  live.current = { tool, pins, page, check, drafting, width, pinScale, layersOpen };
  /** Re-pin (the tray's Re-pin on a lost pin): the next Comment pick moves this pin. */
  const repin = useArtifactFeedback((s) => (s.repin?.artifactId === meta.id ? s.repin.id : null));
  const repinRef = useRef(repin);
  repinRef.current = repin;
  /** Telemetry: the first select and the first measure of each time Select is on. */
  const tracked = useRef({ select: false, measure: false });

  const post = useCallback((msg: unknown) => {
    // The frame is an opaque origin: '*' is the only target origin it matches. What goes in is
    // only the pick mode and marker numbers with the selectors the frame itself reported.
    frame.current?.contentWindow?.postMessage(msg, '*');
  }, []);
  // Assets (the Layers panel's tab; image names taken): the saved version's blocks and images.
  const [layersTab, setLayersTab] = useState<'layers' | 'assets'>('layers');
  const assets = useDesignAssetList(meta.id, saved.version, pickable && (layersOpen || selecting));
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const designSteps = useArtifactDrafts((s) => s.design[meta.id]?.steps);
  const shownBlocks = useMemo(() => (assets ? blocksWithPending(assets.blocks, designSteps ?? []) : null), [assets, designSteps]);
  const shownBlocksRef = useRef(shownBlocks);
  shownBlocksRef.current = shownBlocks;
  /** A picked image as a pending asset (`assets/<name>`, not taken by the design or the pending edits). */
  const readAsset = useCallback(
    async (file: File): Promise<PendingAsset | null> => {
      const steps = useArtifactDrafts.getState().design[meta.id]?.steps ?? [];
      let images = assetsRef.current?.images;
      if (!images) images = (await invokeOr('artifacts.designAssets', { id: meta.id, version: saved.version }, { blocks: [], images: [] }).catch(() => ({ blocks: [], images: [] }))).images;
      const taken = [...images.map((i) => i.path), ...pendingAssets(steps).map((a) => a.path)];
      try {
        const got = await readImage(file, taken);
        if ('error' in got) {
          toast(got.error, 'warning');
          return null;
        }
        return got;
      } catch {
        toast(`Could not read ${file.name}.`, 'warning');
        return null;
      }
    },
    [meta.id, saved.version],
  );
  // Direct edits (Design panel): pending in draftStore.ts, live in the frame, saved by the Viewer.
  // The Shift+click selection is useCanvas's (below): the fields read it when a change is made.
  const multiRef = useRef<PreviewMultiSelected | null>(null);
  const design = useDesignEditing({
    meta,
    savedVersion: saved.version,
    selection,
    page,
    map: sourceMap,
    ...(dirty ? { blocked: 'Save or discard your changes in Code first: the Design panel edits the saved version.' } : {}),
    styles,
    post,
    ...(onSaveEdits ? { onSave: onSaveEdits } : {}),
    saving: savingEdits ?? false,
    reload: () => setReloads((n) => n + 1),
    readImage: readAsset,
    multi: multiRef,
    entryText: saved.content,
    entryDirty: dirty,
    focusFrame: () => frame.current?.focus(),
    ...(onShowInCode ? { onShowInCode } : {}),
    blocks: () => shownBlocksRef.current,
    onShowAssets: () => {
      setLayersTab('assets');
      onLayersOpen?.(true);
    },
  });
  const designRef = useRef(design);
  designRef.current = design;
  // Move and resize on the canvas: the frame's handles, drags and multiple selection become direct edits.
  const canvas = useCanvas({ selection, design });
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  multiRef.current = canvas.multi;
  // Layers panel: the page's tree, selected and restructured with the Select tool and the direct edits.
  const deselect = useCallback(() => {
    setSelection(null);
    setMeasure(null);
    canvasRef.current.reset();
  }, []);
  /** Clear the selection (one element or several) and keep Select on: Esc outside the frame. */
  const clearSelection = useCallback(() => {
    post({ type: 'oide-select-clear' });
    deselect();
  }, [post, deselect]);
  const layers = useLayers({ open: layersOpen && pickable, onOpen: onLayersOpen, pickable, post, selection, multi: canvas.multi, onDeselect: deselect, page, map: sourceMap, design, tool, onTool });
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const saveRef = useRef(onSaveEdits);
  saveRef.current = onSaveEdits;
  /** An insert turned Select on: the frame's next `oide-selected` (the new element) counts even before the tool shows as on. */
  const expectInsert = useRef(false);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  /**
   * Insert (the toolbar, F / T, Assets): Select goes on first, so the frame selects the new element
   * (and a new Text starts in edit mode); then the pending edit. Frame or Text with nothing selected
   * waits for a click on the preview to say where (placing).
   */
  const insert = useCallback(
    (what: InsertWhat, opts?: InsertOptions) => {
      if (!pickable) return;
      const wasSelecting = live.current.tool === 'select';
      if (!wasSelecting) {
        post({ type: 'oide-pick-mode', on: false });
        post({ type: 'oide-select-mode', on: true });
        onTool('select');
      }
      if ((what === 'frame' || what === 'text') && !opts?.at && !(wasSelecting && selectionRef.current)) {
        post({ type: 'oide-place-mode', on: true });
        setPlacing(what);
        return;
      }
      expectInsert.current = true;
      designRef.current.onInsert(what, opts);
    },
    [pickable, post, onTool],
  );
  const insertFile = useCallback(
    async (file: File) => {
      const asset = await readAsset(file);
      if (asset) insert('image', { asset });
    },
    [readAsset, insert],
  );
  const insertRef = useRef(insert);
  insertRef.current = insert;
  // The toolbar's Insert group: each new number is one insert (coming back to the preview does not repeat the last).
  const handledInsert = useRef(insertRequest?.n ?? 0);
  useEffect(() => {
    if (!insertRequest || insertRequest.n === handledInsert.current) return;
    handledInsert.current = insertRequest.n;
    if (insertRequest.what === 'image') {
      if (insertRequest.file) void insertFile(insertRequest.file);
    } else insert(insertRequest.what);
  }, [insertRequest, insert, insertFile]);
  /** A block or image dragged from Assets: the preview takes the drop, where the frame says the point is. */
  const [assetDrag, setAssetDrag] = useState<{ block: DesignBlock } | { image: string } | null>(null);
  /** Where a drop at the pointer would go (the frame's last `oide-drop-place`), for the drop and its label. */
  const [dropPlace, setDropPlace] = useState<PreviewDropPlace | null>(null);
  const dropPlaceRef = useRef(dropPlace);
  dropPlaceRef.current = dropPlace;
  /** The last point asked about (a resting pointer is not asked again). */
  const probeQueued = useRef<{ x: number; y: number } | null>(null);
  const insertAsset = useCallback(
    (item: { block: DesignBlock } | { image: string }, at?: InsertAt) => {
      const where: InsertOptions = at ? { at, via: 'drop' } : {};
      if ('block' in item) insert('block', { block: item.block, ...where });
      else insert('image', { image: item.image, ...where });
    },
    [insert],
  );
  /** The pointer over the preview, as a point of the page (its CSS pixels): the frame is drawn at `fit`. */
  const pagePoint = useCallback(
    (clientX: number, clientY: number) => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return null;
      const f = fit?.w ? fit : { scale: 1, left: 0 };
      const scale = f.scale > 0 ? f.scale : 1;
      const x = (clientX - r.left - f.left) / scale;
      const y = (clientY - r.top) / scale;
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    },
    [fit],
  );
  /** Assets › a block's Select original: the Select tool selects it on this page. */
  const selectBlock = useCallback(
    (block: DesignBlock) => {
      if (!pickable) return;
      if (live.current.tool !== 'select') {
        post({ type: 'oide-pick-mode', on: false });
        post({ type: 'oide-select-mode', on: true });
        onTool('select');
      }
      expectInsert.current = true;
      post({ type: 'oide-select-node', index: -1, src: block.src });
    },
    [pickable, post, onTool],
  );
  const endDrop = useCallback(() => {
    probeQueued.current = null;
    setDropPlace(null);
    post({ type: 'oide-drop-probe', clear: true });
  }, [post]);
  const savedBlocks = useMemo(() => new Set((assets?.blocks ?? []).map((b) => b.src)), [assets]);
  const pagePins = useCallback((list: readonly FeedbackPin[], p: string) => list.filter((x) => x.selector && (x.page ?? '') === p).slice(0, MAX_FRAME_PINS).map((x) => ({ n: x.n, selector: x.selector!.slice(0, 500) })), []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win) return;
      const parsed = PreviewPickerMessage.safeParse(e.data);
      if (!parsed.success) return;
      const m = parsed.data;
      const { tool: now } = live.current;
      if (m.type === 'oide-picker-ready') {
        // A new page: the selection there is gone.
        setPage(m.page);
        setSourceMap(m.map);
        setSelection(null);
        setMeasure(null);
        canvasRef.current.reset();
        designRef.current.onPickerReady(m.page);
        layersRef.current.onReady(m.page);
        if (placingRef.current) {
          post({ type: 'oide-place-mode', on: false });
          setPlacing(null);
        }
        post({ type: 'oide-pick-mode', on: now === 'comment' });
        post({ type: 'oide-select-mode', on: now === 'select' });
        post({ type: 'oide-pins', pins: pagePins(live.current.pins, m.page), ...live.current.pinScale });
        setReady((n) => n + 1);
        if (recheckOnReady.current) {
          recheckOnReady.current = false;
          const c = live.current.check;
          if (c?.status === 'running') post({ type: 'oide-check', id: c.id });
        }
        const vars = Object.entries(liveVars.current);
        if (vars.length) post({ type: 'oide-set-vars', vars: vars.map(([name, value]) => ({ name, value })) });
      } else if (m.type === 'oide-check-result') {
        // Only the answer to the check that is pending; a late or unasked result is dropped.
        const c = live.current.check;
        if (c?.status !== 'running' || m.id !== c.id) return;
        setCheck({ id: c.id, status: 'done', result: m });
        setAdded(new Set());
        trackDesignCheck(findingCounts(m.findings), m.truncated, live.current.drafting);
      } else if (m.type === 'oide-pin-clicked') {
        // A marker clicked: its comment opens in the tray (the Agent panel opens if it was collapsed).
        const pin = live.current.pins.find((x) => x.n === m.n && (x.page ?? '') === m.page);
        if (!pin) return;
        const store = useArtifactFeedback.getState();
        store.setPanelOpen(meta.id, true);
        store.focusPin(meta.id, pin.id, 'marker');
      } else if (m.type === 'oide-pins-placed') {
        if (live.current.drafting) return;
        const onPage = live.current.pins.filter((x) => x.selector && (x.page ?? '') === m.page);
        const missing = new Set(m.missing);
        useArtifactFeedback.getState().setLost(meta.id, m.page, onPage.filter((x) => missing.has(x.n)).map((x) => x.id));
      } else if (m.type === 'oide-pick-cancel') {
        setPicked(null);
        onTool(null);
      } else if (m.type === 'oide-deselected') {
        // Esc with a selection, or a click on the empty page: nothing selected, Select stays on.
        setSelection(null);
        setMeasure(null);
        canvasRef.current.reset();
      } else if (m.type === 'oide-tool') {
        if (now) onTool(m.tool);
      } else if (m.type === 'oide-selected') {
        const fromLayers = layersRef.current.takeSelect();
        const fromInsert = expectInsert.current;
        expectInsert.current = false;
        if (now !== 'select' && !fromLayers && !fromInsert) return;
        setPage(m.page);
        setSelection(m);
        setMeasure(null);
        // On a phone the element tapped opens the Design sheet, unless Layers is the sheet in use (it shows its row).
        if (isPhone() && !live.current.layersOpen) setDesignOpen(true);
        if (!tracked.current.select) {
          tracked.current.select = true;
          trackDesignSelect('select');
        }
      } else if (m.type === 'oide-measure') {
        if (now !== 'select') return;
        setMeasure(m);
        if (!tracked.current.measure) {
          tracked.current.measure = true;
          trackDesignSelect('measure');
        }
      } else if (m.type === 'oide-measure-end') {
        setMeasure(null);
      } else if (m.type === 'oide-text-edited') {
        if (now === 'select') designRef.current.onTextEdited(m);
      } else if (m.type === 'oide-history') {
        if (now !== 'select') return;
        if (m.redo) designRef.current.redo();
        else designRef.current.undo();
      } else if (m.type === 'oide-save') {
        saveRef.current?.();
      } else if (m.type === 'oide-tree') {
        layersRef.current.onTree(m);
      } else if (m.type === 'oide-layers-key') {
        if (now === 'select') layersRef.current.onKey(m.action);
      } else if (m.type === 'oide-layers-toggle') {
        layersRef.current.toggle();
      } else if (m.type === 'oide-insert-key') {
        if (now === 'select') insertRef.current(m.what);
      } else if (m.type === 'oide-drop-place') {
        if (!m.final) {
          setDropPlace(m);
          return;
        }
        const what = placingRef.current;
        setPlacing(null);
        if (what && now === 'select') insertRef.current(what, { at: placeOf(m), via: 'click' });
      } else if (m.type === 'oide-place-cancel') {
        setPlacing(null);
      } else if (m.type === 'oide-canvas-edit') {
        if (now === 'select') canvasRef.current.onEdit(m);
      } else if (m.type === 'oide-canvas-reorder') {
        if (now === 'select') canvasRef.current.onReorder(m);
      } else if (m.type === 'oide-multi-selected') {
        if (now === 'select' || m.items.length < 2) canvasRef.current.onMulti(m);
      } else if (m.type === 'oide-canvas-refused') {
        if (now === 'select') canvasRef.current.onRefused(m);
      } else if (m.type === 'oide-picked' && now === 'comment') {
        setPage(m.page);
        const moving = repinRef.current;
        if (moving) {
          // Re-pin: the lost pin now points at the element picked; its comment and state stay.
          const store = useArtifactFeedback.getState();
          const pin = (store.pins[meta.id] ?? []).find((x) => x.id === moving);
          store.setRepin(null);
          if (pin) {
            store.repinTo(meta.id, moving, { page: m.page || meta.entry, selector: m.selector, tag: m.tag, text: snippet(m.text, 300), ...(live.current.width ? { width: live.current.width } : {}) });
            trackArtifactPinReview(meta.kind, 'repin');
            toast(`Comment ${pin.n} now points at ${pinWhere({ page: m.page || meta.entry, selector: m.selector, tag: m.tag })}.`, 'success');
          }
          onTool(null);
          return;
        }
        setPicked(m);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [post, pagePins, onTool, meta.id, meta.entry, meta.kind]);

  useEffect(() => {
    if (!pickable) return;
    // The tool going off first, so the frame never has both on.
    if (tool !== 'comment') post({ type: 'oide-pick-mode', on: false });
    if (tool !== 'select') post({ type: 'oide-select-mode', on: false });
    if (tool === 'comment') post({ type: 'oide-pick-mode', on: true });
    if (tool === 'select') post({ type: 'oide-select-mode', on: true });
    if (tool !== 'comment') setPicked(null);
    if (tool !== 'select') {
      setPlacing(null);
      setSelection(null);
      setMeasure(null);
      canvasRef.current.reset();
      tracked.current = { select: false, measure: false };
    }
  }, [tool, pickable, post]);
  // Re-pin ends when Comment goes off (Esc, the toggle, Select) without a pick.
  const wasTool = useRef(tool);
  useEffect(() => {
    const was = wasTool.current;
    wasTool.current = tool;
    if (was === 'comment' && tool !== 'comment' && repinRef.current) useArtifactFeedback.getState().setRepin(null);
  }, [tool]);
  const nav = useCallback((to: SelectNav, levels?: number) => post({ type: 'oide-select-nav', to, ...(levels !== undefined ? { levels } : {}) }), [post]);
  useEffect(() => {
    if (pickable) post({ type: 'oide-pins', pins: pagePins(pins, page), ...(pinScale.scale ? { scale: pinScale.scale } : {}) });
  }, [pins, page, pickable, post, pagePins, pinScale.scale]);

  // On a phone Design and Layers are sheets over the lower half, one at a time; without its element the Design sheet closes.
  const nothingSelected = !selection;
  useEffect(() => {
    if (layersOpen || nothingSelected) setDesignOpen(false);
  }, [layersOpen, nothingSelected]);
  const showDesign = () => {
    onLayersOpen?.(false);
    if (tool !== 'select') onTool('select');
    setDesignOpen(true);
  };
  // A sheet, the comment form or the keyboard takes room from the page: the element it is about stays in view.
  const selectionAt = selecting && selection ? `${selection.page} ${selection.selector}` : null;
  useEffect(() => {
    if (phone && selectionAt) post({ type: 'oide-show' });
  }, [phone, selectionAt, designOpen, layersOpen, fit?.h, fit?.scale, post]);
  useEffect(() => {
    if (!commenting || !(phone || touch)) return;
    if (!picked) post({ type: 'oide-show', selector: null });
    else if (phone) post({ type: 'oide-show', selector: picked.selector.slice(0, 500), cover: Math.round(formCover(box.current) / (fit?.scale || 1)) });
  }, [phone, touch, commenting, picked, fit?.h, fit?.scale, post]);
  const unsent = unsentPins(savedPins).length;

  // Preview › Check: ask the frame, at its current width, and give it a few seconds to answer.
  // Only a number this preview has not seen: coming back from Code does not run the last check again.
  const handledCheck = useRef(checkRequest);
  /** The last check id used: Check again takes the next one, so a late answer to an earlier check never counts. */
  const lastCheckId = useRef(checkRequest);
  const checkId = (want: number) => (lastCheckId.current = want > lastCheckId.current ? want : lastCheckId.current + 1);
  useEffect(() => {
    if (!pickable || checkRequest === handledCheck.current) return;
    handledCheck.current = checkRequest;
    const id = checkId(checkRequest);
    setCheck({ id, status: 'running' });
    post({ type: 'oide-check', id });
  }, [checkRequest, pickable, post]);
  /** The frame loaded again (`oide-picker-ready`), for the work that waits on it. */
  const [ready, setReady] = useState(0);
  /** Check again after a timeout reloads the page first, then checks once its picker is ready. */
  const recheckOnReady = useRef(false);
  const recheck = () => {
    if (!pickable) return;
    const id = checkId(lastCheckId.current + 1);
    const reload = check?.status === 'timeout';
    setCheck({ id, status: 'running' });
    setAdded(new Set());
    highlight(null);
    if (reload) {
      // The frame did not answer: load it again, and check once its picker says it is ready.
      recheckOnReady.current = true;
      setReloads((n) => n + 1);
    } else post({ type: 'oide-check', id });
  };
  useEffect(() => {
    if (check?.status !== 'running') return;
    const id = check.id;
    const timer = setTimeout(() => setCheck((c) => (c?.id === id && c.status === 'running' ? { id, status: 'timeout' } : c)), CHECK_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [check]);
  // Leaving the preview mid-check frees the toolbar's Check button.
  useEffect(() => () => onChecking?.(false), [onChecking]);
  // The variable edits, live in the frame: a valid value at once, an invalid one keeps the one before,
  // and one no longer pending (saved, discarded) goes back to the page's own.
  useEffect(() => {
    const prev = liveVars.current;
    const next: Record<string, string> = {};
    for (const [name, raw] of Object.entries(edits)) {
      if (validVariableValue(raw) === null) next[name] = raw.trim();
      else if (prev[name] !== undefined) next[name] = prev[name]!;
    }
    const changes = [...Object.entries(next).filter(([n, v]) => prev[n] !== v).map(([name, value]) => ({ name, value: value as string | null })), ...Object.keys(prev).filter((n) => !(n in next)).map((name) => ({ name, value: null }))];
    liveVars.current = next;
    if (changes.length) post({ type: 'oide-set-vars', vars: changes });
  }, [edits, post]);
  const varCount = Object.keys(edits).length;
  const varInvalid = Object.values(edits).filter((v) => validVariableValue(v) !== null).length;
  const highlight = useCallback((selector: string | null) => post({ type: 'oide-highlight', selector: selector?.slice(0, 500) ?? null }), [post]);
  // A tray row asked to show its pin: outline and scroll to its element once this page is the pin's
  // (the Viewer switches to it), then let the outline go after a moment.
  const focus = useArtifactFeedback((s) => (s.focus?.artifactId === meta.id && s.focus.from === 'tray' ? s.focus : null));
  const shownFocus = useRef(0);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(focusTimer.current), []);
  useEffect(() => {
    if (!focus || focus.seq === shownFocus.current || !pickable || !ready) return;
    const pin = pins.find((x) => x.id === focus.id);
    if (!pin?.selector) {
      shownFocus.current = focus.seq;
      useArtifactFeedback.getState().clearFocus(focus.seq);
      return;
    }
    if ((pin.page ?? '') !== page) return;
    const seq = (shownFocus.current = focus.seq);
    useArtifactFeedback.getState().clearFocus(seq);
    highlight(pin.selector);
    clearTimeout(focusTimer.current);
    focusTimer.current = setTimeout(() => {
      if (shownFocus.current === seq && !live.current.check) highlight(null);
    }, PIN_OUTLINE_MS);
  }, [focus, pins, page, pickable, ready, highlight]);
  const addFindings = (indexes: readonly number[]) => {
    if (check?.status !== 'done') return;
    const store = useArtifactFeedback.getState();
    for (const i of indexes) {
      const f = check.result.findings[i];
      if (f && !added.has(i)) store.add(meta.id, findingPin(f, check.result.page || meta.entry));
    }
    setAdded((prev) => new Set([...prev, ...indexes]));
  };

  const formStyle = (): CSSProperties => {
    const el = box.current;
    if (!el || !picked) return { left: 8, top: 8 };
    const w = el.clientWidth || picked.viewport.w;
    const h = el.clientHeight || picked.viewport.h;
    // The frame's page (its viewport) is drawn at `fit.scale` from `fit.left` in the box: a fixed
    // size is centred, and scaled down when the box is narrower. Fit fills the box.
    const f = fit?.w ? fit : { w, h, scale: 1, left: 0 };
    const sx = (f.w * f.scale) / picked.viewport.w;
    const sy = (f.h * f.scale) / picked.viewport.h;
    return formPosition({ w, h }, { x: f.left + picked.rect.x * sx, y: picked.rect.y * sy, w: picked.rect.w * sx, h: picked.rect.h * sy });
  };

  const where = picked ? pinWhere({ page: picked.page || meta.entry, selector: picked.selector, tag: picked.tag }) : '';
  /** The line under the page only says which version this is. */
  const idle = !(pickable && (commenting || drafting || design.pending || varCount)) && !selecting && !dirty;
  return (
    <div className="flex-1 min-w-0 min-h-0 flex phone:flex-col turned:flex-row" onKeyDown={selecting || (layersOpen && pickable) ? design.onKeyDown : undefined}>
    {layersOpen && pickable && (
      <LayersPanel
        {...layers.panel}
        onClose={() => onLayersOpen?.(false)}
        onDesign={showDesign}
        tab={layersTab}
        onTab={setLayersTab}
        assets={
          <AssetsPanel
            artifactId={meta.id}
            blocks={shownBlocks}
            images={assets?.images ?? null}
            savedBlocks={savedBlocks}
            onInsertBlock={(block) => insert('block', { block })}
            onInsertImage={(image) => insert('image', { image })}
            onDrag={(item) => {
              if (!item) endDrop();
              setDropPlace(null);
              setAssetDrag(item);
            }}
            page={page || meta.entry}
            onBlock={(block, name) => design.onBlock(block, name)}
            onSelectBlock={selectBlock}
            {...(design.edit.blocked ? { blocked: design.edit.blocked } : {})}
          />
        }
      />
    )}
    <div className={cn('flex-1 min-w-0 min-h-0 flex flex-col gap-1.5', selecting && 'mr-3 phone:mr-0')}>
      <div ref={box} className={cn('relative flex-1 min-h-0 rounded-xl border bg-raised overflow-hidden', PHONE_EDGES, tool && pickable ? 'border-accent' : 'border-line-2')}>
        <DesignFrame artifactId={meta.id} title={meta.title} html={saved.content} version={saved.version} reload={reloads} draft={draftRev} className="w-full h-full" frameRef={frame} onSource={setSource} width={width} onFit={fitChanged} {...(openPage ? { page: openPage, fallback: <PageNotice page={openPage} /> } : {})} />
        {assetDrag && (
          // The frame would swallow the drop: while an asset is dragged, this layer takes it.
          <div
            aria-hidden
            className="absolute inset-0 border-2 border-dashed border-accent rounded-xl bg-[rgba(122,162,247,0.04)] text-[12.5px] text-ink"
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(ASSET_DRAG_TYPE)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              // Ask the frame what is under the pointer (dragover repeats while it rests: only when it moved).
              const pt = pagePoint(e.clientX, e.clientY);
              const last = probeQueued.current;
              if (!pt || (last && Math.abs(last.x - pt.x) < 2 && Math.abs(last.y - pt.y) < 2)) return;
              probeQueued.current = pt;
              post({ type: 'oide-drop-probe', x: pt.x, y: pt.y });
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              endDrop();
            }}
            onDrop={(e) => {
              e.preventDefault();
              const item = assetDrag;
              const place = dropPlaceRef.current;
              setAssetDrag(null);
              endDrop();
              insertAsset(item, place ? placeOf(place) : undefined);
            }}
          >
            <span className="absolute left-1/2 bottom-3 -translate-x-1/2 max-w-[90%] truncate px-2 py-1 rounded-md bg-card border border-line-3 shadow-dialog">
              Drop to insert {'block' in assetDrag ? assetDrag.block.name : assetDrag.image} {dropPlace ? placeWords(dropPlace) : 'here'}
            </span>
          </div>
        )}
        {check && (
          <CheckFindings
            state={check}
            added={added}
            onHighlight={highlight}
            onAdd={addFindings}
            onRecheck={recheck}
            onClose={() => {
              setCheck(null);
              highlight(null);
            }}
          />
        )}
        {picked && (
          <CommentForm
            key={`${picked.selector}#${picked.rect.x},${picked.rect.y}`}
            where={where}
            quote={snippet(picked.text, 80)}
            style={formStyle()}
            onCancel={() => setPicked(null)}
            onAdd={(comment) => {
              useArtifactFeedback.getState().add(meta.id, { page: picked.page || meta.entry, selector: picked.selector, tag: picked.tag, ...(width ? { width } : {}), text: snippet(picked.text, 300), comment });
              setPicked(null);
            }}
          />
        )}
      </div>
      {/* On a phone a sheet or the comment form needs this line's room, on a turned one the page itself. */}
      <div className={cn('contents phone:flex phone:items-center phone:gap-2 phone:min-h-11 phone:px-2', phone && (designOpen || layersOpen || picked) && 'phone:hidden', idle && 'turned:hidden')}>
      <span className="phone:flex-1 phone:min-w-0 text-[11.5px] text-ink-3" aria-live="polite">
        {placing && selecting && touch
          ? `Tap where the new ${placing === 'frame' ? 'frame' : 'text'} goes: before or after an element, or inside a frame from its middle.`
          : placing && selecting
          ? `Click where the new ${placing === 'frame' ? 'frame' : 'text'} goes: before or after an element, or inside a frame from its middle. Esc cancels.`
          : commenting && pickable && touch
          ? repin
            ? `Tap the element comment ${pins.find((x) => x.id === repin)?.n ?? ''} should point at now.`
            : 'Tap a part of the page to comment on it.'
          : commenting && pickable && repin
          ? `Click the element comment ${pins.find((x) => x.id === repin)?.n ?? ''} should point at now. Esc cancels.`
          : commenting && pickable
          ? 'Click a part of the page to comment on it. Esc stops.'
          : selecting && touch
            ? 'Tap an element to change it, or the empty page to clear the selection.'
          : selecting
            ? 'Click an element to inspect and edit it; drag its handles to resize it or change its padding and gaps, drag it to reorder; Shift+click selects several; double-click text to change it; hold Alt over another to measure. Enter, Shift+Enter, Tab move the selection. Esc stops.'
            : drafting && pickable
              ? 'Previewing your unsaved changes.'
              : (design.pending || varCount) && pickable
                ? `Showing your unsaved Design panel edits. Select${touch ? '' : ' (V)'} lists them; Save writes them.`
              : dirty
                ? `Showing v${saved.version}. Save to refresh the preview.`
              : `v${saved.version}, sandboxed: no access to oIDE, no network but the sites you allow.`}
      </span>
      {phone && selecting && (
        <Button size={28} onClick={showDesign}>
          Design
        </Button>
      )}
      {phone && commenting && unsent > 0 && (
        // The Agent part has the comments and Send.
        <Button size={28} variant="primary" onClick={() => useArtifactFeedback.getState().setPanelOpen(meta.id, true)}>
          {unsent} {unsent === 1 ? 'comment' : 'comments'} to send
        </Button>
      )}
      </div>
    </div>
    {selecting && (
      <DesignPanel
        selection={selection}
        measure={measure}
        onNav={nav}
        sheet={{ open: designOpen, onClose: () => setDesignOpen(false) }}
        {...(onLayersOpen ? { onLayers: () => onLayersOpen(true) } : {})}
        styles={styles}
        edit={design.edit}
        {...(canvas.arrange ? { arrange: canvas.arrange } : {})}
        stylesTab={
          <StylesTab
            meta={meta}
            files={styleFiles.files}
            version={styleFiles.version}
            styles={styles}
            rules={rules}
            edits={edits}
            onEdits={setEdits}
            onSaved={(next) => onStylesSaved?.(next)}
            blocked={dirty ? 'Save or discard your changes in Code first.' : design.pending ? 'Save or discard your Design panel edits first.' : undefined}
          />
        }
        {...(varCount
          ? {
              vars: {
                count: varCount,
                invalid: varInvalid,
                saving: savingEdits ?? false,
                alsoSaves: design.edit.pending.save,
                ...(dirty ? { blocked: 'Save or discard your changes in Code first.' } : {}),
                onSave: () => onSaveEdits?.(),
                onDiscard: () => discardDesignDrafts(meta.id, { vars: true }),
              },
            }
          : {})}
      />
    )}
    </div>
  );
}

/** A frame's `oide-drop-place` as where an insert goes. */
function placeOf(p: PreviewDropPlace): InsertAt {
  return { zone: p.zone, selector: p.selector, page: p.page, ...(p.src ? { src: p.src } : {}), ...(p.instances ? { instances: p.instances } : {}) };
}

/** "before the h2 “Pricing”", for the drop label. */
export function placeWords(p: Pick<PreviewDropPlace, 'zone' | 'tag' | 'label'>): string {
  if (p.zone === 'end') return 'at the end of the page';
  const name = p.label ? `the ${p.tag} “${p.label}”` : `the ${p.tag}`;
  return p.zone === 'into' ? `inside ${name}, last` : `${p.zone} ${name}`;
}

/** Stands in for another page of the design where main serves no preview (the web mock). */
export function PageNotice({ page }: { page: string }) {
  return (
    <div role="note" className="absolute inset-0 flex items-center justify-center bg-raised text-ink-2 text-center p-4 text-[12.5px]">
      <span>
        <span className="font-mono">{page}</span> previews in the desktop app.
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ doc */

const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,table,img';
const HEADING = /^H[1-6]$/;
const BLOCK_LABEL: Record<string, string> = { P: 'paragraph', LI: 'list item', PRE: 'code block', BLOCKQUOTE: 'quote', TABLE: 'table', IMG: 'image' };

interface DocPick {
  blockIndex: number;
  block: string;
  heading?: string;
  text: string;
  /** Where the form goes, in the scroll content's coordinates. */
  at: { x: number; y: number; w: number; h: number };
}

/** The block under a click in the rendered doc, its text and the nearest heading above (exported for tests). */
export function pickDocBlock(root: HTMLElement, target: EventTarget | null): Omit<DocPick, 'at'> & { el: HTMLElement } | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest(BLOCKS);
  if (!(el instanceof HTMLElement) || !root.contains(el)) return null;
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(BLOCKS));
  const blockIndex = blocks.indexOf(el);
  if (blockIndex < 0) return null;
  const isHeading = HEADING.test(el.tagName);
  let heading: string | undefined;
  for (let i = blockIndex; i >= 0; i--) {
    const b = blocks[i]!;
    if (HEADING.test(b.tagName)) {
      heading = snippet(b.textContent ?? '', 120);
      break;
    }
  }
  const raw = el.tagName === 'IMG' ? (el.getAttribute('alt') ?? '') : (el.textContent ?? '');
  return { el, blockIndex, block: isHeading ? 'heading' : (BLOCK_LABEL[el.tagName] ?? 'block'), ...(heading ? { heading } : {}), text: snippet(raw, 300) };
}

/** The element that shows a picked block's pin: the block, or for a table its outer box. */
export function pinTarget(block: HTMLElement | undefined): HTMLElement | undefined {
  if (block?.tagName !== 'TABLE') return block;
  const box = block.closest('.oide-md-table');
  return box instanceof HTMLElement ? box : block;
}

export interface DocCommentPreviewProps {
  meta: ArtifactMeta;
  /** The text shown (the live draft). */
  source: string;
  commenting: boolean;
  onCommenting: (on: boolean) => void;
  /** The Outline's last pick: scroll to the heading with this id (`n` tells two picks of one heading apart). */
  jump?: { id: string; n: number } | null;
}

/** The rendered doc (live draft) with click-to-pick and markers on the picked blocks. */
export function DocCommentPreview({ meta, source, commenting, onCommenting, jump }: DocCommentPreviewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const pins = useMarkerPins(meta.id);
  const [pick, setPick] = useState<DocPick | null>(null);
  useStopOnEscape(commenting, () => onCommenting(false));
  const phone = usePhone();
  const touch = useTouch();
  // On a phone the form lies along the lower edge, over the text: the block it is about moves above it.
  useEffect(() => {
    const s = scroller.current;
    if (!phone || !pick || !s) return;
    const show = () => {
      const room = s.clientHeight - formCover(s);
      const over = Math.min(pick.at.y + pick.at.h - (s.scrollTop + room), pick.at.y - s.scrollTop - 8);
      if (over > 0) s.scrollTop += over;
    };
    show();
    if (typeof ResizeObserver === 'undefined') return;
    // The keyboard opens after the form.
    const ro = new ResizeObserver(show);
    ro.observe(s);
    return () => ro.disconnect();
  }, [phone, pick]);
  // A tray row asked to show its pin: scroll its block into view and outline it a moment.
  const focus = useArtifactFeedback((s) => (s.focus?.artifactId === meta.id && s.focus.from === 'tray' ? s.focus : null));
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  useEffect(() => {
    const root = view.current;
    if (!focus || !root) return;
    const pin = pins.find((x) => x.id === focus.id);
    useArtifactFeedback.getState().clearFocus(focus.seq);
    if (pin?.blockIndex === undefined) return;
    // A table's outline goes on its outer box, as its pin does (the scrolling box would clip it).
    const el = pinTarget(root.querySelectorAll<HTMLElement>(BLOCKS)[pin.blockIndex]);
    if (!el) return;
    for (const was of Array.from(root.querySelectorAll('[data-oide-flash]'))) was.removeAttribute('data-oide-flash');
    el.scrollIntoView?.({ block: 'center' });
    el.setAttribute('data-oide-flash', '');
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => el.removeAttribute('data-oide-flash'), PIN_OUTLINE_MS);
  }, [focus, pins]);
  useEffect(() => {
    if (!commenting) setPick(null);
  }, [commenting]);
  useEffect(() => {
    if (jump) jumpToHeading(view.current, jump.id);
  }, [jump]);

  // Markers: a numbered badge on each picked block (CSS draws it from data-oide-pin). The HTML is
  // React's dangerouslySetInnerHTML, which React never reconciles, so marking it here is safe.
  useLayoutEffect(() => {
    const root = view.current;
    if (!root) return;
    for (const el of Array.from(root.querySelectorAll('[data-oide-pin]'))) el.removeAttribute('data-oide-pin');
    const blocks = root.querySelectorAll<HTMLElement>(BLOCKS);
    const byBlock = new Map<number, number[]>();
    for (const p of pins) if (p.blockIndex !== undefined) byBlock.set(p.blockIndex, [...(byBlock.get(p.blockIndex) ?? []), p.n]);
    // A table's badge goes on its outer box (lib/markdown.ts): the scrolling box inside would clip it.
    for (const [i, ns] of byBlock) pinTarget(blocks[i])?.setAttribute('data-oide-pin', ns.join(', '));
  });

  const onClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!commenting || !view.current) return;
    // Commenting: a click picks; it never follows a link.
    e.preventDefault();
    e.stopPropagation();
    const hit = pickDocBlock(view.current, e.target);
    if (!hit) return;
    const s = scroller.current;
    const r = hit.el.getBoundingClientRect();
    const sr = s?.getBoundingClientRect();
    const at = { x: r.left - (sr?.left ?? 0), y: r.top - (sr?.top ?? 0) + (s?.scrollTop ?? 0), w: r.width, h: r.height };
    const { el: _el, ...rest } = hit;
    setPick({ ...rest, at });
  };

  const formStyle = (): CSSProperties => {
    const s = scroller.current;
    if (!pick) return { left: 8, top: 8 };
    return formPosition({ w: s?.clientWidth || 600, h: s?.clientHeight || 400 }, pick.at, s?.scrollTop ?? 0);
  };

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-1.5">
      <div
        ref={scroller}
        className={cn('relative flex-1 min-h-0 rounded-xl border bg-raised overflow-auto', PHONE_EDGES, commenting ? 'border-accent' : 'border-line-2')}
        aria-label={`Preview of ${meta.title}`}
        role="region"
      >
        <MarkdownView source={source} viewRef={view} onClickCapture={onClickCapture} className={cn('oide-md-pins', commenting && 'oide-md-picking')} />
        {pick && (
          <CommentForm
            key={`${pick.blockIndex}`}
            where={pinWhere({ heading: pick.heading, block: pick.block })}
            quote={snippet(pick.text, 80)}
            style={formStyle()}
            inScroll
            onCancel={() => setPick(null)}
            onAdd={(comment) => {
              useArtifactFeedback.getState().add(meta.id, { heading: pick.heading, block: pick.block, blockIndex: pick.blockIndex, text: pick.text, comment });
              setPick(null);
            }}
          />
        )}
      </div>
      {commenting && (
        <span className="phone:px-2 phone:py-1 text-[11.5px] text-ink-3" aria-live="polite">
          {touch ? 'Tap a paragraph, heading or list item to comment on it.' : 'Click a paragraph, heading or list item to comment on it. Esc stops.'}
        </span>
      )}
    </div>
  );
}
