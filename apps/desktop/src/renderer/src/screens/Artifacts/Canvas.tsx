/**
 * The design Canvas (Artifacts › open view › View › Canvas; screen-artifacts.md › Canvas): every page of
 * a design at each chosen size, side by side as frames on a pannable, zoomable surface, as a Figma user
 * expects. Geometry and the per-artifact layout live in canvasModel.ts.
 *
 * - Pan: drag the empty canvas, Space+drag or middle-drag anywhere, scroll (Shift+scroll sideways) or
 *   the arrow keys. Zoom: Ctrl/Cmd+scroll or pinch (around the pointer; over a frame with a tool on too,
 *   which its picker passes on as `oide-wheel`), Ctrl/Cmd+= / -, Shift+1 zoom to fit, Shift+2 zoom to
 *   the active frame, Shift+0 100%, the zoom % menu (with Reset layout). Frames are live `DesignFrame`s
 *   laid out at their CSS width and scaled by the canvas's CSS transform. A frame more than
 *   `MOUNT_MARGIN` px off screen is unloaded (paused) until it comes back.
 * - By finger: one finger moves the canvas wherever it goes down (a label or an edge too), two zoom around their middle.
 *   The frames then take no touch of their own, whatever tool is on: a tap is passed on to the frame's picker
 *   (`oide-tap`). A frame shows one button, its menu, with Open in Preview and Remove in it; moving a frame and
 *   dragging its edge need a mouse.
 * - Frames: "Add frame" (page and size, at most 12), drag a label to move a frame, double-click it (or
 *   its Open in Preview button) to open that page and size in Preview. Its menu (`···`, or a right
 *   click on the label, which adds Open in Preview on top) changes the size (Desktop, Tablet, Mobile,
 *   Custom), turns Full height on (the frame grows to its page's height, as the picker measures it:
 *   `oide-page-height`) and duplicates it; its right edge drags to any width.
 *   × removes it, with Undo on the toast. An emptied canvas offers Add frame and Add all pages.
 * - The frames show the saved version. Unsaved edits (the Design panel's in Preview, Code's) are named
 *   above the canvas with Save, never silently missing.
 * - With no tool on, frames take no pointer input (the canvas pans and zooms over them). With Select or
 *   Comment on, each frame's picker works as in Preview, but Select inspects only (`oide-canvas-frame`:
 *   no handles, in-place text or edit keys, so nothing that would not be kept is shown as made): the
 *   frame clicked is the active one, the Design panel shows its selection, and a comment's form sits on
 *   the picked element, its rect mapped from the frame's page coordinates through the zoom
 *   (`frameRectToScreen`).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { PreviewPickerMessage, type ArtifactMeta, type PreviewMeasure, type PreviewPicked, type PreviewSelected, type PreviewTool } from '@oide/protocol';
import { Button, Dialog, Icon, Menu, Select, TextField, cn, isPhone, isTouch, useContextMenu, type ContextMenuEntry, type MenuItem } from '@oide/ui';
import { invokeOr, isMac } from '../../lib/bridge';
import { trackContextMenuOpened, trackDesignCanvasFrame, trackDesignCanvasOpened, trackDesignSelect } from '../../lib/telemetry';
import { usePhone, useTouch } from '../../lib/phone';
import { useKeymapScope } from '../../lib/useKeymap';
import { toast } from '../../stores/ui';
import { CommentForm, formCover } from './Comments';
import { splitEdits } from './designEdits';
import { useArtifactDrafts } from './draftStore';
import { DesignPanel, type SelectNav } from './DesignPanel';
import { useArtifactFeedback, useMarkerPins } from './feedbackStore';
import { PHONE_EDGES } from './phoneClasses';
import { DesignFrame, type DesignSource } from './Preview';
import { pinWhere, snippet, unsentPins, type FeedbackPin } from './model';
import {
  CANVAS_MAX_FRAMES,
  CANVAS_SIZES,
  CUSTOM_WIDTH,
  addFrame,
  clampWidth,
  duplicateFrame,
  forgetStaleHeights,
  frameAt,
  frameBoxHeight,
  frameLabel,
  frameOnScreen,
  judgeHeight,
  frameRectToScreen,
  nextZoomStep,
  pinchView,
  reconcileFrames,
  defaultLayout,
  resizeFrame,
  restoreFrame,
  revealRect,
  roomAbove,
  screenToFrame,
  setFullHeight,
  sizeLabel,
  useCanvasLayouts,
  visibleFrameIds,
  wheelView,
  withPageHeight,
  withoutHeight,
  zoomAround,
  zoomToFit,
  zoomToFrame,
  type CanvasFrame,
  type CanvasView,
  RECHECK_DELAY,
  type HeightState,
  type Point,
} from './canvasModel';

export interface DesignCanvasProps {
  meta: ArtifactMeta;
  /** The saved version shown in every frame. */
  saved: { version: number; content: string };
  /** The design's pages (the entry first); a React design has one, its entry. */
  pages: readonly string[];
  tool: PreviewTool | null;
  onTool: (tool: PreviewTool | null) => void;
  /** Whether frames can take Select and Comment (main serves them with the picker), for the toolbar. */
  onPickable: (pickable: boolean) => void;
  /** Double-click a frame's label: open that page at that width in Preview. */
  onOpenInPreview: (page: string, width: number) => void;
  /** Code has unsaved edits (the entry or the file open): the frames do not show them either. */
  codeDirty?: boolean;
  /** Save the unsaved edits (the Viewer's Save), when there is something Save can write. */
  onSave?: () => void;
  saving?: boolean;
}

const MAX_FRAME_PINS = 100;
const FORM_W = 300;
const FORM_H = 168;
const LABEL_H = 22;
/** A button's height for a finger (wiki phone.md). */
const FINGER = 44;

const EDGE_W = 8;
const ORIGIN: CanvasView = { zoom: 1, x: 0, y: 0 };
/** Arrow keys pan this far (Shift: `PAN_STEP_BIG`), in screen px. */
const PAN_STEP = 60;
const PAN_STEP_BIG = 300;

/** Whether a key belongs to a field or a control (they keep Space, Shift+1, Shift+0 and the arrows). */
function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.('input, textarea, select, button, a, [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="tab"], [role="separator"], [contenteditable=""], [contenteditable="true"], .monaco-editor, [role="dialog"]');
}
/** Whether a key goes to text being written (Ctrl/Cmd+= and - stay the canvas's everywhere else). */
function writing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor, [role="dialog"]');
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A finger that moved less than this (px) taps. */
const TAP_SLOP = 8;
/** The controls that lie over the canvas: a finger on one is theirs. */
const OVER_CANVAS = 'button, a, input, textarea, select, [role="dialog"], [role="menu"]';

