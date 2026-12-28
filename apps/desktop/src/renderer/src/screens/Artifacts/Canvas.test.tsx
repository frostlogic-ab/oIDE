// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ArtifactMeta, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { DesignCanvas, canvasPages } from './Canvas';
import { useUi } from '../../stores/ui';
import { CANVAS_LAYOUT_KEY, MAX_RECHECKS, RECHECK_DELAY, useCanvasLayouts, type CanvasLayout } from './canvasModel';
import { useArtifactDrafts } from './draftStore';
import { useArtifactFeedback } from './feedbackStore';
import { isPagePath } from './model';
import { trackContextMenuOpened } from '../../lib/telemetry';

vi.mock('../../lib/telemetry', async (orig) => ({ ...(await orig<typeof import('../../lib/telemetry')>()), trackContextMenuOpened: vi.fn() }));

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command === 'artifacts.previewUrl') {
    const { id, page } = input as { id: string; page?: string };
    return { url: `oide-artifact://${id}/${page ?? 'index.html'}` };
  }
  throw new Error(`[not_implemented] ${command}`);
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: (() => () => undefined) as OideBridge['on'], platform: 'win32' };

// jsdom lays nothing out: the canvas viewport is 1200 × 800.
const sizes = { clientWidth: 1200, clientHeight: 800 } as const;
const originals = new Map<string, PropertyDescriptor | undefined>();
beforeAll(() => {
  for (const [prop, value] of Object.entries(sizes)) {
    originals.set(prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop));
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.testid === 'design-canvas' ? value : 0;
      },
    });
  }
});
afterAll(() => {
  for (const [prop, d] of originals) if (d) Object.defineProperty(HTMLElement.prototype, prop, d);
});

