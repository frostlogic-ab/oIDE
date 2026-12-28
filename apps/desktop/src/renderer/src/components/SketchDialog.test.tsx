// @vitest-environment jsdom
/**
 * Sketch (SketchButton in Attachments.tsx, SketchDialog.tsx): the canvas opens from the button,
 * Attach sketch adds one PNG through the attachment state, Esc and Cancel ask before throwing a drawing
 * away, the scrim never closes it, and Edit sketch reopens the stored scene and replaces the image.
 * Excalidraw is replaced with a light stub (as in screens/Artifacts/Editors.test.tsx): it reports its
 * scene through `onChange` and `excalidrawAPI`, and "Draw a rectangle" adds an element.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTACHMENT_LIMITS, type MessageAttachment } from '@oide/protocol';
import { stubMedia } from '../lib/mediaTestHelper';

vi.mock('../lib/bridge', () => ({
  oide: { invoke: vi.fn() },
  invokeOr: async (_c: string, _a: unknown, fallback: unknown) => fallback,
  ipcErrorMessage: (e: unknown) => String(e),
  modEnterLabel: () => 'Ctrl+Enter',
}));
const tracked = vi.hoisted(() => ({ attached: vi.fn(), discarded: vi.fn() }));
vi.mock('../lib/telemetry', () => ({ trackSketchAttached: tracked.attached, trackSketchDiscarded: tracked.discarded }));
vi.mock('../screens/Artifacts/excalidraw-env', () => ({}));
vi.mock('@excalidraw/excalidraw/index.css', () => ({}));

interface StubElement {
  id: string;
  type: string;
  version: number;
  isDeleted: boolean;
}
const appState = vi.hoisted(() => ({
  current: {
    selectedElementIds: {} as Record<string, true>,
    activeTool: { type: 'selection' },
    editingTextElement: null,
    newElement: null,
    multiElement: null,
    editingLinearElement: null,
    contextMenu: null,
    openMenu: null,
    openDialog: null,
    openPopup: null,
  },
}));
const exportToBlob = vi.hoisted(() =>
  vi.fn(async ({ elements, getDimensions }: { elements: StubElement[]; getDimensions: (w: number, h: number) => unknown }) => {
    getDimensions(400, 300);
    return new Blob([`png:${elements.map((e) => `${e.id}@${e.version}`).join(',')}`], { type: 'image/png' });
  }),
);

vi.mock('@excalidraw/excalidraw', async () => {
  const React = await import('react');
  let n = 0;
  function Excalidraw(p: {
    initialData: { elements?: StubElement[]; appState: { activeTool: { type: string } } };
    onChange: (els: StubElement[], a: unknown, f: unknown) => void;
    excalidrawAPI: (api: unknown) => void;
  }) {
    const [elements, setElements] = React.useState<StubElement[]>(() => p.initialData.elements ?? []);
    const ref = React.useRef(elements);
    ref.current = elements;
    React.useEffect(() => {
      appState.current.activeTool = { type: p.initialData.appState.activeTool.type };
      p.excalidrawAPI({ getSceneElements: () => ref.current, getFiles: () => ({}), getAppState: () => appState.current });
      p.onChange(ref.current, appState.current, {});
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const draw = () => {
      const next = [...ref.current, { id: `el-${++n}`, type: 'rectangle', version: 1, isDeleted: false }];
      ref.current = next;
      setElements(next);
      p.onChange(next, appState.current, {});
    };
    return (
      <div className="excalidraw" data-testid="sketch-canvas" tabIndex={0}>
        <span data-testid="scene">{elements.map((e) => e.id).join(',')}</span>
        <button type="button" onClick={draw}>
          Draw a rectangle
        </button>
      </div>
    );
  }
  const MainMenu = Object.assign(() => null, { DefaultItems: { ClearCanvas: () => null, Help: () => null } });
  return {
    Excalidraw,
    MainMenu,
    exportToBlob,
    hashElementsVersion: (els: StubElement[]) => els.map((e) => `${e.id}:${e.version}`).join('|'),
    restoreElements: (els: StubElement[]) => els,
  };
});

const { AttachmentTray, SketchButton, useAttachments } = await import('./Attachments');

let latest: ReturnType<typeof useAttachments> | null = null;

function Harness({ preset = [] }: { preset?: MessageAttachment[] }) {
  const atts = useAttachments();
  latest = atts;
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (!seeded && preset.length) atts.add(preset);
    setSeeded(true);
  }, [seeded]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <AttachmentTray state={atts} />
      <SketchButton state={atts} surface="focus" />
    </div>
  );
}

async function openSketch(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole('button', { name: 'Sketch' }));
  return screen.findByRole('dialog', { name: 'Sketch' });
}

async function attachOne(): Promise<void> {
  const dialog = await openSketch();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Draw a rectangle' }));
  fireEvent.click(within(dialog).getByRole('button', { name: /Attach sketch/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

const images = () => latest!.attachments.filter((a) => a.kind === 'image');

beforeEach(() => {
  tracked.attached.mockClear();
  tracked.discarded.mockClear();
  exportToBlob.mockClear();
});
afterEach(() => {
  cleanup();
  latest = null;
});

describe('Sketch dialog', () => {
  it('opens from the Sketch button with Attach sketch disabled until something is drawn', async () => {
    render(<Harness />);
    const button = screen.getByRole('button', { name: 'Sketch' });
    expect(button.getAttribute('title')).toBe('Sketch: draw something and attach it as an image');
    const dialog = await openSketch();
    const attach = within(dialog).getByRole('button', { name: /Attach sketch/ });
    expect(attach).toHaveProperty('disabled', true);
    expect(within(dialog).getByText('Draw something first.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Draw a rectangle' }));
    expect(attach).toHaveProperty('disabled', false);
    expect(within(dialog).queryByText('Draw something first.')).toBeNull();
  });

  it('attaches one image/png named sketch.png through the state', async () => {
    render(<Harness />);
    await attachOne();
    expect(latest!.attachments).toHaveLength(1);
    expect(latest!.attachments[0]).toMatchObject({ kind: 'image', mediaType: 'image/png', name: 'sketch.png' });
    expect(exportToBlob).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'image/png', appState: expect.objectContaining({ exportBackground: true, viewBackgroundColor: '#ffffff' }) }));
    // The tray shows it with its thumbnail and Edit sketch.
    expect(screen.getByRole('button', { name: 'Edit sketch.png' }).querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(screen.getByRole('button', { name: 'Edit sketch' })).toBeTruthy();
    expect(tracked.attached).toHaveBeenCalledWith('focus', 1, false);
  });

  it('names a second sketch sketch-2.png', async () => {
    render(<Harness />);
    await attachOne();
    await attachOne();
    expect(images().map((a) => a.name)).toEqual(['sketch.png', 'sketch-2.png']);
  });

  it('attaches with Ctrl+Enter', async () => {
    render(<Harness />);
    const dialog = await openSketch();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Draw a rectangle' }));
    fireEvent.keyDown(within(dialog).getByTestId('sketch-canvas'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(latest!.attachments).toHaveLength(1);
  });

  it('closes at once on Esc when nothing was drawn', async () => {
    render(<Harness />);
    const dialog = await openSketch();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tracked.discarded).not.toHaveBeenCalled();
  });

  it('asks before discarding a drawing on Esc: Keep drawing keeps it, Discard throws it away', async () => {
    render(<Harness />);
    const dialog = await openSketch();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Draw a rectangle' }));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    const confirm = screen.getByRole('dialog', { name: 'Discard this sketch?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep drawing' }));
    expect(screen.queryByRole('dialog', { name: 'Discard this sketch?' })).toBeNull();
    expect(screen.getByTestId('scene').textContent).not.toBe('');

    // Esc in the canvas with nothing selected (Excalidraw has nothing to cancel) asks too; Cancel as well.
    fireEvent.keyDown(screen.getByTestId('sketch-canvas'), { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Discard this sketch?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(latest!.attachments).toHaveLength(0);
    expect(tracked.discarded).toHaveBeenCalledWith('focus');
  });

  it('leaves Esc in the canvas to Excalidraw while something is selected', async () => {
    render(<Harness />);
    const dialog = await openSketch();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Draw a rectangle' }));
    appState.current.selectedElementIds = { 'el-x': true };
    try {
      fireEvent.keyDown(screen.getByTestId('sketch-canvas'), { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: 'Discard this sketch?' })).toBeNull();
      expect(screen.getByRole('dialog', { name: 'Sketch' })).toBeTruthy();
    } finally {
      appState.current.selectedElementIds = {};
    }
  });

  it('Cancel with a drawing asks too', async () => {
    render(<Harness />);
    const dialog = await openSketch();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Draw a rectangle' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('dialog', { name: 'Discard this sketch?' })).toBeTruthy();
  });

  it('does not close on a press on the scrim', async () => {
    render(<Harness />);
    const dialog = await openSketch();
    const scrim = dialog.parentElement!;
    fireEvent.mouseDown(scrim);
    fireEvent.click(scrim);
    expect(screen.getByRole('dialog', { name: 'Sketch' })).toBeTruthy();
  });
});

describe('Sketch dialog events', () => {
  it('end at the dialog for the host around the prompt input, but still reach window and document natively', async () => {
    const host = { click: vi.fn(), pointer: vi.fn(), key: vi.fn(), paste: vi.fn(), focus: vi.fn() };
    const native = { click: vi.fn(), pointer: vi.fn(), paste: vi.fn(), key: vi.fn() };
    const listeners: Array<[string, (e: Event) => void]> = [
      ['click', native.click],
      ['pointerdown', native.pointer],
      ['paste', native.paste],
      ['keydown', native.key],
    ];
    for (const [type, fn] of listeners) document.addEventListener(type, fn);
    try {
      render(
        <div onClick={host.click} onPointerDown={host.pointer} onKeyDown={host.key} onPaste={host.paste} onFocus={host.focus}>
          <Harness />
        </div>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Sketch' }));
      host.click.mockClear();
      host.focus.mockClear();
      const dialog = await screen.findByRole('dialog', { name: 'Sketch' });
      native.click.mockClear();
      fireEvent.click(within(dialog).getByText('Draw something first.'));
      const canvas = within(dialog).getByTestId('sketch-canvas');
      fireEvent.pointerDown(canvas);
      fireEvent.paste(canvas, { clipboardData: { files: [], types: ['text/plain'], getData: () => 'x' } });
      fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Cancel' }), { key: 'a' });
      act(() => within(dialog).getByRole('button', { name: 'Cancel' }).focus());
      expect(host.click).not.toHaveBeenCalled();
      expect(host.pointer).not.toHaveBeenCalled();
      expect(host.key).not.toHaveBeenCalled();
      expect(host.paste).not.toHaveBeenCalled();
      expect(host.focus).not.toHaveBeenCalled();
      // Excalidraw and its popovers listen on window and document (pointer, paste, keys): they still hear them.
      expect(native.click).toHaveBeenCalled();
      expect(native.pointer).toHaveBeenCalled();
      expect(native.paste).toHaveBeenCalled();
      expect(native.key).toHaveBeenCalled();
    } finally {
      for (const [type, fn] of listeners) document.removeEventListener(type, fn);
    }
  });
});

describe('Edit sketch', () => {
  it('reopens the stored scene and replaces the image: still one attachment', async () => {
    render(<Harness />);
    await attachOne();
    const before = images()[0]!;
    const key = latest!.items[0]!.key;
    const firstScene = latest!.sketches[key]!.elements.map((e) => (e as StubElement).id);
    expect(firstScene).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Edit sketch' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit sketch' });
    expect(within(dialog).getByTestId('scene').textContent).toBe(firstScene.join(','));
    // Unchanged: nothing to lose, Esc closes at once.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    // The thumbnail opens it too.
    fireEvent.click(screen.getByRole('button', { name: 'Edit sketch.png' }));
    const again = await screen.findByRole('dialog', { name: 'Edit sketch' });
    fireEvent.click(within(again).getByRole('button', { name: 'Draw a rectangle' }));
    fireEvent.click(within(again).getByRole('button', { name: /Attach sketch/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(latest!.attachments).toHaveLength(1);
    const after = images()[0]!;
    expect(after.name).toBe('sketch.png');
    expect(after.dataBase64).not.toBe(before.dataBase64);
    expect(latest!.items[0]!.key).toBe(key);
    expect(latest!.sketches[key]!.elements).toHaveLength(2);
    expect(tracked.attached).toHaveBeenLastCalledWith('focus', 2, true);
  });

  it('asks before discarding changes to an attached sketch, and keeps the attachment as it was', async () => {
    render(<Harness />);
    await attachOne();
    const before = images()[0]!.dataBase64;
    fireEvent.click(screen.getByRole('button', { name: 'Edit sketch' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit sketch' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Draw a rectangle' }));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Discard these changes?' })).getByRole('button', { name: 'Discard' }));
    expect(images()[0]!.dataBase64).toBe(before);
  });

  it('removing the attachment forgets its scene', async () => {
    render(<Harness />);
    await attachOne();
    expect(Object.keys(latest!.sketches)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove sketch.png' }));
    expect(latest!.attachments).toHaveLength(0);
    expect(latest!.sketches).toEqual({});
  });

  it('a plain image keeps its preview, not Edit sketch', async () => {
    render(<Harness preset={[{ kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=', name: 'shot.png' }]} />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Preview shot.png' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit sketch' })).toBeNull();
  });
});

describe('Sketch button', () => {
  it(`is disabled at ${ATTACHMENT_LIMITS.count} attachments, with the reason`, async () => {
    const files: MessageAttachment[] = Array.from({ length: ATTACHMENT_LIMITS.count }, (_, i) => ({ kind: 'file', path: `/tmp/f${i}.txt`, name: `f${i}.txt`, size: 1 }));
    render(<Harness preset={files} />);
    await act(async () => {});
    const button = screen.getByRole('button', { name: 'Sketch' });
    expect(button).toHaveProperty('disabled', true);
    expect(button.getAttribute('title')).toBe(`At most ${ATTACHMENT_LIMITS.count} attachments per message: remove one to add a sketch.`);
    expect(button.parentElement?.getAttribute('title')).toBe(button.getAttribute('title'));
  });
});

describe('the tool a sketch starts with', () => {
  afterEach(() => vi.unstubAllGlobals());
  const tool = () => appState.current.activeTool.type;
  const canvasEsc = () => fireEvent.keyDown(screen.getByTestId('sketch-canvas'), { key: 'Escape' });

  it('is the selection tool with a mouse, also in a narrow window', async () => {
    render(<Harness />);
    await openSketch();
    expect(tool()).toBe('selection');
    cleanup();
    stubMedia({ phone: true });
    render(<Harness />);
    await openSketch();
    expect(tool()).toBe('selection');
  });

  it('is the pen by touch for a new sketch, and the selection tool for an existing one', async () => {
    stubMedia({ touch: true });
    render(<Harness />);
    await openSketch();
    expect(tool()).toBe('freedraw');
    fireEvent.click(screen.getByRole('button', { name: 'Draw a rectangle' }));
    fireEvent.click(screen.getByRole('button', { name: /Attach sketch/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Edit sketch' }));
    await screen.findByRole('dialog', { name: 'Edit sketch' });
    expect(tool()).toBe('selection');
  });

  it('does not keep Esc in the canvas from closing: at once when empty, with the question after a stroke', async () => {
    stubMedia({ touch: true });
    render(<Harness />);
    await openSketch();
    canvasEsc();
    expect(screen.queryByRole('dialog')).toBeNull();
    await openSketch();
    fireEvent.click(screen.getByRole('button', { name: 'Draw a rectangle' }));
    canvasEsc();
    expect(screen.getByRole('dialog', { name: 'Discard this sketch?' })).toBeTruthy();
  });

  it('leaves Esc to Excalidraw while the person has picked another tool, and the pen too with a mouse', async () => {
    stubMedia({ touch: true });
    render(<Harness />);
    await openSketch();
    appState.current.activeTool = { type: 'rectangle' };
    canvasEsc();
    expect(screen.getByRole('dialog', { name: 'Sketch' })).toBeTruthy();
    cleanup();
    vi.unstubAllGlobals();
    render(<Harness />);
    await openSketch();
    appState.current.activeTool = { type: 'freedraw' };
    canvasEsc();
    expect(screen.getByRole('dialog', { name: 'Sketch' })).toBeTruthy();
  });
});

describe('Sketch on a phone', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('covers the window, without the key hint, and can be attached and closed by tapping', async () => {
    stubMedia({ phone: true, touch: true });
    render(<Harness />);
    let dialog = await openSketch();
    // The real size is measured in e2e/phone-focus.spec.ts.
    for (const c of ['phone:fixed', 'phone:top-(--app-top)', 'phone:h-(--app-height)']) expect(dialog.className).toContain(c);
    expect(within(dialog).getByRole('button', { name: /^Attach sketch/ }).textContent).toBe('Attach sketch');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    dialog = await openSketch();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Draw a rectangle' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Attach sketch' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(images()).toHaveLength(1);
  });
});