export function DesignCanvas({ meta, saved, pages, tool, onTool, onPickable, onOpenInPreview, codeDirty = false, onSave, saving = false }: DesignCanvasProps) {
  const phone = usePhone();
  const touch = useTouch();
  /** On a phone: whether the Design sheet is open. */
  const [designOpen, setDesignOpen] = useState(false);
  const stored = useCanvasLayouts((s) => s.byArtifact[meta.id]);
  const setLayout = useCanvasLayouts((s) => s.setLayout);
  const pageKey = pages.join('\n');
  // The frames: the stored layout (its frames whose page still exists), else a row per page.
  const frames = useMemo(() => (stored ? reconcileFrames(stored.frames, pages) : defaultLayout(pages)), [stored?.frames, pageKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [view, setView] = useState<CanvasView | null>(stored?.view ?? null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const saveFrames = useCallback((next: CanvasFrame[]) => setLayout(meta.id, { frames: next, ...(viewRef.current ? { view: viewRef.current } : {}) }), [meta.id, setLayout]);
  const saveRef = useRef(saveFrames);
  saveRef.current = saveFrames;
  // A new canvas (or one whose pages changed) is written down, so reopening shows the same frames.
  useEffect(() => {
    if (!stored || stored.frames !== frames) saveFrames(frames);
  }, [frames]); // eslint-disable-line react-hooks/exhaustive-deps

  // The viewport's size, and the first view: zoom to fit, unless the layout kept one.
  const viewport = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const read = () => setBox((b) => (b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }));
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!view && box.w > 0 && box.h > 0) setView(zoomToFit(frames, box));
  }, [view, box, frames]);
  const v = view ?? { zoom: 1, x: 0, y: 0 };
  // The view is kept with the layout, a moment after it stops changing (not on every pointer move).
  useEffect(() => {
    if (!view) return;
    const t = setTimeout(() => setLayout(meta.id, { frames: framesRef.current, view }), 300);
    return () => clearTimeout(t);
  }, [view, meta.id, setLayout]);

  const tracked = useRef(false);
  useEffect(() => {
    if (tracked.current) return;
    tracked.current = true;
    trackDesignCanvasOpened(frames.length);
  }, [frames.length]);

  /* ---------------------------------------------------------------- zoom */
  const fit = useCallback(() => setView(zoomToFit(framesRef.current, box)), [box]);
  const zoomTo = useCallback((zoom: number) => setView((cur) => zoomAround(cur ?? ORIGIN, zoom, { x: box.w / 2, y: box.h / 2 })), [box]);
  const step = useCallback((dir: 1 | -1) => setView((cur) => zoomAround(cur ?? ORIGIN, nextZoomStep((cur ?? ORIGIN).zoom, dir), { x: box.w / 2, y: box.h / 2 })), [box]);
  const pan = useCallback((dx: number, dy: number) => setView((cur) => ({ ...(cur ?? ORIGIN), x: (cur ?? ORIGIN).x + dx, y: (cur ?? ORIGIN).y + dy })), []);
  /** A wheel turn at a viewport point (the canvas's own, or one a frame's picker passed on). */
  const wheelAt = useCallback((at: Point, w: Parameters<typeof wheelView>[2]) => setView((cur) => wheelView(cur ?? ORIGIN, at, w)), []);

  // Scroll pans, Ctrl/Cmd+scroll (and a trackpad pinch, which arrives as Ctrl+wheel) zooms around the
  // pointer. A native listener: React's wheel listener is passive and could not stop the page zooming.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      wheelAt({ x: e.clientX - r.left, y: e.clientY - r.top }, { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, zoom: e.ctrlKey || e.metaKey, shift: e.shiftKey });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [wheelAt]);

  // The keys (also passed on by a frame's picker as `oide-canvas-key`, when the focus is in a page).
  const keys = useRef({ fit, zoomTo, step, pan, toFrame: (_id?: string) => {} });
  // Space held: the next drag pans, over frames too. Shift+1 fits, Shift+2 zooms to the active frame,
  // Shift+0 is 100% (by key position, so a keyboard where Shift+1 types another character works the
  // same); Ctrl/Cmd+= / - zoom in and out; the arrow keys pan while the focus is on the canvas.
  const [space, setSpace] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const k = keys.current;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && !writing(e.target)) {
        if (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') {
          e.preventDefault();
          k.step(1);
        } else if (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract') {
          e.preventDefault();
          k.step(-1);
        }
        return;
      }
      if (typing(e.target) || mod || e.altKey) return;
      if (e.code === 'Space') {
        if (!space) setSpace(true);
        e.preventDefault();
      } else if (e.shiftKey && e.code === 'Digit1') {
        e.preventDefault();
        k.fit();
      } else if (e.shiftKey && e.code === 'Digit2') {
        e.preventDefault();
        k.toFrame();
      } else if (e.shiftKey && e.code === 'Digit0') {
        e.preventDefault();
        k.zoomTo(1);
      } else if (/^Arrow(Left|Right|Up|Down)$/.test(e.key) && viewport.current?.contains(e.target as Node)) {
        e.preventDefault();
        const d = e.shiftKey ? PAN_STEP_BIG : PAN_STEP;
        k.pan(e.key === 'ArrowLeft' ? d : e.key === 'ArrowRight' ? -d : 0, e.key === 'ArrowUp' ? d : e.key === 'ArrowDown' ? -d : 0);
      }
    };
    const up = (e: KeyboardEvent) => e.code === 'Space' && setSpace(false);
    const blur = () => setSpace(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [space]);

  /* ---------------------------------------------------------------- pan and drag */
  const [panning, setPanning] = useState(false);
  const drag = useRef<{ kind: 'pan'; x: number; y: number } | { kind: 'frame'; id: string; x: number; y: number; moved: boolean } | { kind: 'width'; id: string; x: number; w0: number; moved: boolean } | null>(null);
  const [dragged, setDragged] = useState<{ id: string; dx: number; dy: number; width?: number } | null>(null);
  const startPan = (e: ReactPointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { kind: 'pan', x: e.clientX, y: e.clientY };
    setPanning(true);
  };
  // Fingers: one moves the canvas, two zoom around their middle. Each time a finger comes or goes the gesture starts
  // again from the view and the places of that moment, so nothing jumps.
  const fingers = useRef(new Map<number, Point>());
  const gesture = useRef<{ view: CanvasView; from: Point[]; now: CanvasView; moved: boolean; label: boolean } | null>(null);
  const restart = (g: NonNullable<typeof gesture.current>) => {
    g.view = g.now;
    g.from = [...fingers.current.values()];
  };
  const pointIn = (e: ReactPointerEvent<HTMLElement>): Point => {
    const r = viewport.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onFingerDown = (e: ReactPointerEvent<HTMLElement>) => {
    const t = e.target as Element;
    // A menu in a portal bubbles here too, though it lies elsewhere.
    if (!viewport.current?.contains(t) || t.closest(OVER_CANVAS) || fingers.current.size >= 2) return;
    fingers.current.set(e.pointerId, pointIn(e));
    const g = (gesture.current ??= { view: ORIGIN, from: [], now: viewRef.current ?? ORIGIN, moved: false, label: !!t.closest('[data-frame-label]') });
    if (fingers.current.size > 1) g.moved = true;
    restart(g);
  };
  const onFingerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || !fingers.current.has(e.pointerId)) return;
    const at = pointIn(e);
    if (!g.moved && Math.hypot(at.x - g.from[0]!.x, at.y - g.from[0]!.y) < TAP_SLOP) return;
    fingers.current.set(e.pointerId, at);
    if (!g.moved) {
      g.moved = true;
      restart(g);
      // What was under the finger may go (a label off screen): the moves keep coming here.
      viewport.current?.setPointerCapture?.(e.pointerId);
      return;
    }
    const [a, b] = [...fingers.current.values()];
    const [fromA, fromB] = g.from;
    g.now = b && fromB ? pinchView(g.view, [fromA!, fromB], [a!, b]) : { ...g.view, x: g.view.x + a!.x - fromA!.x, y: g.view.y + a!.y - fromA!.y };
    setView(g.now);
  };
  const onFingerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || !fingers.current.delete(e.pointerId)) return;
    if (fingers.current.size) return restart(g);
    gesture.current = null;
    if (!g.moved && !g.label && e.type === 'pointerup') tapAt(g.from[0]!);
  };
  /** A tap with a tool on: a click in the frame there; beside the frames it clears the selection. */
  const tapAt = (p: Point) => {
    if (!tool) return;
    const f = frameAt(p, framesRef.current, viewRef.current ?? ORIGIN);
    if (!f) {
      if (hasSelection.current) clearSelection();
      return;
    }
    if (sources[f.id] === 'url') post(f.id, { type: 'oide-tap', ...screenToFrame(p, f, viewRef.current ?? ORIGIN) });
  };
  const onViewportDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return onFingerDown(e);
    // The empty canvas (or the Space / pan overlay) pans with the left button; anything pans with the middle one.
    const onEmpty = e.target === e.currentTarget || (e.target as HTMLElement).dataset.canvasPan !== undefined;
    // A click on the empty canvas (not Space+drag) clears the selection; Select stays on.
    if (e.button === 0 && onEmpty && !space && hasSelection.current) clearSelection();
    if (e.button === 1 || (e.button === 0 && (space || onEmpty))) {
      startPan(e);
      // Keys (Space, Shift+1, Shift+0) now belong to the canvas, not to the control focused before.
      viewport.current?.focus({ preventScroll: true });
    }
  };
  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === 'touch') return onFingerMove(e);
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = d.kind === 'width' ? 0 : e.clientY - d.y;
    if (d.kind === 'pan') {
      drag.current = { ...d, x: e.clientX, y: e.clientY };
      setView((cur) => {
        const c = cur ?? { zoom: 1, x: 0, y: 0 };
        return { ...c, x: c.x + dx, y: c.y + dy };
      });
    } else if (d.kind === 'width') {
      if (!d.moved && Math.abs(dx) < 2) return;
      d.moved = true;
      setDragged({ id: d.id, dx: 0, dy: 0, width: clampWidth(d.w0 + dx / v.zoom) });
    } else {
      if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      d.moved = true;
      setDragged({ id: d.id, dx: dx / v.zoom, dy: dy / v.zoom });
    }
  };
  const onUp = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === 'touch') return onFingerUp(e);
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'pan') setPanning(false);
    if (d?.kind === 'frame' && dragged && d.moved) {
      saveFrames(framesRef.current.map((f) => (f.id === dragged.id ? { ...f, x: Math.round(f.x + dragged.dx), y: Math.round(f.y + dragged.dy) } : f)));
    }
    if (d?.kind === 'width' && dragged?.width !== undefined && d.moved) {
      saveFrames(resizeFrame(framesRef.current, dragged.id, dragged.width));
      trackDesignCanvasFrame('drag_width');
    }
    setDragged(null);
  };
  // Pointer capture keeps the moves coming to the label; they bubble to the viewport's handlers.
  const startFrameDrag = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    // The middle button and Space+drag pan instead (the viewport's handler, as the event bubbles).
    if (e.button !== 0 || space || e.pointerType === 'touch') return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { kind: 'frame', id, x: e.clientX, y: e.clientY, moved: false };
  };
  /** Drag a frame's right edge: any width within the custom bounds (its page is laid out again). */
  const startWidthDrag = (e: ReactPointerEvent<HTMLElement>, f: CanvasFrame) => {
    if (e.button !== 0 || space || e.pointerType === 'touch') return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { kind: 'width', id: f.id, x: e.clientX, w0: f.width, moved: false };
  };
  const shown = (f: CanvasFrame): CanvasFrame => {
    if (dragged?.id !== f.id) return f;
    if (dragged.width !== undefined) return dragged.width === f.width ? f : { ...withoutHeight(f), width: dragged.width };
    return { ...f, x: f.x + dragged.dx, y: f.y + dragged.dy };
  };

  /* ---------------------------------------------------------------- frames on screen */
  const mounted = useMemo(() => {
    const ids = view ? visibleFrameIds(frames, view, box) : new Set<string>();
    if (dragged) ids.add(dragged.id);
    return ids;
  }, [frames, view, box, dragged]);

  /* ---------------------------------------------------------------- Select and Comment in frames */
  const els = useRef(new Map<string, HTMLIFrameElement>());
  const framePage = useRef(new Map<string, string>());
  /** Each frame's Full height checks during its current page load (judgeHeight). */
  const heightStates = useRef(new Map<string, HeightState>());
  /** A recheck waiting for the page to settle (RECHECK_DELAY), per frame. */
  const rechecks = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const cancelRecheck = useCallback((id: string) => {
    const t = rechecks.current.get(id);
    if (t !== undefined) clearTimeout(t);
    rechecks.current.delete(id);
  }, []);
  useEffect(() => () => rechecks.current.forEach((t) => clearTimeout(t)), []);
  const pins = useMarkerPins(meta.id);
  const [sources, setSources] = useState<Record<string, DesignSource>>({});
  const pickable = Object.values(sources).includes('url');
  useEffect(() => onPickable(pickable), [pickable, onPickable]);
  const [active, setActive] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ frame: string; m: PreviewPicked } | null>(null);
  const [selection, setSelection] = useState<PreviewSelected | null>(null);
  const [measure, setMeasure] = useState<PreviewMeasure | null>(null);
  const selecting = tool === 'select' && pickable;
  /** By touch a marker is a finger's size on the screen, however small its frame is drawn (told once the zoom rests). */
  const [pinScale, setPinScale] = useState<{ scale?: number }>({});
  const live = useRef({ tool, pins, active, version: saved.version, pinScale });
  live.current = { tool, pins, active, version: saved.version, pinScale };
  const telemetry = useRef({ select: false, measure: false });
  /** Clear the selection and keep Select on (Esc with a selection, a click on the empty canvas). */
  const clearSelection = useCallback(() => {
    const id = live.current.active;
    if (id) els.current.get(id)?.contentWindow?.postMessage({ type: 'oide-select-clear' }, '*');
    setSelection(null);
    setMeasure(null);
  }, []);
  const hasSelection = useRef(false);
  hasSelection.current = selecting && !!selection;
  // Esc outside the frames: with a selection, the first clears it; then the tool goes off.
  useKeymapScope('artifact-commenting', { 'view.back': () => (hasSelection.current ? clearSelection() : onTool(null)) }, { enabled: tool !== null });

  const post = useCallback((id: string, msg: unknown) => els.current.get(id)?.contentWindow?.postMessage(msg, '*'), []);
  const pagePins = useCallback(
    (list: readonly FeedbackPin[], page: string) => list.filter((x) => x.selector && (x.page ?? '') === page).slice(0, MAX_FRAME_PINS).map((x) => ({ n: x.n, selector: x.selector!.slice(0, 500) })),
    [],
  );

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      let id: string | undefined;
      for (const [k, el] of els.current) if (el.contentWindow && el.contentWindow === e.source) id = k;
      if (!id) return;
      const parsed = PreviewPickerMessage.safeParse(e.data);
      if (!parsed.success) return;
      const m = parsed.data;
      const now = live.current.tool;
      if (m.type === 'oide-picker-ready') {
        framePage.current.set(id, m.page);
        heightStates.current.delete(id);
        cancelRecheck(id);
        // Inspect only here, and the Canvas's wheel and keys (main serves every frame with the picker).
        post(id, { type: 'oide-canvas-frame', on: true });
        if (live.current.active === id) {
          setSelection(null);
          setMeasure(null);
        }
        post(id, { type: 'oide-pick-mode', on: now === 'comment' });
        post(id, { type: 'oide-select-mode', on: now === 'select' });
        post(id, { type: 'oide-pins', pins: pagePins(live.current.pins, m.page), ...live.current.pinScale });
      } else if (m.type === 'oide-pick-cancel') {
        setPicked(null);
        onTool(null);
      } else if (m.type === 'oide-deselected') {
        // Esc with a selection, or a click on the frame's empty page: Select stays on.
        if (live.current.active !== id) return;
        setSelection(null);
        setMeasure(null);
      } else if (m.type === 'oide-tool') {
        if (now) onTool(m.tool);
      } else if (m.type === 'oide-selected') {
        if (now !== 'select') return;
        // Another frame's selection goes: turning its Select off and on clears the outline there.
        const prev = live.current.active;
        if (prev && prev !== id) {
          post(prev, { type: 'oide-select-mode', on: false });
          post(prev, { type: 'oide-select-mode', on: true });
        }
        setActive(id);
        setSelection(m);
        setMeasure(null);
        if (isPhone()) setDesignOpen(true);
        if (!telemetry.current.select) {
          telemetry.current.select = true;
          trackDesignSelect('select');
        }
      } else if (m.type === 'oide-measure') {
        if (now !== 'select' || live.current.active !== id) return;
        setMeasure(m);
        if (!telemetry.current.measure) {
          telemetry.current.measure = true;
          trackDesignSelect('measure');
        }
      } else if (m.type === 'oide-measure-end') {
        setMeasure(null);
      } else if (m.type === 'oide-picked' && now === 'comment') {
        setActive(id);
        setPicked({ frame: id, m });
      } else if (m.type === 'oide-pin-clicked') {
        // By finger only: with a mouse the Canvas's pins are marks, as they always were.
        const pin = isTouch() ? live.current.pins.find((x) => x.n === m.n && (x.page ?? '') === m.page) : undefined;
        if (!pin) return;
        const store = useArtifactFeedback.getState();
        store.setPanelOpen(meta.id, true);
        store.focusPin(meta.id, pin.id, 'marker');
      } else if (m.type === 'oide-wheel') {
        // Ctrl/Cmd+wheel over a frame with a tool on: the Canvas zooms around that point.
        const f = framesRef.current.find((x) => x.id === id);
        if (!f) return;
        const r = frameRectToScreen({ x: m.x, y: m.y, w: 0, h: 0 }, f, viewRef.current ?? ORIGIN);
        wheelAt({ x: r.x, y: r.y }, { deltaX: m.deltaX, deltaY: m.deltaY, deltaMode: m.deltaMode, zoom: true, shift: false });
      } else if (m.type === 'oide-page-height') {
        // Not while its edge is dragged (the width it was measured at is not kept yet); after the drag
        // the frame is asked again. Kept when measured at the device height; a Full height frame whose
        // page now measures otherwise is measured again there (judgeHeight).
        const d = drag.current;
        if (d?.kind === 'width' && d.id === id) return;
        const f = framesRef.current.find((x) => x.id === id);
        if (!f) return;
        const { action, state } = judgeHeight(f, m.h, m.vh, heightStates.current.get(id) ?? { rechecks: 0 });
        if (action !== 'recheck') {
          // Stored, or the page agrees with what is shown again (a React design rendered): no recheck.
          cancelRecheck(id);
          heightStates.current.set(id, state);
          if (action === 'store') {
            const next = withPageHeight(framesRef.current, id, m.h, m.vh, live.current.version);
            if (next !== framesRef.current) saveRef.current(next);
          }
          return;
        }
        // Disagrees: measure again at the device height once the page has rested (RECHECK_DELAY), with
        // the latest report, unless one that agrees comes first.
        cancelRecheck(id);
        rechecks.current.set(
          id,
          setTimeout(() => {
            rechecks.current.delete(id);
            const now = framesRef.current.find((x) => x.id === id);
            if (!now) return;
            const again = judgeHeight(now, m.h, m.vh, heightStates.current.get(id) ?? { rechecks: 0 });
            if (again.action !== 'recheck') return;
            heightStates.current.set(id, again.state);
            saveRef.current(framesRef.current.map((x) => (x.id === id ? withoutHeight(x) : x)));
          }, RECHECK_DELAY),
        );
      } else if (m.type === 'oide-canvas-key') {
        const k = keys.current;
        if (m.key === 'zoom_in') k.step(1);
        else if (m.key === 'zoom_out') k.step(-1);
        else if (m.key === 'fit') k.fit();
        else if (m.key === 'actual') k.zoomTo(1);
        else k.toFrame(id);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [post, pagePins, onTool, wheelAt, cancelRecheck, meta.id]);

  useEffect(() => {
    for (const id of els.current.keys()) {
      if (tool !== 'comment') post(id, { type: 'oide-pick-mode', on: false });
      if (tool !== 'select') post(id, { type: 'oide-select-mode', on: false });
      if (tool === 'comment') post(id, { type: 'oide-pick-mode', on: true });
      if (tool === 'select') post(id, { type: 'oide-select-mode', on: true });
    }
    if (tool !== 'comment') setPicked(null);
    if (tool !== 'select') {
      setSelection(null);
      setMeasure(null);
      telemetry.current = { select: false, measure: false };
    }
  }, [tool, post]);
  useEffect(() => {
    for (const id of els.current.keys()) post(id, { type: 'oide-pins', pins: pagePins(pins, framePage.current.get(id) ?? ''), ...pinScale });
  }, [pins, post, pagePins, pinScale]);
  useEffect(() => {
    if (!touch) return setPinScale((cur) => (cur.scale ? {} : cur));
    const t = setTimeout(() => setPinScale((cur) => (cur.scale === v.zoom ? cur : { scale: v.zoom })), 250);
    return () => clearTimeout(t);
  }, [touch, v.zoom]);

  // On a phone the Design sheet is about one element: without it the sheet closes.
  const nothingSelected = !selection;
  useEffect(() => {
    if (nothingSelected) setDesignOpen(false);
  }, [nothingSelected]);
  // The sheet, the comment form or the keyboard takes room from the canvas: the element it is about moves into view.
  const about = picked ? { frame: picked.frame, rect: picked.m.rect } : selecting && selection && active ? { frame: active, rect: selection.rect } : null;
  const aboutRef = useRef(about);
  aboutRef.current = about;
  const aboutKey = about ? `${about.frame} ${about.rect.x},${about.rect.y} ${picked ? 'comment' : 'select'}` : null;
  useEffect(() => {
    const a = aboutRef.current;
    const f = a && framesRef.current.find((x) => x.id === a.frame);
    if (!phone || !aboutKey || !a || !f || !box.h) return;
    const room = { w: box.w, h: box.h - (picked ? formCover(viewport.current) : 0) };
    setView((cur) => revealRect(cur ?? ORIGIN, frameRectToScreen(a.rect, f, cur ?? ORIGIN), room));
  }, [phone, aboutKey, box]); // eslint-disable-line react-hooks/exhaustive-deps
  // By finger nothing hovers: the outline of the element commented on goes with the form.
  const pickedIn = picked?.frame;
  useEffect(() => {
    if (!touch || !pickedIn) return;
    return () => post(pickedIn, { type: 'oide-show', selector: null });
  }, [touch, pickedIn, post]);
  const nav = useCallback((to: SelectNav, levels?: number) => active && post(active, { type: 'oide-select-nav', to, ...(levels !== undefined ? { levels } : {}) }), [active, post]);

  const frameRef = useCallback(
    (id: string) => (el: HTMLIFrameElement | null) => {
      if (el) els.current.set(id, el);
      else els.current.delete(id);
    },
    [],
  );
  const refs = useRef(new Map<string, (el: HTMLIFrameElement | null) => void>());
  const refOf = (id: string) => {
    let r = refs.current.get(id);
    if (!r) refs.current.set(id, (r = frameRef(id)));
    return r;
  };
  const sourceSetters = useRef(new Map<string, (s: DesignSource) => void>());
  const sourceOf = (id: string) => {
    let r = sourceSetters.current.get(id);
    if (!r) sourceSetters.current.set(id, (r = (s: DesignSource) => setSources((cur) => (cur[id] === s ? cur : { ...cur, [id]: s }))));
    return r;
  };
  // A frame that is paused or removed no longer counts towards "pickable".
  useEffect(() => {
    setSources((cur) => {
      const keep = Object.fromEntries(Object.entries(cur).filter(([id]) => mounted.has(id)));
      return Object.keys(keep).length === Object.keys(cur).length ? cur : keep;
    });
  }, [mounted]);

  /* ---------------------------------------------------------------- Full height: measured again */
  // A height measured on another version is forgotten (the page may have changed).
  useEffect(() => {
    const next = forgetStaleHeights(framesRef.current, saved.version);
    if (next !== framesRef.current) saveFrames(next);
  }, [saved.version, frames, saveFrames]);
  // A frame whose width changed (its menu, its edge) is asked to measure again: the page may be just as
  // tall at the new width, and the picker posts only what changed.
  const widths = useRef(new Map<string, number>());
  useEffect(() => {
    for (const f of frames) {
      const was = widths.current.get(f.id);
      if (was !== undefined && was !== f.width) post(f.id, { type: 'oide-canvas-frame', on: true });
      widths.current.set(f.id, f.width);
    }
  }, [frames, post]);

  /* ---------------------------------------------------------------- add and remove */
  const [adding, setAdding] = useState(false);
  const [customFor, setCustomFor] = useState<CanvasFrame | null>(null);
  /** × (or Remove frame): the frame goes at once, with Undo on the toast to put it back where it was. */
  const remove = (id: string) => {
    const index = frames.findIndex((f) => f.id === id);
    const frame = frames[index];
    if (!frame) return;
    saveFrames(frames.filter((f) => f.id !== id));
    if (active === id) {
      setActive(null);
      setSelection(null);
      setPicked(null);
    }
    trackDesignCanvasFrame('remove');
    const artifactId = meta.id;
    toast(`Removed the frame ${frameLabel(frame)}.`, 'info', {
      key: `canvas-remove:${artifactId}:${frame.id}`,
      duration: 10000,
      action: {
        label: 'Undo',
        run: () => {
          // The layout as it is now (the Canvas may have closed, or changed, since).
          const now = useCanvasLayouts.getState().byArtifact[artifactId];
          const next = restoreFrame(now?.frames ?? [], frame, index);
          if (!next) {
            toast(`The canvas already holds ${CANVAS_MAX_FRAMES} frames, so the frame could not come back. Remove one first.`, 'warning');
            return;
          }
          useCanvasLayouts.getState().setLayout(artifactId, { frames: next, ...(now?.view ? { view: now.view } : {}) });
          trackDesignCanvasFrame('undo_remove');
        },
      },
    });
  };
  const full = frames.length >= CANVAS_MAX_FRAMES;
  const setSize = (f: CanvasFrame, width: number) => {
    if (width === f.width) return;
    saveFrames(resizeFrame(frames, f.id, width));
    trackDesignCanvasFrame('size');
  };
  const duplicate = (f: CanvasFrame) => {
    const next = duplicateFrame(frames, f.id);
    if (!next) return;
    saveFrames(next.frames);
    trackDesignCanvasFrame('duplicate');
    const r = frameOnScreen(next.copy, v);
    if (r.x + r.w > box.w || r.y + r.h > box.h || r.x < 0 || r.y < 0) setView(zoomToFit(next.frames, box));
  };
  const toggleFull = (f: CanvasFrame) => {
    saveFrames(setFullHeight(frames, f.id, !f.full));
    if (!f.full) trackDesignCanvasFrame('full_height');
  };
  /** A frame's actions: its `···` menu, and (under Open in Preview) its label's right-click menu. */
  const frameItems = (f: CanvasFrame): MenuItem[] => {
    const inline = sources[f.id] === 'inline';
    const custom = !CANVAS_SIZES.some((sz) => sz.width === f.width);
    return [
      ...CANVAS_SIZES.map((sz) => ({ id: sz.value, label: `${sz.label} ${sz.width}`, ...(f.width === sz.width ? { hint: 'Current' } : {}), onSelect: () => setSize(f, sz.width) })),
      { id: 'custom', label: custom ? `Custom ${f.width}…` : 'Custom width…', ...(custom ? { hint: 'Current' } : {}), onSelect: () => setCustomFor(f) },
      {
        id: 'full',
        label: f.full ? 'Show device height' : 'Show full page height',
        disabled: !f.full && inline,
        ...(!f.full && inline ? { title: 'The page is shown without the live preview here, so its height cannot be measured.' } : {}),
        onSelect: () => toggleFull(f),
      },
      { id: 'duplicate', label: 'Duplicate frame', icon: 'copy', disabled: full, ...(full ? { title: `A canvas holds at most ${CANVAS_MAX_FRAMES} frames.` } : {}), onSelect: () => duplicate(f) },
      { id: 'zoom', label: 'Zoom to frame', onSelect: () => setView(zoomToFrame(f, box)) },
      { id: 'remove', label: 'Remove frame', icon: 'trash', danger: true, onSelect: () => remove(f.id) },
    ];
  };
  /** Right click on a frame's label (its id): Open in Preview, then the `···` items. */
  const frameMenu = useContextMenu<string>({ onOpen: (via) => trackContextMenuOpened('design_frame', via) });
  const menuFrame = frameMenu.target === undefined ? undefined : frames.find((f) => f.id === frameMenu.target);
  const frameMenuItems = (f: CanvasFrame): ContextMenuEntry[] => [
    { id: 'preview', label: 'Open in Preview', icon: 'eye', onSelect: () => onOpenInPreview(f.page, f.width) },
    { id: 'sep', separator: true },
    ...frameItems(f),
  ];
  /** Reset layout / Add all pages: a row per page at Desktop and Mobile, as a new canvas starts. */
  const resetLayout = () => {
    const before = framesRef.current;
    const viewBefore = viewRef.current;
    const next = defaultLayout(pages);
    saveFrames(next);
    setView(zoomToFit(next, box));
    setActive(null);
    setSelection(null);
    setPicked(null);
    trackDesignCanvasFrame('reset_layout');
    // An arranged canvas comes back with Undo (an empty one had nothing to lose).
    if (!before.length) return;
    const artifactId = meta.id;
    toast('Reset the layout of the canvas.', 'info', {
      key: `canvas-reset:${artifactId}`,
      duration: 10000,
      action: {
        label: 'Undo',
        run: () => {
          useCanvasLayouts.getState().setLayout(artifactId, { frames: before, ...(viewBefore ? { view: viewBefore } : {}) });
          if (viewBefore) setView(viewBefore);
          trackDesignCanvasFrame('undo_reset');
        },
      },
    });
  };
  /** Shift+2: zoom to the frame given (a picker's), else the active one, else the one nearest the middle. */
  const toFrame = (id?: string) => {
    const list = framesRef.current;
    let f = list.find((x) => x.id === (id ?? active));
    if (!f && list.length) {
      const mid = { x: box.w / 2, y: box.h / 2 };
      const dist = (x: CanvasFrame) => {
        const r = frameOnScreen(x, v);
        return Math.hypot(r.x + r.w / 2 - mid.x, r.y + r.h / 2 - mid.y);
      };
      f = [...list].sort((a, b) => dist(a) - dist(b))[0];
    }
    if (f) setView(zoomToFrame(f, box));
  };
  keys.current = { fit, zoomTo, step, pan, toFrame };

  // Unsaved edits are not in the frames (they show the saved version): say so, with Save.
  const designDraft = useArtifactDrafts((s) => s.design[meta.id]);
  const pending = useMemo(() => (designDraft ? splitEdits(designDraft.steps) : null), [designDraft]);
  const unsavedEdits = pending?.save.length ?? 0;
  const requests = pending?.ask.length ?? 0;
  const unsavedParts = [unsavedEdits ? plural(unsavedEdits, 'unsaved edit') : '', requests ? plural(requests, 'request') + ' for the agent' : '', codeDirty ? 'your unsaved code changes' : ''].filter(Boolean);
  const unsavedText = unsavedParts.length
    ? `Showing saved v${saved.version}. ${unsavedParts.length > 1 ? `${unsavedParts.slice(0, -1).join(', ')} and ${unsavedParts.at(-1)}` : unsavedParts[0]} ${unsavedParts.length === 1 && unsavedEdits + requests === 1 && !codeDirty ? "isn't" : "aren't"} shown here.`
    : null;
  const mod = isMac() ? '\u2318' : 'Ctrl+';

  const unsent = unsentPins(pins).length;
  const pickedFrame = picked ? frames.find((f) => f.id === picked.frame) : undefined;
  const activeFrame = active ? frames.find((f) => f.id === active) : undefined;
  const formStyle = () => {
    if (!picked || !pickedFrame) return { left: 8, top: 8 };
    const r = frameRectToScreen(picked.m.rect, shown(pickedFrame), v);
    const left = Math.max(8, Math.min(r.x, box.w - FORM_W - 8));
    const below = r.y + r.h + 6;
    const top = below + FORM_H <= box.h || r.y - FORM_H - 6 < 0 ? Math.min(below, Math.max(8, box.h - FORM_H - 8)) : r.y - FORM_H - 6;
    return { left, top: Math.max(8, top) };
  };

  const framesLive = !touch && tool !== null && !space && !panning && !dragged;
  return (
    <div className="flex-1 min-w-0 min-h-0 flex phone:flex-col turned:flex-row">
      <div className={cn('flex-1 min-w-0 min-h-0 flex flex-col gap-1.5', selecting && 'mr-3 phone:mr-0')}>
        {/* On a phone a sheet or the comment form needs this row's room. Turned, it stands at the right of the row above it (Viewer's tools, 52px). */}
        <div className={cn('flex items-center gap-2 flex-wrap phone:px-2 turned:-mt-12 turned:self-end', phone && (designOpen || picked) && 'hidden')}>
          <Button size={28} onClick={() => setAdding(true)} disabled={full} title={full ? `A canvas holds at most ${CANVAS_MAX_FRAMES} frames. Remove one first.` : 'Add a page at a size'}>
            <Icon name="plus" size={14} /> Add frame
          </Button>
          <Menu
            label={`Zoom, ${Math.round(v.zoom * 100)}%`}
            triggerClassName="h-7 px-2.5 rounded-md border border-line-3 text-[12px] text-ink-2 font-mono hover:bg-raised"
            trigger={<>{Math.round(v.zoom * 100)}%</>}
            items={[
              { id: 'in', label: 'Zoom in', icon: 'zoom-in', hint: touch ? undefined : `${mod}=`, onSelect: () => step(1) },
              { id: 'out', label: 'Zoom out', icon: 'zoom-out', hint: touch ? undefined : `${mod}-`, onSelect: () => step(-1) },
              { id: 'fit', label: 'Zoom to fit', hint: touch ? undefined : 'Shift+1', onSelect: fit },
              { id: 'frame', label: 'Zoom to frame', hint: touch ? undefined : 'Shift+2', disabled: !frames.length, onSelect: () => toFrame() },
              { id: '50', label: 'Zoom to 50%', onSelect: () => zoomTo(0.5) },
              { id: '100', label: 'Zoom to 100%', hint: touch ? undefined : 'Shift+0', onSelect: () => zoomTo(1) },
              { id: '200', label: 'Zoom to 200%', onSelect: () => zoomTo(2) },
              { id: 'reset', label: 'Reset layout', icon: 'refresh', title: 'A row per page at Desktop and Mobile, as a new canvas starts', onSelect: resetLayout },
            ]}
          />
          <span className="text-[11.5px] text-ink-3">
            {frames.length} of {CANVAS_MAX_FRAMES} frames
          </span>
        </div>
        {unsavedText && (
          <div role="status" className="phone:mx-2 flex items-center gap-2 min-h-[30px] px-2.5 py-1 rounded-md border border-warn-line bg-raised text-[12px] text-ink-2">
            <Icon name="info" size={14} className="shrink-0 text-warn" />
            <span className="min-w-0 flex-1">{unsavedText}</span>
            {onSave && (unsavedEdits > 0 || codeDirty) && (
              <Button size={28} variant="primary" onClick={onSave} disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            )}
          </div>
        )}
        <div
          ref={viewport}
          role="region"
          aria-label={`Canvas of ${meta.title}`}
          aria-roledescription="canvas"
          data-testid="design-canvas"
          tabIndex={0}
          className={cn(
            'oide-canvas relative flex-1 min-h-0 rounded-xl border overflow-hidden select-none touch-none',
            PHONE_EDGES,
            tool && pickable ? 'border-accent' : 'border-line-2',
            panning ? 'cursor-grabbing' : space ? 'cursor-grab' : undefined,
          )}
          onPointerDown={onViewportDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onAuxClick={(e) => e.button === 1 && e.preventDefault()}
        >
          <div className="absolute left-0 top-0 origin-top-left will-change-transform" style={{ transform: `translate(${v.x}px, ${v.y}px) scale(${v.zoom})` }} data-canvas-pan="">
            {frames.map((f0) => {
              const f = shown(f0);
              const on = mounted.has(f.id);
              return (
                <div
                  key={f.id}
                  data-frame-id={f.id}
                  className={cn('absolute bg-raised outline', active === f.id && tool ? 'outline-accent' : 'outline-line-3')}
                  // A frame served without the picker (inline) takes no input even with a tool on: nothing there
                  // could use it, and Ctrl+wheel must still reach the canvas.
                  style={{ left: f.x, top: f.y, width: f.width, height: frameBoxHeight(f), outlineWidth: Math.max(1, 1 / v.zoom), pointerEvents: framesLive && sources[f.id] === 'url' ? 'auto' : 'none' }}
                >
                  {on ? (
                    <PageFrame meta={meta} saved={saved} frame={f} frameRef={refOf(f.id)} onSource={sourceOf(f.id)} inline={sources[f.id] === 'inline'} />
                  ) : (
                    <PausedFrame text="Paused off screen" />
                  )}
                </div>
              );
            })}
          </div>
          {/* Labels in screen space, so they stay readable at any zoom. */}
          {frames.map((f0) => {
            const f = shown(f0);
            const r = frameOnScreen(f, v);
            if (r.x + r.w < -200 || r.x > box.w + 200 || r.y < -LABEL_H - 200 || r.y > box.h + 200) return null;
            const label = frameLabel(f);
            const menuOpen = frameMenu.open && frameMenu.target === f.id;
            // With a tool on, a tap low in the frame above is for that frame: zoomed out, the button takes the gap only.
            const menuH = tool ? Math.max(LABEL_H, Math.min(FINGER, roomAbove(r, frames.map((g) => frameOnScreen(shown(g), v)), FINGER))) : FINGER;
            return (
              <div key={f.id} role="group" aria-label={label} data-frame-label="" className="group absolute flex items-center gap-1 text-[11.5px]" style={{ left: r.x, top: r.y - LABEL_H, width: Math.max(r.w, 150), height: LABEL_H }}>
                {/* By finger the menu is the frame's one button, first, so that a narrow frame's is on the screen too. */}
                {touch && (
                  <div className="shrink-0 self-end" style={{ height: menuH }}>
                    <Menu
                      portal
                      label={`Frame options for ${label}`}
                      className="h-full"
                      triggerClassName="h-full touch:min-h-0! w-11 px-0 rounded-sm border-0 justify-center text-ink-2"
                      // On the label's line, whatever the button's height.
                      trigger={<Icon name="more" size={16} style={{ transform: `translateY(${(menuH - LABEL_H) / 2}px)` }} />}
                      items={[{ id: 'preview', label: 'Open in Preview', icon: 'eye', onSelect: () => onOpenInPreview(f.page, f.width) }, ...frameItems(f)]}
                    />
                  </div>
                )}
                <span
                  className={cn('min-w-0 truncate cursor-move px-0.5 rounded-sm', active === f.id && tool ? 'text-accent' : 'text-ink-2', menuOpen && 'bg-selected')}
                  title={touch ? label : `${label}. Drag to move; double-click to open in Preview; right-click for its actions.`}
                  onPointerDown={(e) => startFrameDrag(e, f.id)}
                  onDoubleClick={() => onOpenInPreview(f.page, f.width)}
                  {...frameMenu.bind(f.id)}
                >
                  {label}
                </span>
                {/* Without a pointer over the label they are invisible, and then take no tap either. */}
                {!touch && <span className="absolute right-0 top-0 h-full flex items-center gap-0.5 pl-1 bg-ground opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto">
                  <button type="button" aria-label={`Open ${label} in Preview`} title="Open in Preview" className="h-5 w-5 shrink-0 rounded-sm flex items-center justify-center text-ink-3 hover:text-ink hover:bg-raised" onClick={() => onOpenInPreview(f.page, f.width)}>
                    <Icon name="eye" size={12} />
                  </button>
                  <Menu
                    portal
                    align="end"
                    label={`Frame options for ${label}`}
                    triggerTitle="Size, full height, duplicate"
                    triggerClassName="h-5 w-5 shrink-0 rounded-sm flex items-center justify-center text-ink-3 hover:text-ink hover:bg-raised"
                    trigger={<Icon name="more" size={12} />}
                    items={frameItems(f)}
                  />
                  <button type="button" aria-label={`Remove ${label}`} title="Remove frame" className="h-5 w-5 shrink-0 rounded-sm flex items-center justify-center text-ink-3 hover:text-ink hover:bg-raised" onClick={() => remove(f.id)}>
                    <Icon name="close" size={12} />
                  </button>
                </span>}
              </div>
            );
          })}
          {menuFrame && frameMenu.menu(frameMenuItems(menuFrame), `Frame options for ${frameLabel(menuFrame)}`)}
          {/* The right edges: drag to any width (arrow keys too: 10px, Shift 100px). By finger: Custom width in the menu. */}
          {!space &&
            !touch &&
            !panning &&
            frames.map((f0) => {
              const f = shown(f0);
              const r = frameOnScreen(f, v);
              if (r.x + r.w < 0 || r.x + r.w > box.w || r.y + r.h < 0 || r.y > box.h) return null;
              const label = frameLabel(f);
              return (
                <div
                  key={f.id}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`Width of ${label}`}
                  aria-valuenow={f.width}
                  aria-valuemin={CUSTOM_WIDTH.min}
                  aria-valuemax={CUSTOM_WIDTH.max}
                  tabIndex={0}
                  title={`${f.width} px wide. Drag to change the width.`}
                  data-frame-edge={f.id}
                  className={cn('absolute z-10 cursor-ew-resize rounded-sm outline-none hover:bg-accent/40 focus-visible:bg-accent/60', dragged?.id === f.id && dragged.width !== undefined && 'bg-accent/60')}
                  style={{ left: r.x + r.w - EDGE_W / 2, top: Math.max(0, r.y), width: EDGE_W, height: Math.max(16, Math.min(r.y + r.h, box.h) - Math.max(0, r.y)) }}
                  onPointerDown={(e) => startWidthDrag(e, f0)}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                    e.preventDefault();
                    e.stopPropagation();
                    const d = (e.shiftKey ? 100 : 10) * (e.key === 'ArrowLeft' ? -1 : 1);
                    saveFrames(resizeFrame(frames, f.id, f.width + d));
                  }}
                />
              );
            })}
          {!frames.length && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
              <p className="m-0 phone:px-4 text-center text-[12.5px] text-ink-3">No frames. Put a page of the design here at a size, or every page at Desktop and Mobile.</p>
              <div className="flex items-center gap-2">
                <Button size={28} onClick={() => setAdding(true)}>
                  <Icon name="plus" size={14} /> Add frame
                </Button>
                <Button size={28} variant="primary" onClick={resetLayout}>
                  Add all pages
                </Button>
              </div>
            </div>
          )}
          {(space || panning || !!dragged) && <div aria-hidden="true" data-canvas-pan="" className="absolute inset-0 z-20" />}
          {picked && pickedFrame && (
            <CommentForm
              key={`${picked.frame}#${picked.m.selector}#${picked.m.rect.x},${picked.m.rect.y}`}
              where={pinWhere({ page: picked.m.page || pickedFrame.page, selector: picked.m.selector, tag: picked.m.tag })}
              quote={snippet(picked.m.text, 80)}
              style={formStyle()}
              onCancel={() => setPicked(null)}
              onAdd={(comment) => {
                const m = picked.m;
                useArtifactFeedback.getState().add(meta.id, { page: m.page || pickedFrame.page, selector: m.selector, tag: m.tag, width: pickedFrame.width, text: snippet(m.text, 300), comment });
                setPicked(null);
              }}
            />
          )}
        </div>
        <div className={cn('contents phone:flex phone:items-center phone:gap-2 phone:min-h-11 phone:px-2', phone && (designOpen || picked) && 'phone:hidden', !selecting && !(tool === 'comment' && pickable) && 'turned:hidden')}>
        <span className="phone:flex-1 phone:min-w-0 text-[11.5px] text-ink-3" aria-live="polite">
          {touch
            ? tool === 'comment' && pickable
              ? 'Tap a part of any frame to comment on it.'
              : selecting
                ? 'Tap an element in any frame to see its styles. Open in Preview to edit.'
                : `Showing saved v${saved.version}. One finger moves the canvas, two zoom.`
            : tool === 'comment' && pickable
            ? 'Click a part of any frame to comment on it. Space+drag pans. Esc stops.'
            : selecting
              ? selection
                ? 'Inspect only on the Canvas. Esc or a click on the empty canvas clears the selection; Esc again stops selecting. Hold Alt over another element to measure. Open in Preview to edit.'
                : 'Inspect only on the Canvas: click an element in any frame to see its styles, hold Alt over another to measure. Open in Preview to edit. Space+drag pans. Esc stops.'
              : `Showing saved v${saved.version}. Drag, scroll or the arrow keys pan; ${mod}scroll, pinch or ${mod}= / - zoom; Shift+1 fits, Shift+2 zooms to a frame, Shift+0 is 100%.`}
        </span>
        {phone && selecting && selection && (
          <Button size={28} onClick={() => setDesignOpen(true)}>
            Design
          </Button>
        )}
        {phone && tool === 'comment' && unsent > 0 && (
          // The Agent part has the comments and Send.
          <Button size={28} variant="primary" onClick={() => useArtifactFeedback.getState().setPanelOpen(meta.id, true)}>
            {plural(unsent, 'comment')} to send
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
          note={
            <>
              Inspect only on the Canvas.{' '}
              {activeFrame ? (
                <button type="button" className="text-link hover:underline" onClick={() => onOpenInPreview(activeFrame.page, activeFrame.width)}>
                  Open in Preview
                </button>
              ) : (
                'Open in Preview'
              )}{' '}
              to edit.
            </>
          }
        />
      )}
      <FrameWidthDialog
        frame={customFor}
        onClose={() => setCustomFor(null)}
        onWidth={(width) => {
          if (customFor) setSize(customFor, width);
          setCustomFor(null);
        }}
      />
      <AddFrameDialog
        open={adding}
        pages={pages}
        onClose={() => setAdding(false)}
        onAdd={(page, width) => {
          const next = addFrame(frames, page, width);
          setAdding(false);
          if (!next) return;
          saveFrames(next);
          // Bring the new frame into view.
          const f = next[next.length - 1]!;
          const r = frameOnScreen(f, v);
          if (r.x + r.w > box.w || r.y + r.h > box.h || r.x < 0 || r.y < 0) setView(zoomToFit(next, box));
        }}
      />
    </div>
  );
}

