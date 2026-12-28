import { describe, expect, it } from 'vitest';
import {
  CANVAS_MAX_FRAMES,
  FIT_PADDING,
  FULL_HEIGHT,
  addFrame,
  duplicateFrame,
  forgetStaleHeights,
  judgeHeight,
  MAX_RECHECKS,
  frameBoxHeight,
  resizeFrame,
  revealRect,
  roomAbove,
  restoreFrame,
  setFullHeight,
  wheelView,
  withPageHeight,
  zoomToFrame,
  canvasBounds,
  defaultLayout,
  frameAt,
  frameLabel,
  frameOnScreen,
  frameRectToScreen,
  nextZoomStep,
  parseCanvasLayout,
  pinchView,
  reconcileFrames,
  screenToFrame,
  visibleFrameIds,
  zoomAround,
  zoomToFit,
  type CanvasFrame,
  type Rect,
} from './canvasModel';

const inside = (p: { x: number; y: number }, r: Rect) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

describe('design canvas layout', () => {
  it('lays out a frame per page and size: a row per page, Desktop then Mobile', () => {
    const frames = defaultLayout(['index.html', 'about.html', 'contact.html']);
    expect(frames.map(frameLabel)).toEqual([
      'index.html · Desktop',
      'index.html · Mobile',
      'about.html · Desktop',
      'about.html · Mobile',
      'contact.html · Desktop',
      'contact.html · Mobile',
    ]);
    // Same row, side by side; the next page below.
    expect(frames[1]!.y).toBe(frames[0]!.y);
    expect(frames[1]!.x).toBeGreaterThan(frames[0]!.x + frames[0]!.width);
    expect(frames[2]!.y).toBeGreaterThan(frames[0]!.y + 900);
    expect(frameLabel({ page: 'p.html', width: 1024 })).toBe('p.html · 1024 px');
  });

  it('holds at most 12 frames', () => {
    const frames = defaultLayout(Array.from({ length: 9 }, (_, i) => `p${i}.html`));
    expect(frames).toHaveLength(CANVAS_MAX_FRAMES);
    expect(addFrame(frames, 'p0.html', 768)).toBeNull();
    const more = addFrame(frames.slice(0, 2), 'p0.html', 768)!;
    expect(more).toHaveLength(3);
    // Added to the right of the others, top-aligned.
    const b = canvasBounds(frames.slice(0, 2))!;
    expect(more[2]!.x).toBeGreaterThan(b.x + b.w);
    expect(more[2]!.y).toBe(b.y);
  });

  it('zoom to fit computes a scale at which every frame fits the viewport, centred, never above 100%', () => {
    const frames = defaultLayout(['index.html', 'about.html', 'contact.html']);
    const viewport = { w: 1200, h: 800 };
    const view = zoomToFit(frames, viewport);
    for (const f of frames) {
      const r = frameOnScreen(f, view);
      expect(r.x).toBeGreaterThanOrEqual(FIT_PADDING - 0.01);
      expect(r.y).toBeGreaterThanOrEqual(FIT_PADDING - 0.01);
      expect(r.x + r.w).toBeLessThanOrEqual(viewport.w - FIT_PADDING + 0.01);
      expect(r.y + r.h).toBeLessThanOrEqual(viewport.h - FIT_PADDING + 0.01);
    }
    // Tight on one axis.
    const b = canvasBounds(frames)!;
    expect(Math.min((viewport.w - 2 * FIT_PADDING) / b.w, (viewport.h - 2 * FIT_PADDING) / b.h)).toBeCloseTo(view.zoom);
    // A small frame in a big viewport stays at 100%.
    expect(zoomToFit([{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0 }], { w: 3000, h: 2000 }).zoom).toBe(1);
  });

  it('only the frames on screen (or within the margin) are mounted', () => {
    const frames: CanvasFrame[] = [
      { id: 'near', page: 'index.html', width: 390, x: 0, y: 0 },
      { id: 'edge', page: 'index.html', width: 390, x: 1300, y: 0 },
      { id: 'far', page: 'index.html', width: 390, x: 20000, y: 0 },
    ];
    const ids = visibleFrameIds(frames, { zoom: 1, x: 0, y: 0 }, { w: 1200, h: 800 }, 200);
    expect([...ids].sort()).toEqual(['edge', 'near']);
    // Zoomed out far enough, every frame is on screen.
    expect(visibleFrameIds(frames, { zoom: 0.05, x: 0, y: 0 }, { w: 1200, h: 800 }, 0).size).toBe(3);
  });

  it('a pick in a frame at 50% zoom lands on the clicked element', () => {
    const frame: CanvasFrame = { id: 'm', page: 'index.html', width: 390, x: 1600, y: 200 };
    const view = { zoom: 0.5, x: -300, y: 40 };
    // An element of the page at (40, 120), 200 × 48 in the frame's own CSS px (what its picker reports).
    const button: Rect = { x: 40, y: 120, w: 200, h: 48 };
    const onScreen = frameRectToScreen(button, frame, view);
    expect(onScreen).toEqual({ x: -300 + (1600 + 40) * 0.5, y: 40 + (200 + 120) * 0.5, w: 100, h: 24 });
    // A click in the middle of the element on screen is, in the frame, inside the element.
    const click = { x: onScreen.x + onScreen.w / 2, y: onScreen.y + onScreen.h / 2 };
    expect(frameAt(click, [frame], view)?.id).toBe('m');
    const inFrame = screenToFrame(click, frame, view);
    expect(inside(inFrame, button)).toBe(true);
    expect(inFrame).toEqual({ x: 140, y: 144 });
    // And outside the frame there is none.
    expect(frameAt({ x: 0, y: 0 }, [frame], view)).toBeUndefined();
  });

  it('zooms around the pointer and steps through the zoom menu', () => {
    const view = { zoom: 1, x: 10, y: 20 };
    const at = { x: 400, y: 300 };
    const z = zoomAround(view, 2, at);
    expect(z.zoom).toBe(2);
    expect(screenToFrame(at, { id: 'x', page: 'p', width: 390, x: 0, y: 0 }, z)).toEqual(screenToFrame(at, { id: 'x', page: 'p', width: 390, x: 0, y: 0 }, view));
    expect(nextZoomStep(1, 1)).toBe(1.5);
    expect(nextZoomStep(1, -1)).toBe(0.75);
    expect(nextZoomStep(0.6, -1)).toBe(0.5);
  });

  it('keeps the frames whose page still exists', () => {
    const frames = defaultLayout(['index.html', 'about.html']);
    expect(reconcileFrames(frames, ['index.html', 'about.html'])).toBe(frames);
    expect(reconcileFrames(frames, ['index.html']).map((f) => f.page)).toEqual(['index.html', 'index.html']);
    expect(reconcileFrames(frames, ['home.html']).map(frameLabel)).toEqual(['home.html · Desktop', 'home.html · Mobile']);
    expect(reconcileFrames([], ['index.html'])).toEqual([]);
  });

  it('parses a stored layout and refuses a malformed one', () => {
    const ok = { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0 }], view: { zoom: 0.5, x: 1, y: 2 } };
    expect(parseCanvasLayout(ok)).toEqual(ok);
    expect(parseCanvasLayout({ frames: [{ id: 'a', page: 'index.html', width: 10, x: 0, y: 0 }] })).toBeUndefined();
    expect(parseCanvasLayout({ frames: 'x' })).toBeUndefined();
    expect(parseCanvasLayout({ frames: [], view: { zoom: 99, x: 0, y: 0 } })).toEqual({ frames: [] });
  });

  it('parses Full height and the measured page height, dropping junk', () => {
    const f = { id: 'a', page: 'index.html', width: 390, x: 0, y: 0 };
    expect(parseCanvasLayout({ frames: [{ ...f, full: true, pageHeight: 2400, pageVersion: 3 }] })).toEqual({ frames: [{ ...f, full: true, pageHeight: 2400, pageVersion: 3 }] });
    expect(parseCanvasLayout({ frames: [{ ...f, full: 'yes', pageHeight: -4, pageVersion: 3 }] })).toEqual({ frames: [f] });
    // A height without the version it was measured on is not kept.
    expect(parseCanvasLayout({ frames: [{ ...f, pageHeight: 2400 }] })).toEqual({ frames: [f] });
  });

  it('Full height: the frame is as tall as its page once measured, within bounds; off it is the device height', () => {
    const f: CanvasFrame = { id: 'a', page: 'index.html', width: 390, x: 0, y: 0 };
    expect(frameBoxHeight(f)).toBe(844);
    expect(frameBoxHeight({ ...f, full: true })).toBe(844);
    expect(frameBoxHeight({ ...f, full: true, pageHeight: 3000 })).toBe(3000);
    expect(frameBoxHeight({ ...f, full: true, pageHeight: 50 })).toBe(FULL_HEIGHT.min);
    expect(frameBoxHeight({ ...f, full: true, pageHeight: 999_999 })).toBe(FULL_HEIGHT.max);
    expect(frameBoxHeight({ ...f, pageHeight: 3000 })).toBe(844);
    const on = setFullHeight([f], 'a', true);
    expect(on[0]!.full).toBe(true);
    expect(setFullHeight(on, 'a', false)[0]).toEqual(f);
    // A measurement that did not change keeps the same array (nothing is written).
    const measured = withPageHeight([f], 'a', 1200.4, 844, 3);
    expect(measured[0]).toMatchObject({ pageHeight: 1200, pageVersion: 3 });
    expect(withPageHeight(measured, 'a', 1200, 844, 3)).toBe(measured);
    expect(withPageHeight(measured, 'zz', 5, 844, 3)).toBe(measured);
  });

  it('keeps only a height measured at the device height, so 100vh content cannot feed back through a Full height frame', () => {
    // <header style="height:100vh"> + <main style="height:1200px">: 844 + 1200 at the Mobile height.
    const f: CanvasFrame = { id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true };
    const first = withPageHeight([f], 'a', 2044, 844, 1);
    expect(frameBoxHeight(first[0]!)).toBe(2044);
    // The frame is now 2044 tall: the page measures 2044 + 1200 there, which is not kept.
    expect(withPageHeight(first, 'a', 3244, 2044, 1)).toBe(first);
    // A custom width's device height is its class's (1024 for 1000 px).
    const custom: CanvasFrame = { ...f, width: 1000 };
    expect(withPageHeight([custom], 'a', 1500, 1024, 1)[0]!.pageHeight).toBe(1500);
    expect(withPageHeight([custom], 'a', 1500, 900, 1)[0]!.pageHeight).toBeUndefined();
  });

  it('forgets heights measured on another version', () => {
    const frames: CanvasFrame[] = [
      { id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true, pageHeight: 2000, pageVersion: 2 },
      { id: 'b', page: 'index.html', width: 390, x: 600, y: 0, pageHeight: 1500, pageVersion: 3 },
    ];
    expect(forgetStaleHeights(frames, 2)).toEqual([frames[0], { id: 'b', page: 'index.html', width: 390, x: 600, y: 0 }]);
    const fresh = forgetStaleHeights(frames, 3);
    expect(fresh[0]).toEqual({ id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true });
    const none = [{ id: 'c', page: 'index.html', width: 390, x: 0, y: 0 }];
    expect(forgetStaleHeights(none, 9)).toBe(none);
  });

  it('resizes a frame within the custom bounds and forgets the height measured at the old width', () => {
    const f: CanvasFrame = { id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true, pageHeight: 3000, pageVersion: 1 };
    expect(resizeFrame([f], 'a', 768)).toEqual([{ id: 'a', page: 'index.html', width: 768, x: 0, y: 0, full: true }]);
    expect(resizeFrame([f], 'a', 5)[0]!.width).toBe(240);
    expect(resizeFrame([f], 'a', 99999)[0]!.width).toBe(2560);
    const same = [f];
    expect(resizeFrame(same, 'a', 390)[0]).toBe(f);
  });

  it('duplicates a frame to the right of its row, and not past the limit', () => {
    const frames: CanvasFrame[] = [
      { id: 'a', page: 'index.html', width: 1440, x: 0, y: 0 },
      { id: 'b', page: 'index.html', width: 390, x: 1600, y: 0 },
      { id: 'c', page: 'about.html', width: 390, x: 5000, y: 3000 },
    ];
    const d = duplicateFrame(frames, 'a')!;
    expect(d.frames).toHaveLength(4);
    expect(d.copy).toMatchObject({ page: 'index.html', width: 1440, y: 0, x: 1600 + 390 + 160 });
    expect(d.copy.id).not.toBe('a');
    expect(duplicateFrame(frames, 'nope')).toBeNull();
    const fullCanvas = Array.from({ length: CANVAS_MAX_FRAMES }, (_, i) => ({ id: `f${i}`, page: 'index.html', width: 390, x: i * 600, y: 0 }));
    expect(duplicateFrame(fullCanvas, 'f0')).toBeNull();
  });

  it('puts a removed frame back where it was, unless the canvas filled up or it is already there', () => {
    const frames = defaultLayout(['index.html', 'about.html']);
    const gone = frames[1]!;
    const rest = frames.filter((f) => f !== gone);
    expect(restoreFrame(rest, gone, 1)).toEqual(frames);
    expect(restoreFrame(frames, gone, 1)).toBeNull();
    expect(restoreFrame([], gone, 5)).toEqual([gone]);
    const fullCanvas = Array.from({ length: CANVAS_MAX_FRAMES }, (_, i) => ({ id: `f${i}`, page: 'index.html', width: 390, x: i * 600, y: 0 }));
    expect(restoreFrame(fullCanvas, gone, 0)).toBeNull();
  });

  it('a wheel turn pans, Shift turns it sideways, Ctrl zooms around the pointer; zoom to frame fits one frame', () => {
    const v = { zoom: 1, x: 0, y: 0 };
    expect(wheelView(v, { x: 0, y: 0 }, { deltaX: 0, deltaY: 30, deltaMode: 0, zoom: false, shift: false })).toEqual({ zoom: 1, x: 0, y: -30 });
    expect(wheelView(v, { x: 0, y: 0 }, { deltaX: 0, deltaY: 30, deltaMode: 0, zoom: false, shift: true })).toEqual({ zoom: 1, x: -30, y: 0 });
    const z = wheelView(v, { x: 100, y: 100 }, { deltaX: 0, deltaY: -100, deltaMode: 0, zoom: true, shift: false });
    // Clamped to 50 per turn: ×√2, around the pointer.
    expect(z.zoom).toBeCloseTo(Math.SQRT2);
    expect(z.x).toBeCloseTo(100 - 100 * Math.SQRT2);
    const f: CanvasFrame = { id: 'a', page: 'index.html', width: 390, x: 1000, y: 500 };
    const view = zoomToFrame(f, { w: 1200, h: 800 });
    const r = frameOnScreen(f, view);
    expect(r.y).toBeCloseTo(FIT_PADDING);
    expect(r.x + r.w / 2).toBeCloseTo(600);
  });

  it('judges height reports: store at the device height, recheck a Full height frame that no longer fits, settle a confirmed one', () => {
    const f: CanvasFrame = { id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true, pageHeight: 2044, pageVersion: 1 };
    const none = { rechecks: 0 };
    expect(judgeHeight(f, 2044, 844, none).action).toBe('store');
    // Agrees with what is shown: nothing to do.
    expect(judgeHeight(f, 2045, 2044, none).action).toBe('ignore');
    // Disagrees: measure again, remembering what was stored.
    const r = judgeHeight(f, 3244, 2044, none);
    expect(r).toEqual({ action: 'recheck', state: { recheck: 2044, rechecks: 1 } });
    // The device-height check gives the same: settled; the same disagreement is then ignored.
    const s1 = judgeHeight({ ...f, pageHeight: undefined }, 2044, 844, r.state);
    expect(s1).toEqual({ action: 'store', state: { settled: 2044, rechecks: 1 } });
    expect(judgeHeight(f, 3244, 2044, s1.state).action).toBe('ignore');
    // A different device height (the page really changed) is not settled.
    expect(judgeHeight({ ...f, pageHeight: undefined }, 2600, 844, r.state).state.settled).toBeUndefined();
    // Not Full height, or nothing stored: nothing to check.
    expect(judgeHeight({ ...f, full: undefined }, 3244, 2044, none).action).toBe('ignore');
    expect(judgeHeight({ ...f, pageHeight: undefined }, 3244, 2044, none).action).toBe('ignore');
    // At most MAX_RECHECKS per load.
    expect(judgeHeight(f, 3244, 2044, { rechecks: MAX_RECHECKS }).action).toBe('ignore');
  });
});

