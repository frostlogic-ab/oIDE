// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ArtifactMeta, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { DesignCanvas, canvasPages } from './Canvas';
import { CANVAS_LAYOUT_KEY, useCanvasLayouts, type CanvasLayout } from './canvasModel';
import { useArtifactFeedback } from './feedbackStore';
import { isPagePath } from './model';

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
});
afterEach(cleanup);

const meta = { id: 'd1', title: 'Shop', kind: 'design', entry: 'index.html', version: 3, fileCount: 4 } as unknown as ArtifactMeta;
const PAGES = ['index.html', 'about.html', 'contact.html'];

function renderCanvas(props: Partial<Parameters<typeof DesignCanvas>[0]> = {}) {
  const onOpenInPreview = vi.fn();
  const r = render(
    <DesignCanvas meta={meta} saved={{ version: 3, content: '<h1>Shop</h1>' }} pages={PAGES} tool={null} onTool={() => undefined} onPickable={() => undefined} onOpenInPreview={onOpenInPreview} {...props} />,
  );
  return { ...r, onOpenInPreview };
}
const labels = () => screen.getAllByRole('group').map((g) => g.getAttribute('aria-label')).filter((l): l is string => !!l && l.includes(' · '));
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
