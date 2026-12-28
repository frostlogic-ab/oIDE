/**
 * The design Canvas (screen-artifacts.md › Canvas): every page of a design at each chosen size, side by
 * side as frames on a pannable, zoomable surface. Pure layout and geometry here; Canvas.tsx draws it.
 *
 * Two coordinate spaces:
 * - canvas: where frames sit, in CSS px of the pages they show (a Desktop frame is 1440 wide);
 * - screen: px inside the canvas viewport element. `screen = canvas × zoom + (view.x, view.y)`.
 * A frame's own page coordinates (what the picker in its iframe reports) are canvas coordinates
 * relative to the frame's top-left corner.
 */
import { create } from 'zustand';

/** At most this many frames on one canvas (each is a live page). */
export const CANVAS_MAX_FRAMES = 12;
/** Space between frames when they are laid out, in canvas px. */
export const CANVAS_GAP = 160;
export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 4;
/** Zoom to fit leaves this much room around the frames, in screen px (the labels sit above frames). */
export const FIT_PADDING = 48;
/** Frames this far (screen px) outside the viewport stay loaded, so a small pan does not reload them. */
export const MOUNT_MARGIN = 400;

/** The frame sizes of the preview-sizes card (Preview › Size), with a device height each. */
export const CANVAS_SIZES = [
  { value: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  { value: 'tablet', label: 'Tablet', width: 768, height: 1024 },
  { value: 'mobile', label: 'Mobile', width: 390, height: 844 },
] as const;
export type CanvasSizeName = (typeof CANVAS_SIZES)[number]['value'];
/** A custom frame width is kept within these bounds (CSS px). */
export const CUSTOM_WIDTH = { min: 240, max: 2560 } as const;
/** A Full height frame is kept within these bounds (CSS px of the page). */
export const FULL_HEIGHT = { min: 200, max: 20000 } as const;
/** The sizes a new canvas starts with. */
export const DEFAULT_CANVAS_WIDTHS: readonly number[] = [1440, 390];

export interface CanvasFrame {
  id: string;
  /** The design's page (a file path; the React page is the entry). */
  page: string;
  /** CSS width the page is laid out at. */
  width: number;
  /** Top-left corner on the canvas. */
  x: number;
  y: number;
  /** Full height: the frame is as tall as its page (`pageHeight`), not its device. */
  full?: boolean;
  /**
   * The page's height measured at this width with the frame at its device height (CSS px), for Full
   * height; `pageVersion` is the saved version it was measured on (another version forgets it).
   */
  pageHeight?: number;
  pageVersion?: number;
}

/** Pan and zoom: a canvas point p is drawn at `p × zoom + (x, y)` in the viewport. */
export interface CanvasView {
  zoom: number;
  x: number;
  y: number;
}

export interface CanvasLayout {
  frames: CanvasFrame[];
  view?: CanvasView;
}

export interface Point {
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** The named size of a width ("Desktop"), else "<width> px". */
export function sizeLabel(width: number): string {
  return CANVAS_SIZES.find((s) => s.width === width)?.label ?? `${width} px`;
}

/** A frame's height: its device's, or for a custom width the nearest device class's. */
export function frameHeight(width: number): number {
  const named = CANVAS_SIZES.find((s) => s.width === width);
  if (named) return named.height;
  return width >= 1024 ? 900 : width >= 600 ? 1024 : 844;
}

/** "index.html · Mobile" */
export function frameLabel(f: Pick<CanvasFrame, 'page' | 'width'>): string {
  return `${f.page} · ${sizeLabel(f.width)}`;
}

/** A frame's height on the canvas: its page's when Full height is on and measured, else its device's. */
export function frameBoxHeight(f: Pick<CanvasFrame, 'width' | 'full' | 'pageHeight'>): number {
  if (f.full && f.pageHeight) return Math.round(Math.min(FULL_HEIGHT.max, Math.max(FULL_HEIGHT.min, f.pageHeight)));
  return frameHeight(f.width);
}

export function frameRect(f: CanvasFrame): Rect {
  return { x: f.x, y: f.y, w: f.width, h: frameBoxHeight(f) };
}

let seq = 0;
function frameId(): string {
  return `f${Date.now().toString(36)}${(++seq).toString(36)}`;
}

/**
 * A new canvas: a row per page, a column per size (Desktop then Mobile), at most 12 frames (the first
 * pages first). Pages are listed in the order given (the entry first).
 */
export function defaultLayout(pages: readonly string[], widths: readonly number[] = DEFAULT_CANVAS_WIDTHS): CanvasFrame[] {
  const frames: CanvasFrame[] = [];
  const rowH = Math.max(...widths.map(frameHeight)) + CANVAS_GAP;
  pages.forEach((page, row) => {
    let x = 0;
    for (const width of widths) {
      if (frames.length >= CANVAS_MAX_FRAMES) return;
      frames.push({ id: frameId(), page, width, x, y: row * rowH });
      x += width + CANVAS_GAP;
    }
  });
  return frames;
}

/** Add a frame to the right of the others (top-aligned); null when the canvas is full. */
export function addFrame(frames: readonly CanvasFrame[], page: string, width: number): CanvasFrame[] | null {
  if (frames.length >= CANVAS_MAX_FRAMES) return null;
  const b = canvasBounds(frames);
  const x = b ? b.x + b.w + CANVAS_GAP : 0;
  const y = b ? b.y : 0;
  return [...frames, { id: frameId(), page, width: Math.round(width), x, y }];
}

/** A copy of a frame, to the right of every frame on its row (top-aligned); null when the canvas is full or it is gone. */
export function duplicateFrame(frames: readonly CanvasFrame[], id: string): { frames: CanvasFrame[]; copy: CanvasFrame } | null {
  const f = frames.find((x) => x.id === id);
  if (!f || frames.length >= CANVAS_MAX_FRAMES) return null;
  // The frames that overlap its row; the copy goes after the rightmost of them.
  const row = frames.filter((x) => x.y < f.y + frameBoxHeight(f) && x.y + frameBoxHeight(x) > f.y);
  const right = Math.max(...row.map((x) => x.x + x.width));
  const copy: CanvasFrame = { ...f, id: frameId(), x: right + CANVAS_GAP };
  return { frames: [...frames, copy], copy };
}

/** A frame at another width (kept within the custom bounds); its page is measured again at that width. */
export function resizeFrame(frames: readonly CanvasFrame[], id: string, width: number): CanvasFrame[] {
  const w = clampWidth(width);
  return frames.map((f) => {
    if (f.id !== id || f.width === w) return f;
    return { ...withoutHeight(f), width: w };
  });
}

export function clampWidth(width: number): number {
  return Math.round(Math.min(CUSTOM_WIDTH.max, Math.max(CUSTOM_WIDTH.min, width)));
}

/** Full height on or off for a frame. */
export function setFullHeight(frames: readonly CanvasFrame[], id: string, full: boolean): CanvasFrame[] {
  return frames.map((f) => {
    if (f.id !== id || !!f.full === full) return f;
    if (full) return { ...f, full: true };
    const { full: _off, ...rest } = f;
    return rest;
  });
}

/** A frame without its measured page height (a new width or version measures it again). */
export function withoutHeight(f: CanvasFrame): CanvasFrame {
  const { pageHeight: _h, pageVersion: _v, ...rest } = f;
  return rest;
}

/** The viewport heights a measurement may be made at and still count as the device's (px of rounding). */
const DEVICE_SLACK = 2;

/**
 * The page's height as its frame measured it, kept only when the frame was at its device height then
 * (`vh`): measured inside a Full height frame, content sized by the viewport (100vh) would grow with
 * the frame and feed back on itself. The same array when nothing changed (so nothing is written).
 */
export function withPageHeight(frames: CanvasFrame[], id: string, h: number, vh: number, version: number): CanvasFrame[] {
  const f = frames.find((x) => x.id === id);
  const v = Math.round(Math.min(1_000_000, Math.max(0, h)));
  if (!f || !v || Math.abs(vh - frameHeight(f.width)) > DEVICE_SLACK) return frames;
  if (f.pageHeight !== undefined && Math.abs(f.pageHeight - v) < 1 && f.pageVersion === version) return frames;
  return frames.map((x) => (x.id === id ? { ...x, pageHeight: v, pageVersion: version } : x));
}

/**
 * What a Full height frame does with its page's height reports during one page load. Kept by the
 * Canvas per frame; a new page load starts afresh.
 * - `recheck`: the height stored when a report disagreed with it and the frame was put back at its
 *   device height to measure again;
 * - `settled`: a stored height the device-height check confirmed, so a disagreeing report made inside
 *   the tall frame is the page's viewport-sized content (100vh) growing with the frame, not a change;
 * - `rechecks`: how many times this load (at most `MAX_RECHECKS`, so a page whose height never rests
 *   cannot keep the frame flickering).
 */
export interface HeightState {
  recheck?: number;
  settled?: number;
  rechecks: number;
}
export const MAX_RECHECKS = 5;
/**
 * A disagreeing report waits this long (ms) before the frame measures again; a report that agrees with
 * the stored height meanwhile calls it off. A page reports at once on load, before a React design has
 * rendered or its images have come in: that passing height must not shrink a frame reopened at its full height.
 */
export const RECHECK_DELAY = 800;

/**
 * A height report `{ h, vh }` from a frame's page: `store` it (measured at the device height), `ignore`
 * it, or `recheck` (the frame shows its page at full height and the page now measures otherwise, after
 * an image, a font or a React render: drop the stored height, so the frame goes back to its device
 * height and measures again). A first measurement made before the page finished loading is so
 * corrected, and 100vh content cannot feed back: its disagreement is confirmed once and then settled.
 */
export function judgeHeight(f: CanvasFrame, h: number, vh: number, st: HeightState): { action: 'store' | 'ignore' | 'recheck'; state: HeightState } {
  if (Math.abs(vh - frameHeight(f.width)) <= DEVICE_SLACK) {
    const { recheck, ...rest } = st;
    const confirmed = recheck !== undefined && Math.abs(recheck - h) <= DEVICE_SLACK;
    return { action: 'store', state: confirmed ? { ...rest, settled: Math.round(h) } : rest };
  }
  if (!f.full || f.pageHeight === undefined || Math.abs(h - f.pageHeight) <= DEVICE_SLACK) return { action: 'ignore', state: st };
  if (st.settled === f.pageHeight || st.rechecks >= MAX_RECHECKS) return { action: 'ignore', state: st };
  return { action: 'recheck', state: { ...st, recheck: f.pageHeight, rechecks: st.rechecks + 1 } };
}

/** Forget the heights measured on another saved version than the one shown; the same array when none. */
export function forgetStaleHeights(frames: CanvasFrame[], version: number): CanvasFrame[] {
  if (!frames.some((f) => f.pageHeight !== undefined && f.pageVersion !== version)) return frames;
  return frames.map((f) => (f.pageHeight !== undefined && f.pageVersion !== version ? withoutHeight(f) : f));
}

/** A removed frame put back where it was in the list (the canvas may have filled up meanwhile: null). */
export function restoreFrame(frames: readonly CanvasFrame[], frame: CanvasFrame, index: number): CanvasFrame[] | null {
  if (frames.length >= CANVAS_MAX_FRAMES || frames.some((f) => f.id === frame.id)) return null;
  const at = Math.max(0, Math.min(frames.length, index));
  return [...frames.slice(0, at), frame, ...frames.slice(at)];
}

/** The box around every frame, in canvas px; null with no frames. */
export function canvasBounds(frames: readonly CanvasFrame[]): Rect | null {
  if (!frames.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const f of frames) {
    const r = frameRect(f);
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Zoom to fit (Shift+1): the largest zoom (never above 100%) at which every frame fits the viewport
 * with `FIT_PADDING` around, centred.
 */
export function zoomToFit(frames: readonly CanvasFrame[], viewport: { w: number; h: number }): CanvasView {
  const b = canvasBounds(frames);
  if (!b || viewport.w <= 0 || viewport.h <= 0) return { zoom: 1, x: FIT_PADDING, y: FIT_PADDING };
  const zoom = clampZoom(Math.min(1, (viewport.w - 2 * FIT_PADDING) / b.w, (viewport.h - 2 * FIT_PADDING) / b.h));
  return { zoom, x: (viewport.w - b.w * zoom) / 2 - b.x * zoom, y: (viewport.h - b.h * zoom) / 2 - b.y * zoom };
}

/** A new zoom that keeps the canvas point under `at` (screen px) where it is. */
export function zoomAround(view: CanvasView, zoom: number, at: Point): CanvasView {
  const z = clampZoom(zoom);
  const c = screenToCanvas(at, view);
  return { zoom: z, x: at.x - c.x * z, y: at.y - c.y * z };
}

/**
 * Two fingers that were at `from` when the gesture began and are at `to` now (viewport points): the zoom follows the
 * distance between them, and the canvas point that was in their middle stays in their middle.
 */
export function pinchView(view: CanvasView, from: readonly [Point, Point], to: readonly [Point, Point]): CanvasView {
  const middle = ([a, b]: readonly [Point, Point]): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const apart = ([a, b]: readonly [Point, Point]) => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  const zoom = clampZoom((view.zoom * apart(to)) / apart(from));
  const c = screenToCanvas(middle(from), view);
  const at = middle(to);
  return { zoom, x: at.x - c.x * zoom, y: at.y - c.y * zoom };
}

/** The view moved just enough that `r` (a rect on the screen) lies in the viewport; what is larger shows its top left. */
export function revealRect(view: CanvasView, r: Rect, viewport: { w: number; h: number }, margin = 12): CanvasView {
  const shift = (at: number, size: number, room: number) => {
    if (at >= margin && at + size <= room - margin) return 0;
    return at < margin || size > room - 2 * margin ? margin - at : room - margin - (at + size);
  };
  const dx = shift(r.x, r.w, viewport.w);
  const dy = shift(r.y, r.h, viewport.h);
  return dx || dy ? { ...view, x: view.x + dx, y: view.y + dy } : view;
}

/** Zoom to one frame (Shift+2): it fills the viewport with `FIT_PADDING` around, up to 100%. */
export function zoomToFrame(f: CanvasFrame, viewport: { w: number; h: number }): CanvasView {
  return zoomToFit([f], viewport);
}

/**
 * A wheel turn at a viewport point: with `zoom` (Ctrl/Cmd, or a trackpad pinch) it zooms around the
 * point, else it pans (Shift turns a vertical turn sideways). `deltaMode` 1 is lines (16 px each).
 */
export function wheelView(view: CanvasView, at: Point, w: { deltaX: number; deltaY: number; deltaMode: number; zoom: boolean; shift: boolean }): CanvasView {
  if (w.zoom) {
    const d = Math.max(-50, Math.min(50, w.deltaMode === 1 ? w.deltaY * 16 : w.deltaY));
    return zoomAround(view, view.zoom * Math.pow(2, -d / 100), at);
  }
  const dx = w.shift && !w.deltaX ? w.deltaY : w.deltaX;
  const dy = w.shift && !w.deltaX ? 0 : w.deltaY;
  return { ...view, x: view.x - dx, y: view.y - dy };
}

/** The steps of the zoom % menu and of Zoom in / out. */
export const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4] as const;
export function nextZoomStep(zoom: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > zoom + 1e-6) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((s) => s < zoom - 1e-6) ?? MIN_ZOOM;
}

export function screenToCanvas(p: Point, view: CanvasView): Point {
  return { x: (p.x - view.x) / view.zoom, y: (p.y - view.y) / view.zoom };
}

export function canvasToScreen(p: Point, view: CanvasView): Point {
  return { x: p.x * view.zoom + view.x, y: p.y * view.zoom + view.y };
}

/** A frame's box in the viewport (screen px). */
export function frameOnScreen(f: CanvasFrame, view: CanvasView): Rect {
  const r = frameRect(f);
  const p = canvasToScreen(r, view);
  return { x: p.x, y: p.y, w: r.w * view.zoom, h: r.h * view.zoom };
}

/** The empty height above `r` over `width` px from its left edge, up to the lowest of the other frames there (screen px). */
export function roomAbove(r: Rect, others: readonly Rect[], width: number): number {
  return Math.min(Infinity, ...others.filter((o) => o.y < r.y && o.x < r.x + width && o.x + o.w > r.x).map((o) => Math.max(0, r.y - (o.y + o.h))));
}

/** A viewport point in the frame's own page coordinates (what its picker sees as clientX / clientY). */
export function screenToFrame(p: Point, f: CanvasFrame, view: CanvasView): Point {
  const c = screenToCanvas(p, view);
  return { x: c.x - f.x, y: c.y - f.y };
}

/** A rect the frame's picker reported (page coordinates) in the viewport (screen px). */
export function frameRectToScreen(r: Rect, f: CanvasFrame, view: CanvasView): Rect {
  const p = canvasToScreen({ x: f.x + r.x, y: f.y + r.y }, view);
  return { x: p.x, y: p.y, w: r.w * view.zoom, h: r.h * view.zoom };
}

/** The topmost frame under a viewport point (the last drawn wins), or undefined. */
export function frameAt(p: Point, frames: readonly CanvasFrame[], view: CanvasView): CanvasFrame | undefined {
  for (let i = frames.length - 1; i >= 0; i--) {
    const r = frameOnScreen(frames[i]!, view);
    if (p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h) return frames[i];
  }
  return undefined;
}

/**
 * Which frames run their page: those on screen or within `margin` px of it. The others are unloaded
 * (paused), so twelve frames never run twelve pages at once while most are off screen.
 */
export function visibleFrameIds(frames: readonly CanvasFrame[], view: CanvasView, viewport: { w: number; h: number }, margin = MOUNT_MARGIN): Set<string> {
  const out = new Set<string>();
  for (const f of frames) {
    const r = frameOnScreen(f, view);
    if (r.x + r.w >= -margin && r.x <= viewport.w + margin && r.y + r.h >= -margin && r.y <= viewport.h + margin) out.add(f.id);
  }
  return out;
}

/**
 * Keep the frames whose page still exists. A canvas whose pages all went starts over from the default
 * layout; one the user emptied stays empty.
 */
export function reconcileFrames(frames: readonly CanvasFrame[], pages: readonly string[]): CanvasFrame[] {
  if (!frames.length) return frames as CanvasFrame[];
  const kept = frames.filter((f) => pages.includes(f.page));
  // The same array when nothing went, so a stored layout is not written back again.
  if (kept.length === frames.length && kept.length) return frames as CanvasFrame[];
  return kept.length ? kept : defaultLayout(pages);
}

/* ------------------------------------------------------------------ layout per artifact */

/**
 * The layout of each design's Canvas: a view preference on this computer, never in the design's files
 * (like collapsed board columns). localStorage keyed by artifact id, so it survives reopening the
 * design and restarting oIDE; agents and versions never see it.
 */
export const CANVAS_LAYOUT_KEY = 'oide.design.canvas';
/** Designs remembered at most (the one changed longest ago goes first). */
const MAX_LAYOUTS = 100;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A stored layout, checked field by field (localStorage is not trusted to hold what was written). */
export function parseCanvasLayout(raw: unknown): CanvasLayout | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { frames, view } = raw as { frames?: unknown; view?: unknown };
  if (!Array.isArray(frames) || frames.length > CANVAS_MAX_FRAMES) return undefined;
  const out: CanvasFrame[] = [];
  for (const f of frames as unknown[]) {
    const { id, page, width, x, y, full, pageHeight, pageVersion } = (f ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || !id || id.length > 64 || typeof page !== 'string' || !page || page.length > 500) return undefined;
    if (!num(width) || !Number.isInteger(width) || width < CUSTOM_WIDTH.min || width > CUSTOM_WIDTH.max || !num(x) || !num(y)) return undefined;
    const ph = num(pageHeight) && pageHeight > 0 && pageHeight <= 1_000_000 ? Math.round(pageHeight) : undefined;
    const pv = num(pageVersion) && Number.isInteger(pageVersion) && pageVersion >= 0 ? pageVersion : undefined;
    out.push({ id, page, width, x, y, ...(full === true ? { full: true } : {}), ...(ph && pv !== undefined ? { pageHeight: ph, pageVersion: pv } : {}) });
  }
  const v = (view ?? undefined) as Record<string, unknown> | undefined;
  const okView = v && num(v.zoom) && v.zoom >= MIN_ZOOM && v.zoom <= MAX_ZOOM && num(v.x) && num(v.y);
  return { frames: out, ...(okView ? { view: { zoom: v.zoom as number, x: v.x as number, y: v.y as number } } : {}) };
}

export function readCanvasLayouts(): Record<string, CanvasLayout> {
  try {
    const v: unknown = JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem(CANVAS_LAYOUT_KEY)) || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, CanvasLayout> = {};
    for (const [id, raw] of Object.entries(v)) {
      const layout = parseCanvasLayout(raw);
      if (layout) out[id] = layout;
    }
    return out;
  } catch {
    return {};
  }
}

export const useCanvasLayouts = create<{
  byArtifact: Record<string, CanvasLayout>;
  setLayout(artifactId: string, layout: CanvasLayout): void;
}>((set) => ({
  byArtifact: readCanvasLayouts(),
  setLayout: (artifactId, layout) =>
    set((s) => {
      const byArtifact = { ...s.byArtifact };
      delete byArtifact[artifactId];
      byArtifact[artifactId] = layout;
      const keys = Object.keys(byArtifact);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_LAYOUTS))) delete byArtifact[k];
      try {
        localStorage.setItem(CANVAS_LAYOUT_KEY, JSON.stringify(byArtifact));
      } catch {
        // Storage full or unavailable: the layout still holds for this session.
      }
      return { byArtifact };
    }),
}));