/**
 * A frame's page. The entry is the saved version's content; another page, when main serves no preview
 * URL (srcdoc, no scripts), is read with `artifacts.readFile` once the frame says it is inline.
 */
function PageFrame({ meta, saved, frame, frameRef, onSource, inline }: { meta: ArtifactMeta; saved: { version: number; content: string }; frame: CanvasFrame; frameRef: (el: HTMLIFrameElement | null) => void; onSource: (s: DesignSource) => void; inline: boolean }) {
  const entry = frame.page === meta.entry;
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (entry || !inline) return;
    let on = true;
    invokeOr('artifacts.readFile', { id: meta.id, path: frame.page }, null)
      .then((c) => {
        if (!on) return;
        setHtml(c?.encoding === 'utf8' ? c.data : null);
        setFailed(c?.encoding !== 'utf8');
      })
      .catch(() => on && setFailed(true));
    return () => {
      on = false;
    };
  }, [entry, inline, meta.id, frame.page, saved.version]);
  return (
    <DesignFrame
      artifactId={meta.id}
      title={frameLabel(frame)}
      html={entry ? saved.content : (html ?? '')}
      fallback={entry || html !== null ? undefined : <PausedFrame text={failed ? `Couldn't read ${frame.page}.` : 'Loading the page'} />}
      version={saved.version}
      page={entry ? undefined : frame.page}
      hostPrompts={false}
      className="w-full h-full"
      frameRef={frameRef}
      onSource={onSource}
    />
  );
}

