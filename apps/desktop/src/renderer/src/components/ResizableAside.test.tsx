// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { MAIN_MIN_WIDTH, PANELS } from '../lib/panels';
import { keymap } from '../lib/keymap';
import { useSettings } from '../stores/settings';
import { RESIZING_CLASS, ResizableAside } from './ResizableAside';

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !base || typeof base !== 'object') return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === null) delete out[k];
    else out[k] = deepMerge(out[k], v);
  }
  return out;
}

let current: Settings;
let failUpdates = false;
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  if (command !== 'settings.update') throw new Error(`[not_implemented] ${command}`);
  if (failUpdates) throw new Error('[internal] disk full');
  current = Settings.parse(deepMerge(current, (input as { patch: unknown }).patch));
  return current;
});
const bridge: OideBridge = { invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' };
const updates = () => invoke.mock.calls.filter(([c]) => c === 'settings.update').map(([, i]) => (i as { patch: unknown }).patch);

const left = PANELS.wallProjects;
const right = PANELS.focusInspector;

function renderPanels() {
  return render(
    <div style={{ display: 'flex' }}>
      <ResizableAside panel={left} aria-label="Projects">
        projects
      </ResizableAside>
      <main>main</main>
      <ResizableAside panel={right} aria-label="Inspector">
        inspector
      </ResizableAside>
    </div>,
  );
}

const aside = (name: string) => screen.getByRole('complementary', { name });
const handle = (label: string) => screen.getByRole('separator', { name: `Resize the ${label}` });

async function drag(el: HTMLElement, from: number, to: number) {
  fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: from });
  fireEvent.pointerMove(el, { pointerId: 1, clientX: to });
  await act(async () => {
    fireEvent.pointerUp(el, { pointerId: 1, clientX: to });
  });
}

beforeEach(() => {
  installFallbackBridge(bridge);
  invoke.mockClear();
  failUpdates = false;
  current = Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} });
  useSettings.setState({ settings: current });
});

afterEach(() => cleanup());