beforeEach(() => {
  invoke.mockClear();
  installFallbackBridge(bridge);
  localStorage.clear();
  useCanvasLayouts.setState({ byArtifact: {} });
  useArtifactFeedback.getState().reset();
  useArtifactDrafts.getState().setDesign('d1', null);
  useUi.setState({ toasts: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
/** Let a waiting Full height recheck run (fake timers, switched on once the frame is mounted). */
const settle = () => act(() => void vi.advanceTimersByTime(RECHECK_DELAY + 10));

const meta = { id: 'd1', title: 'Shop', kind: 'design', entry: 'index.html', version: 3, fileCount: 4 } as unknown as ArtifactMeta;
const PAGES = ['index.html', 'about.html', 'contact.html'];

function renderCanvas(props: Partial<Parameters<typeof DesignCanvas>[0]> = {}) {
  const onOpenInPreview = vi.fn();
  const r = render(
    <DesignCanvas meta={meta} saved={{ version: 3, content: '<h1>Shop</h1>' }} pages={PAGES} tool={null} onTool={() => undefined} onPickable={() => undefined} onOpenInPreview={onOpenInPreview} {...props} />,
  );
  return { ...r, onOpenInPreview };
}
const labels = () => screen.queryAllByRole('group').map((g) => g.getAttribute('aria-label')).filter((l): l is string => !!l && l.includes(' · '));
const frames = () => Array.from(document.querySelectorAll('iframe')).map((f) => f.title);

describe('design Canvas', () => {
  it('lists a frame per page and size (three pages: six frames, Desktop and Mobile)', async () => {
    renderCanvas();
    expect(labels()).toEqual(['index.html · Desktop', 'index.html · Mobile', 'about.html · Desktop', 'about.html · Mobile', 'contact.html · Desktop', 'contact.html · Mobile']);
    expect(screen.getByText('6 of 12 frames')).toBeTruthy();
    // Zoomed to fit: every frame is on screen, so every one runs its page, each on its own page URL.
    await waitFor(() => expect(frames()).toHaveLength(6));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.previewUrl', { id: 'd1', page: 'about.html' }));
    expect(invoke).toHaveBeenCalledWith('artifacts.previewUrl', { id: 'd1' });
    expect(screen.getByRole('button', { name: /Zoom, \d+%/ })).toBeTruthy();
  });

  it('does not mount frames outside the viewport (they are paused)', async () => {
    const layout: CanvasLayout = {
      frames: [
        { id: 'a', page: 'index.html', width: 390, x: 0, y: 0 },
        { id: 'b', page: 'about.html', width: 390, x: 600, y: 0 },
        { id: 'c', page: 'contact.html', width: 390, x: 50000, y: 0 },
      ],
      view: { zoom: 1, x: 0, y: 0 },
    };
    useCanvasLayouts.getState().setLayout('d1', layout);
    renderCanvas();
    await waitFor(() => expect(frames()).toEqual(['Preview of index.html · Mobile', 'Preview of about.html · Mobile']));
    expect(screen.getByText('Paused off screen')).toBeTruthy();
  });

  it('restores the layout on reopen, kept out of the design (localStorage, per artifact)', async () => {
    const first = renderCanvas();
    fireEvent.click(screen.getByRole('button', { name: /Remove index.html · Desktop/ }));
    fireEvent.click(screen.getByRole('button', { name: /Add frame/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Add frame' });
    fireEvent.change(within(dialog).getByLabelText('Page'), { target: { value: 'about.html' } });
    fireEvent.change(within(dialog).getByLabelText('Size'), { target: { value: 'custom' } });
    fireEvent.change(within(dialog).getByLabelText('Width (px)'), { target: { value: '1024' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add frame' }));
    const after = labels();
    expect(after).toContain('about.html · 1024 px');
    expect(after).not.toContain('index.html · Desktop');
    first.unmount();

    const stored = JSON.parse(localStorage.getItem(CANVAS_LAYOUT_KEY) ?? '{}') as Record<string, CanvasLayout>;
    expect(stored.d1!.frames).toHaveLength(6);
    // A fresh store (as after a restart) reads it back.
    useCanvasLayouts.setState({ byArtifact: (await import('./canvasModel')).readCanvasLayouts() });
    renderCanvas();
    expect(labels()).toEqual(after);
  });

  it('double-clicking a frame label opens that page and size in Preview', () => {
    const { onOpenInPreview } = renderCanvas();
    fireEvent.doubleClick(screen.getByText('about.html · Mobile'));
    expect(onOpenInPreview).toHaveBeenCalledWith('about.html', 390);
  });

  it('Comment works in the frame clicked: the form sits on the picked element through the zoom, the pin keeps page and width', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'm', page: 'about.html', width: 390, x: 100, y: 100 }], view: { zoom: 0.5, x: 0, y: 0 } });
    renderCanvas({ tool: 'comment' });
    await waitFor(() => expect(frames()).toHaveLength(1));
    await act(async () => {});
    const win = document.querySelector('iframe')!.contentWindow;
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: win,
          data: { type: 'oide-picked', selector: '#buy', tag: 'button', text: 'Buy now', page: 'about.html', rect: { x: 40, y: 120, w: 200, h: 48 }, viewport: { w: 390, h: 844 } },
        }),
      );
    });
    const form = await screen.findByRole('dialog', { name: 'Comment on the preview' });
    // (100 + 40) × 0.5 across; below the element: (100 + 120 + 48) × 0.5 + 6 down.
    expect(form.style.left).toBe('70px');
    expect(form.style.top).toBe('140px');
    fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: 'Bigger' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(useArtifactFeedback.getState().pins.d1).toEqual([expect.objectContaining({ page: 'about.html', selector: '#buy', width: 390, comment: 'Bigger' })]);
  });

  it('removing a frame can be undone from its toast, back in the same place', () => {
    renderCanvas();
    const before = labels();
    fireEvent.click(screen.getByRole('button', { name: 'Remove about.html · Desktop' }));
    expect(labels()).not.toContain('about.html · Desktop');
    const t = useUi.getState().toasts.at(-1)!;
    expect(t.message).toBe('Removed the frame about.html · Desktop.');
    expect(t.action?.label).toBe('Undo');
    act(() => t.action!.run());
    expect(labels()).toEqual(before);
  });

  it('an emptied canvas offers Add frame and Add all pages; Reset layout starts over from the zoom menu', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [], view: { zoom: 1, x: 0, y: 0 } });
    renderCanvas();
    expect(labels()).toEqual([]);
    expect(screen.getByText(/^No frames\./)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Add frame/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Add all pages' }));
    expect(labels()).toHaveLength(6);

    fireEvent.click(screen.getByRole('button', { name: 'Remove index.html · Desktop' }));
    expect(labels()).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: /Zoom, \d+%/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Reset layout/ }));
    expect(labels()).toHaveLength(6);
    // A reset can be taken back.
    const t = useUi.getState().toasts.at(-1)!;
    expect(t.message).toBe('Reset the layout of the canvas.');
    act(() => t.action!.run());
    expect(labels()).toHaveLength(5);
    expect(labels()).not.toContain('index.html · Desktop');
  });

  it("a frame's menu changes its size and duplicates it; its right edge takes the arrow keys", async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 1440, x: 0, y: 0 }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    fireEvent.click(screen.getByRole('button', { name: 'Frame options for index.html · Desktop' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Tablet 768/ }));
    expect(labels()).toEqual(['index.html · Tablet']);

    fireEvent.click(screen.getByRole('button', { name: 'Frame options for index.html · Tablet' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Duplicate frame/ }));
    expect(labels()).toEqual(['index.html · Tablet', 'index.html · Tablet']);
    const [a, copy] = useCanvasLayouts.getState().byArtifact.d1!.frames;
    expect(copy!.x).toBeGreaterThan(a!.x + a!.width);

    fireEvent.click(screen.getAllByRole('button', { name: 'Frame options for index.html · Tablet' })[0]!);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Custom width/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Frame width' });
    fireEvent.change(within(dialog).getByLabelText('Width (px)'), { target: { value: '1000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Set width' }));
    expect(labels()[0]).toBe('index.html · 1000 px');

    fireEvent.keyDown(screen.getByRole('separator', { name: 'Width of index.html · 1000 px' }), { key: 'ArrowRight', shiftKey: true });
    expect(labels()[0]).toBe('index.html · 1100 px');
  });

  it("right-clicking a frame's label opens Open in Preview and the same items as its ··· menu", async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 1440, x: 0, y: 0 }], view: { zoom: 0.5, x: 0, y: 40 } });
    const { onOpenInPreview } = renderCanvas();
    vi.mocked(trackContextMenuOpened).mockClear();
    fireEvent.contextMenu(screen.getByText('index.html · Desktop'));
    const menu = screen.getByRole('menu', { name: 'Frame options for index.html · Desktop' });
    const names = within(menu).getAllByRole('menuitem').map((i) => i.textContent);
    expect(names[0]).toBe('Open in Preview');
    // The rest is the ··· menu, in its order.
    fireEvent.click(screen.getByRole('button', { name: 'Frame options for index.html · Desktop' }));
    const dots = (await screen.findAllByRole('menuitem')).filter((i) => !menu.contains(i)).map((i) => i.textContent);
    expect(names.slice(1)).toEqual(dots);
    expect(dots).toEqual(expect.arrayContaining([expect.stringMatching(/^Custom width…/), 'Show full page height', 'Duplicate frame', 'Zoom to frame', 'Remove frame']));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(vi.mocked(trackContextMenuOpened)).toHaveBeenCalledWith('design_frame', 'pointer');

    // A size from the right-click menu does what it does from ···.
    fireEvent.contextMenu(screen.getByText('index.html · Desktop'));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Frame options for index.html · Desktop' })).getByRole('menuitem', { name: /Mobile 390/ }));
    expect(labels()).toEqual(['index.html · Mobile']);
    // Open in Preview opens that page at that size.
    fireEvent.contextMenu(screen.getByText('index.html · Mobile'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Preview' }));
    expect(onOpenInPreview).toHaveBeenCalledWith('index.html', 390);
  });

  it('Full height grows a frame to the height its page reports', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0 }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    await waitFor(() => expect(frames()).toHaveLength(1));
    const win = document.querySelector('iframe')!.contentWindow;
    act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data: { type: 'oide-page-height', h: 2600, vh: 844 } })));
    const box = () => (document.querySelector('[data-frame-id="a"]') as HTMLElement).style.height;
    expect(box()).toBe('844px');
    fireEvent.click(screen.getByRole('button', { name: 'Frame options for index.html · Mobile' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show full page height' }));
    expect(box()).toBe('2600px');
    fireEvent.click(screen.getByRole('button', { name: 'Frame options for index.html · Mobile' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show device height' }));
    expect(box()).toBe('844px');
  });

  it('Full height does not feed back: a page measured inside the tall frame (100vh content) is not kept', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    await waitFor(() => expect(frames()).toHaveLength(1));
    const win = document.querySelector('iframe')!.contentWindow;
    const height = (h: number, vh: number) => act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data: { type: 'oide-page-height', h, vh } })));
    const box = () => (document.querySelector('[data-frame-id="a"]') as HTMLElement).style.height;
    vi.useFakeTimers();
    // <header style="height:100vh"> + <main style="height:1200px"> at the Mobile height: 2044.
    height(2044, 844);
    expect(box()).toBe('2044px');
    // Inside the 2044 px frame the header is 2044 tall: 3244. Once the page rests, the frame checks once
    // at its device height…
    height(3244, 2044);
    expect(box()).toBe('2044px');
    settle();
    expect(box()).toBe('844px');
    // …where the page is 2044 again: that was the frame's own height, so 2044 stays, and the next report
    // from inside the tall frame is not acted on.
    height(2044, 844);
    expect(box()).toBe('2044px');
    height(3244, 2044);
    height(4444, 3244);
    settle();
    expect(box()).toBe('2044px');
    expect(useCanvasLayouts.getState().byArtifact.d1!.frames[0]!.pageHeight).toBe(2044);
  });

  it('a Full height page that grows after its first measurement (a React render, an image) is measured again, not cut off', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    await waitFor(() => expect(frames()).toHaveLength(1));
    const win = document.querySelector('iframe')!.contentWindow;
    const height = (h: number, vh: number) => act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data: { type: 'oide-page-height', h, vh } })));
    const box = () => (document.querySelector('[data-frame-id="a"]') as HTMLElement).style.height;
    vi.useFakeTimers();
    // A React design before it renders: an empty body with its margin, 16 px (shown at the 200 px minimum).
    height(16, 844);
    expect(box()).toBe('200px');
    // It renders inside the 200 px frame: 2000 tall. Measured again at the device height, then kept.
    height(2000, 200);
    settle();
    expect(box()).toBe('844px');
    height(2000, 844);
    expect(box()).toBe('2000px');
    height(2000, 2000);
    expect(box()).toBe('2000px');
    // An image loads later and the page grows to 2600: measured again, kept.
    height(2600, 2000);
    settle();
    expect(box()).toBe('844px');
    height(2600, 844);
    expect(box()).toBe('2600px');
  });

  it('a page whose height never rests makes a Full height frame measure again at most a few times per load', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    await waitFor(() => expect(frames()).toHaveLength(1));
    const win = document.querySelector('iframe')!.contentWindow;
    const height = (h: number, vh: number) => act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data: { type: 'oide-page-height', h, vh } })));
    const box = () => (document.querySelector('[data-frame-id="a"]') as HTMLElement).style.height;
    vi.useFakeTimers();
    let h = 1000;
    height(h, 844);
    for (let i = 0; i < MAX_RECHECKS; i++) {
      height(h + 100, h);
      settle();
      expect(box()).toBe('844px');
      h += 100;
      height(h, 844);
    }
    height(h + 100, h);
    settle();
    expect(box()).toBe(`${h}px`);
  });

  it('a Full height frame reopened on a React design keeps its height while the page renders (no jump to the device height)', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true, pageHeight: 2000, pageVersion: 3 }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    await waitFor(() => expect(frames()).toHaveLength(1));
    vi.useFakeTimers();
    const win = document.querySelector('iframe')!.contentWindow;
    const send = (data: unknown) => act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data })));
    const box = () => (document.querySelector('[data-frame-id="a"]') as HTMLElement).style.height;
    send({ type: 'oide-picker-ready', page: 'index.html', map: 'on' });
    // Before React renders the body is empty: 16 px, measured inside the 2000 px frame.
    send({ type: 'oide-page-height', h: 16, vh: 2000 });
    expect(box()).toBe('2000px');
    // It renders: 2000 again, which calls the recheck off.
    send({ type: 'oide-page-height', h: 2000, vh: 2000 });
    settle();
    expect(box()).toBe('2000px');
    expect(useCanvasLayouts.getState().byArtifact.d1!.frames[0]!.pageHeight).toBe(2000);
  });

  it('a Full height frame given a new width is measured again, even when the page is just as tall there', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true, pageHeight: 2400, pageVersion: 3 }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    await waitFor(() => expect(frames()).toHaveLength(1));
    const win = document.querySelector('iframe')!.contentWindow!;
    const sent = vi.spyOn(win, 'postMessage');
    const box = () => (document.querySelector('[data-frame-id="a"]') as HTMLElement).style.height;
    expect(box()).toBe('2400px');
    fireEvent.click(screen.getByRole('button', { name: 'Frame options for index.html · Mobile' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Tablet 768/ }));
    // At the device height until the page answers; the frame is asked to measure again.
    expect(box()).toBe('1024px');
    expect(sent).toHaveBeenCalledWith({ type: 'oide-canvas-frame', on: true }, '*');
    act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data: { type: 'oide-page-height', h: 2400, vh: 1024 } })));
    expect(box()).toBe('2400px');
    // The same through the right edge.
    sent.mockClear();
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Width of index.html · Tablet' }), { key: 'ArrowRight' });
    expect(sent).toHaveBeenCalledWith({ type: 'oide-canvas-frame', on: true }, '*');
    act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data: { type: 'oide-page-height', h: 2400, vh: 1024 } })));
    expect(box()).toBe('2400px');
  });

  it('forgets a height measured on another version', () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0, full: true, pageHeight: 2400, pageVersion: 2 }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    expect((document.querySelector('[data-frame-id="a"]') as HTMLElement).style.height).toBe('844px');
    expect(useCanvasLayouts.getState().byArtifact.d1!.frames[0]!.pageHeight).toBeUndefined();
  });

  it('frames are inspect only: each picker is told so, and the Design panel says to open Preview to edit', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0 }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas({ tool: 'select' });
    await waitFor(() => expect(frames()).toHaveLength(1));
    const win = document.querySelector('iframe')!.contentWindow!;
    const sent = vi.spyOn(win, 'postMessage');
    act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data: { type: 'oide-picker-ready', page: 'index.html', map: 'on' } })));
    expect(sent).toHaveBeenCalledWith({ type: 'oide-canvas-frame', on: true }, '*');
    expect(await screen.findByText(/Inspect only on the Canvas: click an element/)).toBeTruthy();
    expect(screen.getByRole('note').textContent).toBe('Inspect only on the Canvas. Open in Preview to edit.');
  });

  it('zooms with Ctrl+= / -, Ctrl+wheel passed on by a frame, and Shift+2 to a frame; the arrow keys pan', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'a', page: 'index.html', width: 390, x: 0, y: 0 }], view: { zoom: 0.5, x: 0, y: 40 } });
    renderCanvas();
    const zoom = () => screen.getByRole('button', { name: /Zoom, \d+%/ }).getAttribute('aria-label');
    const canvas = screen.getByTestId('design-canvas');
    fireEvent.keyDown(canvas, { key: '=', code: 'Equal', ctrlKey: true });
    expect(zoom()).toBe('Zoom, 75%');
    fireEvent.keyDown(canvas, { key: '-', code: 'Minus', ctrlKey: true });
    fireEvent.keyDown(canvas, { key: '-', code: 'Minus', ctrlKey: true });
    expect(zoom()).toBe('Zoom, 25%');
    await waitFor(() => expect(frames()).toHaveLength(1));
    const win = document.querySelector('iframe')!.contentWindow;
    act(() => window.dispatchEvent(new MessageEvent('message', { source: win, data: { type: 'oide-wheel', x: 100, y: 100, deltaX: 0, deltaY: -50, deltaMode: 0 } })));
    expect(zoom()).toBe('Zoom, 35%');
    fireEvent.keyDown(canvas, { key: '@', code: 'Digit2', shiftKey: true });
    // 844 tall in 800 − 2 × 48 px: 83%.
    expect(zoom()).toBe('Zoom, 83%');
    const transform = () => (canvas.firstElementChild as HTMLElement).style.transform;
    const was = transform();
    fireEvent.keyDown(canvas, { key: 'ArrowRight' });
    expect(transform()).not.toBe(was);
  });

  it('names the unsaved edits the frames do not show, with Save', () => {
    const edit = { writable: true, selector: 'h1', page: 'index.html', kind: 'style' as const, prop: 'color', value: 'red', section: 'fill' as const };
    useArtifactDrafts.getState().setDesign('d1', { baseVersion: 3, steps: [{ edits: [edit, { ...edit, prop: 'opacity', value: '0.5' }] }, { edits: [{ ...edit, writable: false, prop: 'width', value: '10px' }] }], redo: [] });
    const onSave = vi.fn();
    renderCanvas({ onSave, codeDirty: true });
    expect(screen.getByRole('status').textContent).toContain("Showing saved v3. 2 unsaved edits, 1 request for the agent and your unsaved code changes aren't shown here.");
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalled();
  });

  it('Select: Esc (or a click on the empty canvas) clears the selection and keeps Select on; Esc again turns it off', async () => {
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'm', page: 'about.html', width: 390, x: 100, y: 100 }], view: { zoom: 0.5, x: 0, y: 0 } });
    const onTool = vi.fn();
    renderCanvas({ tool: 'select', onTool });
    await waitFor(() => expect(frames()).toHaveLength(1));
    await act(async () => {});
    const win = document.querySelector('iframe')!.contentWindow!;
    const toFrame = vi.spyOn(win, 'postMessage');
    const send = (data: unknown) => act(() => void window.dispatchEvent(new MessageEvent('message', { source: win, data })));
    const NO_BOX = { top: 0, right: 0, bottom: 0, left: 0 };
    const select = () =>
      send({ type: 'oide-selected', selector: '#buy', tag: 'button', text: 'Buy now', page: 'about.html', rect: { x: 40, y: 120, w: 200, h: 48 }, viewport: { w: 390, h: 844 }, box: { margin: NO_BOX, padding: NO_BOX, border: NO_BOX }, style: {}, path: [], nav: { parent: true, child: false, prev: false, next: false } });
    const header = () => screen.queryByRole('group', { name: /^Selected:/ });
    const detach = keymap.attach(window);
    try {
      await waitFor(() => expect(screen.getByRole('complementary', { name: 'Design' })).toBeTruthy());
      select();
      expect(header()).toBeTruthy();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-clear' }, '*');
      expect(header()).toBeNull();
      expect(onTool).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onTool).toHaveBeenCalledWith(null);
      onTool.mockClear();
      // A click on the empty canvas clears it too.
      select();
      toFrame.mockClear();
      fireEvent.pointerDown(screen.getByTestId('design-canvas'), { button: 0, clientX: 5, clientY: 5 });
      expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-clear' }, '*');
      expect(header()).toBeNull();
      // Esc inside the frame: the frame clears it (oide-deselected); its next Esc leaves Select.
      select();
      send({ type: 'oide-deselected' });
      expect(header()).toBeNull();
      expect(onTool).not.toHaveBeenCalled();
      send({ type: 'oide-pick-cancel' });
      expect(onTool).toHaveBeenCalledWith(null);
    } finally {
      detach();
    }
  });

  it('lists the pages for the canvas: the entry first, a React design only its entry', () => {
    const files = [{ path: 'b.html' }, { path: 'index.html' }, { path: 'a.html' }, { path: 'site.css' }];
    expect(canvasPages('index.html', files, isPagePath)).toEqual(['index.html', 'a.html', 'b.html']);
    expect(canvasPages('App.jsx', files, isPagePath)).toEqual(['App.jsx']);
    expect(canvasPages('index.html', null, isPagePath)).toEqual(['index.html']);
  });
});