function PausedFrame({ text }: { text: string }) {
  return <div className="absolute inset-0 flex items-center justify-center text-ink-3 text-[13px]">{text}</div>;
}

/** Add frame: a page of the design at a size (Desktop, Tablet, Mobile or a custom width). */
function AddFrameDialog({ open, pages, onClose, onAdd }: { open: boolean; pages: readonly string[]; onClose: () => void; onAdd: (page: string, width: number) => void }) {
  const [page, setPage] = useState(pages[0] ?? '');
  const [size, setSize] = useState<string>('mobile');
  const [custom, setCustom] = useState('1024');
  useEffect(() => {
    if (open) setPage((p) => (pages.includes(p) ? p : (pages[0] ?? '')));
  }, [open, pages]);
  const customWidth = Number(custom);
  const customError =
    size === 'custom' && (!Number.isInteger(customWidth) || customWidth < CUSTOM_WIDTH.min || customWidth > CUSTOM_WIDTH.max) ? `A whole number of px from ${CUSTOM_WIDTH.min} to ${CUSTOM_WIDTH.max}.` : undefined;
  const width = size === 'custom' ? customWidth : (CANVAS_SIZES.find((s) => s.value === size)?.width ?? 390);
  const add = () => {
    if (!page || customError) return;
    onAdd(page, width);
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add frame"
      description="A page of the design at a width, next to the others."
      footer={
        <>
          <Button size={32} onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={add} disabled={!page || !!customError}>
            Add frame
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Select label="Page" options={pages.map((p) => ({ value: p, label: p }))} value={page} onChange={(e) => setPage(e.target.value)} />
        <Select
          label="Size"
          options={[...CANVAS_SIZES.map((s) => ({ value: s.value, label: `${s.label} ${s.width}` })), { value: 'custom', label: 'Custom width' }]}
          value={size}
          onChange={(e) => setSize(e.target.value)}
        />
        {size === 'custom' && (
          <TextField label="Width (px)" type="number" inputMode="numeric" min={CUSTOM_WIDTH.min} max={CUSTOM_WIDTH.max} mono value={custom} onChange={(e) => setCustom(e.target.value)} error={customError} />
        )}
        <span className="text-[12px] text-ink-3">
          Adds “{page} · {size === 'custom' ? (customError ? '…' : sizeLabel(customWidth)) : sizeLabel(width)}”.
        </span>
      </form>
    </Dialog>
  );
}

/** Custom width (a frame's menu): any whole number of px within the custom bounds. */
function FrameWidthDialog({ frame, onClose, onWidth }: { frame: CanvasFrame | null; onClose: () => void; onWidth: (width: number) => void }) {
  const [value, setValue] = useState('');
  useEffect(() => {
    if (frame) setValue(String(frame.width));
  }, [frame]);
  const n = Number(value);
  const error = !Number.isInteger(n) || n < CUSTOM_WIDTH.min || n > CUSTOM_WIDTH.max ? `A whole number of px from ${CUSTOM_WIDTH.min} to ${CUSTOM_WIDTH.max}.` : undefined;
  const apply = () => {
    if (!error) onWidth(n);
  };
  return (
    <Dialog
      open={!!frame}
      onClose={onClose}
      title="Frame width"
      description={frame ? `${frame.page} at a width of your own.` : undefined}
      footer={
        <>
          <Button size={32} onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="primary" onClick={apply} disabled={!!error}>
            Set width
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <TextField label="Width (px)" type="number" inputMode="numeric" min={CUSTOM_WIDTH.min} max={CUSTOM_WIDTH.max} mono value={value} onChange={(e) => setValue(e.target.value)} error={value ? error : undefined} />
      </form>
    </Dialog>
  );
}

/** The design's pages for the Canvas: its HTML pages with the entry first; a React design has its entry only. */
export function canvasPages(entry: string, files: ReadonlyArray<{ path: string }> | null, isPage: (path: string) => boolean): string[] {
  if (/\.(?:jsx|tsx)$/i.test(entry) || !files) return [entry];
  const others = files.map((f) => f.path).filter((p) => p !== entry && isPage(p));
  return [entry, ...others.sort((a, b) => a.localeCompare(b))];
}