describe('ResizableAside', () => {
  it('renders at the default width with an accessible separator on the inner edge', () => {
    renderPanels();
    expect(aside('Projects').style.width).toBe('248px');
    expect(aside('Projects').style.minWidth).toBe(`${left.min}px`);
    const h = handle('projects sidebar');
    expect(h.getAttribute('aria-orientation')).toBe('vertical');
    expect(h.getAttribute('aria-valuenow')).toBe('248');
    expect(h.getAttribute('aria-controls')).toBe(aside('Projects').id);
    // Left sidebar: handle comes after it. Right sidebar: handle comes before it.
    expect(aside('Projects').nextElementSibling).toBe(h);
    expect(aside('Inspector').previousElementSibling).toBe(handle('inspector'));
  });

  it('uses the saved width from settings', () => {
    useSettings.setState({ settings: { ...current, ui: { ...current.ui, panelWidths: { 'wall.projects': 320 } } } });
    renderPanels();
    expect(aside('Projects').style.width).toBe('320px');
  });

  it('clamps a saved width that is out of the panel range', () => {
    useSettings.setState({ settings: { ...current, ui: { ...current.ui, panelWidths: { 'wall.projects': 150, 'focus.inspector': 1500 } } } });
    renderPanels();
    expect(aside('Projects').style.width).toBe(`${left.min}px`);
    expect(aside('Inspector').style.width).toBe(`${right.max}px`);
  });

  it('drags a left sidebar wider and saves the width once, on release', async () => {
    renderPanels();
    const h = handle('projects sidebar');
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: 248 });
    expect(document.documentElement.classList.contains(RESIZING_CLASS)).toBe(true);
    fireEvent.pointerMove(h, { pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(h, { pointerId: 1, clientX: 348 });
    expect(aside('Projects').style.width).toBe('348px');
    expect(updates()).toEqual([]);
    await act(async () => {
      fireEvent.pointerUp(h, { pointerId: 1, clientX: 348 });
    });
    expect(document.documentElement.classList.contains(RESIZING_CLASS)).toBe(false);
    expect(updates()).toEqual([{ ui: { panelWidths: { 'wall.projects': 348 } } }]);
    expect(current.ui.panelWidths).toEqual({ 'wall.projects': 348 });
    expect(aside('Projects').style.width).toBe('348px');
  });

  it('drags a right sidebar wider by moving its edge left', async () => {
    renderPanels();
    await drag(handle('inspector'), 1000, 900);
    expect(aside('Inspector').style.width).toBe('440px');
    expect(current.ui.panelWidths).toEqual({ 'focus.inspector': 440 });
  });

  it('stops at the minimum where the content still fits', async () => {
    renderPanels();
    await drag(handle('projects sidebar'), 248, 0);
    expect(aside('Projects').style.width).toBe(`${left.min}px`);
  });

  it('leaves the main area its minimum width next to the other sidebars', async () => {
    const { container } = renderPanels();
    const row = container.firstElementChild as HTMLElement;
    Object.defineProperty(row, 'clientWidth', { configurable: true, value: 1200 });
    const rect = (w: number) => () => ({ width: w, height: 0, top: 0, left: 0, right: w, bottom: 0, x: 0, y: 0, toJSON: () => ({}) });
    aside('Projects').getBoundingClientRect = rect(248);
    aside('Inspector').getBoundingClientRect = rect(500);
    // 1200 - 500 (inspector) - 360 (main) = 340 at most.
    await drag(handle('projects sidebar'), 248, 900);
    expect(aside('Projects').style.width).toBe(`${1200 - 500 - MAIN_MIN_WIDTH}px`);
  });

  it('counts a box around <main> as the main area, not as another sidebar (the line on the Wall)', async () => {
    const { container } = render(
      <div style={{ display: 'flex' }}>
        <ResizableAside panel={left} aria-label="Projects">
          projects
        </ResizableAside>
        <div data-testid="box">
          <main>main</main>
        </div>
      </div>,
    );
    const rect = (w: number) => () => ({ width: w, height: 0, top: 0, left: 0, right: w, bottom: 0, x: 0, y: 0, toJSON: () => ({}) });
    // A 1440px window less the 56px rail.
    Object.defineProperty(container.firstElementChild, 'clientWidth', { configurable: true, value: 1384 });
    aside('Projects').getBoundingClientRect = rect(248);
    screen.getByTestId('box').getBoundingClientRect = rect(1384 - 248);
    await drag(handle('projects sidebar'), 248, 400);
    expect(current.ui.panelWidths).toEqual({ 'wall.projects': 400 });
  });

  it('starts a drag from the width the sidebar really has when the window shrank it', async () => {
    useSettings.setState({ settings: { ...current, ui: { ...current.ui, panelWidths: { 'focus.inspector': 700 } } } });
    renderPanels();
    aside('Inspector').getBoundingClientRect = () => ({ width: 550, height: 0, top: 0, left: 0, right: 550, bottom: 0, x: 0, y: 0, toJSON: () => ({}) });
    // Narrowing by 10px goes from the rendered 550, not from the saved 700.
    await drag(handle('inspector'), 1000, 1010);
    expect(current.ui.panelWidths).toEqual({ 'focus.inspector': 540 });
  });

  it('ends the drag and keeps the width when pointer capture is lost without a pointerup', async () => {
    renderPanels();
    const h = handle('projects sidebar');
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: 248 });
    fireEvent.pointerMove(h, { pointerId: 1, clientX: 320 });
    await act(async () => {
      fireEvent.lostPointerCapture(h, { pointerId: 1 });
    });
    expect(document.documentElement.classList.contains(RESIZING_CLASS)).toBe(false);
    expect(current.ui.panelWidths).toEqual({ 'wall.projects': 320 });
    // The next drag works.
    await drag(h, 320, 360);
    expect(current.ui.panelWidths).toEqual({ 'wall.projects': 360 });
  });

  it('ends the drag when the window loses focus, and saves when the screen goes mid-drag', async () => {
    const { unmount } = renderPanels();
    const h = handle('projects sidebar');
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: 248 });
    fireEvent.pointerMove(h, { pointerId: 1, clientX: 300 });
    // Focus going into an iframe of this window blurs it too, but the drag goes on.
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    fireEvent.blur(window);
    expect(document.documentElement.classList.contains(RESIZING_CLASS)).toBe(true);
    hasFocus.mockReturnValue(false);
    await act(async () => {
      fireEvent.blur(window);
    });
    hasFocus.mockRestore();
    expect(document.documentElement.classList.contains(RESIZING_CLASS)).toBe(false);
    expect(current.ui.panelWidths).toEqual({ 'wall.projects': 300 });
    fireEvent.pointerDown(h, { button: 0, pointerId: 2, clientX: 300 });
    fireEvent.pointerMove(h, { pointerId: 2, clientX: 330 });
    await act(async () => {
      unmount();
    });
    expect(document.documentElement.classList.contains(RESIZING_CLASS)).toBe(false);
    expect(current.ui.panelWidths).toEqual({ 'wall.projects': 330 });
  });

  it('follows a new saved width after a cancelled drag (Reset sidebar widths)', async () => {
    current = { ...current, ui: { ...current.ui, panelWidths: { 'wall.projects': 400 } } };
    useSettings.setState({ settings: current });
    renderPanels();
    const h = handle('projects sidebar');
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: 400 });
    fireEvent.pointerMove(h, { pointerId: 1, clientX: 450 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(aside('Projects').style.width).toBe('400px');
    act(() => useSettings.setState({ settings: { ...current, ui: { ...current.ui, panelWidths: {} } } }));
    expect(aside('Projects').style.width).toBe('248px');
  });

  it('does not save a click without movement', async () => {
    renderPanels();
    await drag(handle('projects sidebar'), 248, 248);
    expect(updates()).toEqual([]);
  });

  it('Escape during a drag puts the width back and saves nothing', async () => {
    renderPanels();
    const h = handle('projects sidebar');
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientX: 248 });
    fireEvent.pointerMove(h, { pointerId: 1, clientX: 400 });
    expect(aside('Projects').style.width).toBe('400px');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(aside('Projects').style.width).toBe('248px');
    await act(async () => {
      fireEvent.pointerUp(h, { pointerId: 1, clientX: 400 });
    });
    expect(updates()).toEqual([]);
  });

  it('resizes from the keyboard and saves after the keys stop', async () => {
    vi.useFakeTimers();
    try {
      renderPanels();
      const h = handle('projects sidebar');
      fireEvent.keyDown(h, { key: 'ArrowRight' });
      fireEvent.keyDown(h, { key: 'ArrowRight', shiftKey: true });
      expect(aside('Projects').style.width).toBe(`${248 + 16 + 64}px`);
      expect(updates()).toEqual([]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(updates()).toEqual([{ ui: { panelWidths: { 'wall.projects': 328 } } }]);
      fireEvent.keyDown(h, { key: 'Home' });
      expect(aside('Projects').style.width).toBe(`${left.min}px`);
    } finally {
      vi.useRealTimers();
    }
  });

  it('double-click resets the panel to its default and removes the saved width', async () => {
    current = { ...current, ui: { ...current.ui, panelWidths: { 'wall.projects': 400, 'focus.inspector': 500 } } };
    useSettings.setState({ settings: current });
    renderPanels();
    expect(aside('Projects').style.width).toBe('400px');
    await act(async () => {
      fireEvent.doubleClick(handle('projects sidebar'));
    });
    expect(aside('Projects').style.width).toBe('248px');
    expect(updates()).toEqual([{ ui: { panelWidths: { 'wall.projects': null } } }]);
    expect(current.ui.panelWidths).toEqual({ 'focus.inspector': 500 });
  });

  it('keeps the dragged width for the session when saving fails', async () => {
    failUpdates = true;
    renderPanels();
    await drag(handle('projects sidebar'), 248, 300);
    expect(aside('Projects').style.width).toBe('300px');
  });

  it('works before settings are loaded', async () => {
    useSettings.setState({ settings: null });
    renderPanels();
    expect(aside('Projects').style.width).toBe('248px');
    await drag(handle('projects sidebar'), 248, 300);
    expect(aside('Projects').style.width).toBe('300px');
  });
});