describe('by finger', () => {
  const view = { zoom: 0.5, x: 20, y: 40 };
  it('two fingers zoom around their middle: the point between them stays there, and moves with them', () => {
    const from = [{ x: 100, y: 200 }, { x: 200, y: 200 }] as const;
    const under = { x: (150 - view.x) / view.zoom, y: (200 - view.y) / view.zoom };
    const wider = pinchView(view, from, [{ x: 50, y: 230 }, { x: 290, y: 230 }]);
    expect(wider.zoom).toBeCloseTo(1.2);
    expect(wider.x + under.x * wider.zoom).toBeCloseTo(170);
    expect(wider.y + under.y * wider.zoom).toBeCloseTo(230);
    // As far apart as before: only moved. On one point: no division by zero.
    expect(pinchView(view, from, [{ x: 110, y: 190 }, { x: 210, y: 190 }])).toEqual({ zoom: 0.5, x: 30, y: 30 });
    expect(Number.isFinite(pinchView(view, [from[0], from[0]], [from[0], from[1]]).zoom)).toBe(true);
  });
  it('moves the view no more than it takes to show a rect', () => {
    const box = { w: 390, h: 300 };
    expect(revealRect(view, { x: 40, y: 40, w: 100, h: 50 }, box)).toBe(view);
    expect(revealRect(view, { x: 40, y: 400, w: 100, h: 50 }, box)).toEqual({ ...view, y: view.y - 162 });
    expect(revealRect(view, { x: -30, y: 40, w: 100, h: 50 }, box)).toEqual({ ...view, x: view.x + 42 });
    // Taller than the room: its top.
    expect(revealRect(view, { x: 40, y: 100, w: 100, h: 900 }, box)).toEqual({ ...view, y: view.y - 88 });
  });
  it('measures the gap between a frame and the one above it', () => {
    const r = { x: 0, y: 200, w: 100, h: 50 };
    expect(roomAbove(r, [r], 44)).toBe(Infinity);
    expect(roomAbove(r, [r, { x: 20, y: 0, w: 100, h: 187 }, { x: 0, y: 0, w: 100, h: 50 }, { x: 60, y: 0, w: 100, h: 199 }], 44)).toBe(13);
    // Under it, or over it: nothing above is free.
    expect(roomAbove(r, [{ x: 0, y: 300, w: 100, h: 50 }], 44)).toBe(Infinity);
    expect(roomAbove(r, [{ x: 0, y: 150, w: 100, h: 90 }], 44)).toBe(0);
  });
});
