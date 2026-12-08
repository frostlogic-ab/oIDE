import { describe, expect, it } from 'vitest';
import {
  CANVAS_MAX_FRAMES,
  FIT_PADDING,
  addFrame,
  canvasBounds,
  defaultLayout,
  frameAt,
  frameLabel,
  frameOnScreen,
  frameRectToScreen,
  nextZoomStep,
  parseCanvasLayout,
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
});