describe('ResizableAside with `part`', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('on a phone it fills the screen while shown, else it is hidden and stays mounted; elsewhere it is the panel it was', () => {
    let phone = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return phone;
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }));
    const ui = (shown: boolean) => (
      <ResizableAside panel={right} aria-label="Inspector" className="p-4" part={{ shown }}>
        <textarea aria-label="Draft" />
      </ResizableAside>
    );
    const { rerender } = render(ui(true));
    const aside = screen.getByRole('complementary', { name: 'Inspector' });
    const draft = screen.getByLabelText('Draft');
    expect(aside.className).toContain('absolute inset-0');
    expect(aside.style.width).toBe('');
    expect(screen.queryByRole('separator')).toBeNull();
    rerender(ui(false));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(draft.isConnected).toBe(true);
    act(() => {
      phone = false;
      listeners.forEach((fn) => fn());
    });
    expect(screen.getByRole('complementary', { name: 'Inspector' })).toBe(aside);
    expect(aside.className).toBe('p-4');
    expect(aside.style.width).not.toBe('');
    expect(screen.getByRole('separator')).toBeTruthy();
    expect(screen.getByLabelText('Draft')).toBe(draft);
  });
});

describe('ResizableAside with `sheet`', () => {
  let phone = true;
  const listeners = new Set<() => void>();
  const turn = (to: boolean) =>
    act(() => {
      phone = to;
      listeners.forEach((fn) => fn());
    });
  let detach: () => void;

  beforeEach(() => {
    phone = true;
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return phone;
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }));
    detach = keymap.attach(window);
  });
  afterEach(async () => {
    cleanup();
    await noEntry();
    detach();
    vi.unstubAllGlobals();
  });

  function Screen({ stays = true }: { stays?: boolean }) {
    const [open, setOpen] = useState(false);
    return (
      <div>
        <main>
          <button type="button" onClick={() => setOpen(true)}>
            Show inspector
          </button>
        </main>
        {(stays || open) && (
          <ResizableAside panel={right} aria-label="Inspector" className="flex flex-col p-4 border-l" sheet={{ open, onClose: () => setOpen(false), title: 'The inspector' }}>
            <textarea aria-label="Draft" />
            <button type="button">Last</button>
          </ResizableAside>
        )}
      </div>
    );
  }

  const opener = () => screen.getByRole('button', { name: 'Show inspector' });
  const sheet = () => screen.queryByRole('dialog', { name: 'The inspector' });
  const draft = () => screen.getByLabelText<HTMLTextAreaElement>('Draft');
  /** Opens it as a person does: the button has the focus. */
  const open = async () => {
    opener().focus();
    fireEvent.click(opener());
    await waitFor(() => expect(window.history.state).toMatchObject({ oideBackSteps: 1 }));
  };
  const noEntry = () => waitFor(() => expect(window.history.state?.oideBackSteps ?? 0).toBe(0));

  it('is hidden on a phone until it opens as a dialog with a title and no resize handle', async () => {
    const { container } = render(<Screen />);
    expect(sheet()).toBeNull();
    expect(container.querySelector('aside')!.className).toBe('hidden');
    expect(screen.queryByRole('separator')).toBeNull();
    await open();
    expect(sheet()!.getAttribute('aria-modal')).toBe('true');
    expect(sheet()!.style.width).toBe('');
    expect(sheet()!.style.minWidth).toBe('');
    expect(screen.queryByRole('separator')).toBeNull();
    expect(document.activeElement).toBe(sheet());
  });

  it.each([
    ['Close', () => fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }))],
    ['Esc', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
    ['Esc in a field', () => (draft().focus(), fireEvent.keyDown(draft(), { key: 'Escape' }))],
    ['Esc with the focus outside', () => (act(() => (document.activeElement as HTMLElement).blur()), fireEvent.keyDown(document.body, { key: 'Escape' }))],
    ["the browser's Back", () => window.history.back()],
  ])('closes with %s, returns the focus and leaves no history entry', async (_, close) => {
    render(<Screen />);
    await open();
    close();
    await waitFor(() => expect(sheet()).toBeNull());
    expect(document.activeElement).toBe(opener());
    await noEntry();
    // And again: nothing is left over from the first time.
    await open();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(sheet()).toBeNull();
    await noEntry();
  });

  it('works for a panel that is there only while it is open, and when React runs effects twice', async () => {
    render(
      <StrictMode>
        <Screen stays={false} />
      </StrictMode>,
    );
    await open();
    expect(document.activeElement).toBe(sheet());
    window.history.back();
    await waitFor(() => expect(sheet()).toBeNull());
    expect(document.activeElement).toBe(opener());
    await noEntry();
  });

  it('returns the focus to the pressed button where a tap gives it none (iPhone)', async () => {
    render(<Screen />);
    fireEvent.click(opener());
    expect(document.activeElement).toBe(sheet());
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(opener());
  });

  it('keeps Tab inside', async () => {
    render(<Screen />);
    await open();
    const [close, last] = [within(sheet()!).getByRole('button', { name: 'Close' }), within(sheet()!).getByRole('button', { name: 'Last' })];
    fireEvent.keyDown(sheet()!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('keeps the draft, its field and the focus when the phone is turned and back', async () => {
    render(<Screen />);
    await open();
    const field = draft();
    field.focus();
    fireEvent.change(field, { target: { value: 'half a thought' } });

    turn(false);
    expect(sheet()).toBeNull();
    expect(aside('Inspector').style.width).toBe('340px');
    expect(handle('inspector')).toBeTruthy();
    expect(draft()).toBe(field);
    expect(document.activeElement).toBe(field);
    await noEntry();

    turn(true);
    expect(sheet()).not.toBeNull();
    expect(draft()).toBe(field);
    expect(field.value).toBe('half a thought');
    expect(document.activeElement).toBe(field);
    await waitFor(() => expect(window.history.state).toMatchObject({ oideBackSteps: 1 }));
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(document.activeElement).toBe(opener());
    // Closed, not gone.
    expect(draft()).toBe(field);
  });

  it('is an ordinary panel in a wide window, open or not', async () => {
    phone = false;
    render(<Screen />);
    fireEvent.click(opener());
    expect(sheet()).toBeNull();
    expect(aside('Inspector').className).toBe('flex flex-col p-4 border-l');
    expect(aside('Inspector').style.minWidth).toBe(`${right.min}px`);
    await drag(handle('inspector'), 1000, 900);
    expect(aside('Inspector').style.width).toBe('440px');
    expect(window.history.state?.oideBackSteps).toBeUndefined();
  });

  it('without `sheet` a phone shows the panel as before', () => {
    renderPanels();
    expect(aside('Projects').style.minWidth).toBe(`${left.min}px`);
    expect(handle('projects sidebar')).toBeTruthy();
  });
});