describe('design Canvas by finger', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    useCanvasLayouts.getState().setLayout('d1', { frames: [{ id: 'm', page: 'about.html', width: 390, x: 100, y: 100 }], view: { zoom: 0.5, x: 0, y: 0 } });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  const canvas = () => screen.getByTestId('design-canvas');
  const finger = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number, id = 1, on: Element = canvas()) =>
    fireEvent[type](on, { pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y });
  const zoom = () => screen.getByRole('button', { name: /Zoom, \d+%/ }).getAttribute('aria-label') ?? screen.getByRole('button', { name: /Zoom, \d+%/ }).textContent;
  const label = () => screen.getByRole('group', { name: 'about.html · Mobile' });
  const at = () => ({ left: parseFloat(label().style.left), top: parseFloat(label().style.top) });

  it('one finger moves the canvas, on a frame label too, and never the frame', () => {
    renderCanvas();
    const start = at();
    finger('pointerDown', 200, 200);
    finger('pointerMove', 210, 220);
    finger('pointerMove', 240, 260);
    finger('pointerUp', 240, 260);
    expect(at()).toEqual({ left: start.left + 30, top: start.top + 40 });
    const text = screen.getByText('about.html · Mobile');
    finger('pointerDown', 100, 100, 1, text);
    finger('pointerMove', 100, 120, 1, text);
    finger('pointerMove', 100, 170, 1, text);
    finger('pointerUp', 100, 170, 1, text);
    expect(at()).toEqual({ left: start.left + 30, top: start.top + 90 });
    expect(useCanvasLayouts.getState().byArtifact.d1!.frames[0]).toMatchObject({ x: 100, y: 100, width: 390 });
  });

  it('two fingers zoom around their middle', () => {
    renderCanvas();
    expect(zoom()).toContain('50%');
    finger('pointerDown', 100, 200, 1);
    finger('pointerDown', 200, 200, 2);
    finger('pointerMove', 50, 200, 1);
    finger('pointerMove', 250, 200, 2);
    expect(zoom()).toContain('100%');
    finger('pointerUp', 50, 200, 1);
    finger('pointerUp', 250, 200, 2);
    // (150, 200) was over (300, 400) of the canvas, and still is.
    expect(at().left).toBeCloseTo(100 + (150 - 300));
  });

  it('a tap goes to the frame under it when a tool is on, a finger that moved does not', async () => {
    renderCanvas({ tool: 'comment' });
    await waitFor(() => expect(frames()).toHaveLength(1));
    await act(async () => {});
    const sent = vi.spyOn(document.querySelector('iframe')!.contentWindow!, 'postMessage');
    const taps = () => sent.mock.calls.map((c) => c[0] as { type: string }).filter((m) => m.type === 'oide-tap');
    finger('pointerDown', 100, 100);
    finger('pointerMove', 140, 100);
    finger('pointerUp', 140, 100);
    expect(taps()).toEqual([]);
    const { left } = at();
    finger('pointerDown', left + 50, 150);
    finger('pointerUp', left + 50, 150);
    // The frame lies at (100, 100) of the canvas, at half its size.
    expect(taps()).toEqual([{ type: 'oide-tap', x: 100, y: 200 }]);
  });

  it('a tap on a pin opens its comment in the Agent part', async () => {
    useArtifactFeedback.getState().add('d1', { page: 'about.html', selector: '#buy', tag: 'button', text: 'Buy', comment: 'Bigger' });
    renderCanvas({ tool: 'comment' });
    await waitFor(() => expect(frames()).toHaveLength(1));
    await act(async () => {});
    const focus = vi.spyOn(useArtifactFeedback.getState(), 'focusPin');
    const source = document.querySelector('iframe')!.contentWindow;
    act(() => void window.dispatchEvent(new MessageEvent('message', { source, data: { type: 'oide-pin-clicked', n: 1, page: 'about.html' } })));
    expect(focus).toHaveBeenCalledWith('d1', useArtifactFeedback.getState().pins.d1![0]!.id, 'marker');
  });

  it("a frame's menu is its one button, always visible, with Remove in it; no edge or hidden × takes a tap", async () => {
    const { onOpenInPreview } = renderCanvas();
    expect(within(label()).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.title)).toEqual(['Frame options for about.html · Mobile']);
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    for (let el: Element | null = within(label()).getByRole('button'); el; el = el.parentElement) expect(el.className).not.toContain('opacity-0');
    fireEvent.click(within(label()).getByRole('button'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in Preview' }));
    expect(onOpenInPreview).toHaveBeenCalledWith('about.html', 390);
    fireEvent.click(within(label()).getByRole('button'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Remove/ }));
    expect(labels()).toEqual([]);
  });

  it('zoomed out with a tool on, the menu leaves the frame above it its taps', () => {
    const layout: CanvasLayout = { frames: [{ id: 'm', page: 'index.html', width: 390, x: 0, y: 0 }, { id: 'n', page: 'about.html', width: 390, x: 0, y: 964 }], view: { zoom: 0.1, x: 50, y: 50 } };
    useCanvasLayouts.getState().setLayout('d1', layout);
    const height = () => screen.getByRole('button', { name: 'Frame options for about.html · Mobile' }).parentElement!.parentElement!.style.height;
    const { unmount } = renderCanvas();
    expect(height()).toBe('44px');
    unmount();
    renderCanvas({ tool: 'select' });
    expect(height()).toBe('22px');
  });

  it('with a mouse the label keeps its buttons and edge, which take no click until the pointer is over them', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    renderCanvas();
    const remove = screen.getByRole('button', { name: 'Remove about.html · Mobile' });
    expect(remove.parentElement!.className).toMatch(/opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto/);
    expect(screen.getByRole('separator', { name: 'Width of about.html · Mobile' })).toBeTruthy();
  });
});
