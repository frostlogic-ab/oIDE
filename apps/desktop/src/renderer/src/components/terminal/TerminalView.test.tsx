// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TermSession } from '../../stores/terminals';

// xterm does not run in jsdom: a stand-in that records what the view asks of it.
const fake = vi.hoisted(() => ({
  selection: '',
  keyHandler: undefined as ((e: KeyboardEvent) => boolean) | undefined,
  pasted: [] as string[],
  calls: [] as string[],
  /** What the view sends through xterm (`input`, `paste`), as `onData` gets it. */
  onData: undefined as ((data: string) => void) | undefined,
  appCursor: false,
  buffer: 'normal' as 'normal' | 'alternate',
  mouse: 'none',
  rows: [] as Array<{ text: string; wrapped?: boolean }>,
  fits: 0,
  textarea: undefined as HTMLTextAreaElement | undefined,
}));
const invoke = vi.hoisted(() => vi.fn((command: string, _input?: unknown): Promise<unknown> => (command === 'terminal.create' ? Promise.resolve({ terminalId: 'pty-1' }) : Promise.resolve({ ok: true }))));
const COLS = 20;
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 20;
    rows = 6;
    element: HTMLElement | undefined;
    textarea: HTMLTextAreaElement | undefined;
    modes = {
      get applicationCursorKeysMode() {
        return fake.appCursor;
      },
      get mouseTrackingMode() {
        return fake.mouse;
      },
    };
    buffer = {
      active: {
        get type() {
          return fake.buffer;
        },
        viewportY: 0,
        baseY: 0,
        getLine: (y: number) => {
          const row = fake.rows[y];
          return row && { isWrapped: !!row.wrapped, translateToString: () => row.text, getCell: (x: number) => ({ getChars: () => (row.text[x] ?? '').trim() }) };
        },
      },
    };
    loadAddon() {}
    open(el: HTMLElement) {
      this.element = el;
      const screenEl = document.createElement('div');
      screenEl.className = 'xterm-screen';
      // 10px per column, 20px per row, from the window's corner.
      screenEl.getBoundingClientRect = () => new DOMRect(0, 0, 200, 120);
      this.textarea = fake.textarea = document.createElement('textarea');
      el.append(screenEl, this.textarea);
    }
    onRender() {
      return { dispose() {} };
    }
    scrollLines(n: number) {
      fake.calls.push(`scroll ${n}`);
    }
    scrollToBottom() {
      fake.calls.push('scrollToBottom');
    }
    input(data: string) {
      fake.onData?.(data);
    }
    focus() {
      fake.calls.push('focus');
    }
    write() {}
    dispose() {}
    onData(fn: (data: string) => void) {
      fake.onData = fn;
    }
    onResize() {}
    attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean) {
      fake.keyHandler = fn;
    }
    hasSelection() {
      return fake.selection !== '';
    }
    getSelection() {
      return fake.selection;
    }
    clearSelection() {
      fake.selection = '';
      fake.calls.push('clearSelection');
    }
    selectAll() {
      fake.calls.push('selectAll');
    }
    clear() {
      fake.calls.push('clear');
    }
    paste(text: string) {
      fake.pasted.push(text);
    }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() { fake.fits++; } } }));
vi.mock('../../lib/bridge', () => ({
  oide: { on: () => () => {}, invoke },
  isMac: () => false,
  isNotImplemented: () => false,
  ipcErrorMessage: String,
}));

/** The main pointer is a finger. */
let touch = false;
vi.stubGlobal('matchMedia', (query: string) => ({ matches: touch && query.includes('coarse'), addEventListener() {}, removeEventListener() {} }));
let resized: (() => void) | undefined;
vi.stubGlobal('ResizeObserver', class {
  constructor(fn: () => void) {
    resized = fn;
  }
  observe() {}
  disconnect() {}
});

const { TerminalView } = await import('./TerminalView');

const writeText = vi.fn(async (_: string) => {});
const readText = vi.fn(async () => 'echo hi\n');

beforeEach(() => {
  fake.selection = '';
  fake.pasted = [];
  fake.calls = [];
  fake.appCursor = false;
  fake.buffer = 'normal';
  fake.mouse = 'none';
  fake.rows = [];
  touch = false;
  invoke.mockClear();
  writeText.mockClear();
  readText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText, readText }, configurable: true });
});
afterEach(cleanup);

let n = 0;
const session = (): TermSession => ({ key: `t${++n}`, group: 'files', cwd: '/p', title: 'Terminal 1', kind: 'shell', status: 'running' });
const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { cancelable: true, ...init });

describe('TerminalView copy and paste', () => {
  it('Ctrl+C copies the selection (and clears it); without one it stays the interrupt', () => {
    render(<TerminalView session={session()} visible label="Terminal 1" />);
    expect(fake.keyHandler!(key({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBe(true);
    fake.selection = 'hello';
    const e = key({ key: 'c', code: 'KeyC', ctrlKey: true });
    expect(fake.keyHandler!(e)).toBe(false);
    expect(e.defaultPrevented).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
    expect(fake.calls).toContain('clearSelection');
  });

  it('Ctrl+V pastes the clipboard through xterm', async () => {
    render(<TerminalView session={session()} visible label="Terminal 1" />);
    expect(fake.keyHandler!(key({ key: 'v', code: 'KeyV', ctrlKey: true }))).toBe(false);
    await waitFor(() => expect(fake.pasted).toEqual(['echo hi\n']));
  });

  it('right-click opens Copy, Paste, Select all and Clear', async () => {
    render(<TerminalView session={session()} visible label="Terminal 1" />);
    fireEvent.contextMenu(screen.getByLabelText('Terminal 1'), { clientX: 10, clientY: 10 });
    const menu = screen.getByRole('menu', { name: 'Terminal actions' });
    expect(menu).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /^Copy/ }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Paste/ }));
    await waitFor(() => expect(fake.pasted).toEqual(['echo hi\n']));
    expect(screen.queryByRole('menu')).toBeNull();

    fake.selection = 'some output';
    fireEvent.contextMenu(screen.getByLabelText('Terminal 1'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Copy/ }));
    expect(writeText).toHaveBeenCalledWith('some output');

    fireEvent.contextMenu(screen.getByLabelText('Terminal 1'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Select all' }));
    fireEvent.contextMenu(screen.getByLabelText('Terminal 1'), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear' }));
    expect(fake.calls).toEqual(expect.arrayContaining(['selectAll', 'clear']));
  });

  it('the context-menu key opens the menu from the keyboard', () => {
    render(<TerminalView session={session()} visible label="Terminal 1" />);
    act(() => {
      fake.keyHandler!(key({ key: 'ContextMenu' }));
    });
    expect(screen.getByRole('menu', { name: 'Terminal actions' })).toBeTruthy();
  });
});

/** A terminal by touch, with its pty running. */
async function openByTouch(): Promise<void> {
  touch = true;
  render(<TerminalView session={{ ...session(), status: 'starting' }} visible label="Terminal 1" />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('terminal.create', expect.anything()));
  await act(async () => {});
  fake.calls = [];
}
const bar = () => screen.getByRole('group', { name: 'Terminal keys' });
const press = (name: string) => fireEvent.click(within(bar()).getByRole('button', { name }));
const written = () => invoke.mock.calls.filter(([c]) => c === 'terminal.write').map(([, i]) => (i as { data: string }).data);
/** All that has reached the program so far. */
const sent = async () => {
  await act(async () => {});
  return written().join('');
};
const opened = () => invoke.mock.calls.filter(([c]) => c === 'shell.openLink').map(([, i]) => i);
const noClipboard = () => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });

describe('TerminalView by touch: the key bar', () => {
  it('is not there with a mouse, and what is typed goes out as it is', async () => {
    render(<TerminalView session={{ ...session(), status: 'starting' }} visible label="Terminal 1" />);
    await act(async () => {});
    expect(screen.queryByRole('group', { name: 'Terminal keys' })).toBeNull();
    act(() => fake.onData!('c'));
    expect(await sent()).toBe('c');
  });

  it('sends the bytes of the real keys', async () => {
    await openByTouch();
    for (const name of ['Esc', 'Tab', 'Up arrow', 'Down arrow', 'Right arrow', 'Left arrow', 'Enter', 'Ctrl+C']) press(name);
    expect(await sent()).toBe('\x1b\t\x1b[A\x1b[B\x1b[C\x1b[D\r\x03');
  });

  it('sends one write at a time: in web mode a second request could overtake the first', async () => {
    await openByTouch();
    let arrived: (v: unknown) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise((r) => (arrived = r)));
    for (const char of 'ls') act(() => fake.onData!(char));
    press('Enter');
    expect(written()).toEqual(['l']);
    await act(async () => arrived({ ok: true }));
    expect(written()).toEqual(['l', 's\r']);
  });

  it("the arrows follow the program's application cursor mode", async () => {
    await openByTouch();
    fake.appCursor = true;
    for (const name of ['Up arrow', 'Down arrow', 'Right arrow', 'Left arrow']) press(name);
    expect(await sent()).toBe('\x1bOA\x1bOB\x1bOC\x1bOD');
  });

  it('moves no focus: the keyboard stays open', async () => {
    await openByTouch();
    // `false`: the default action, which moves the focus, was prevented.
    expect(fireEvent.mouseDown(within(bar()).getByRole('button', { name: 'Tab' }))).toBe(false);
    press('Tab');
    expect(fake.calls).not.toContain('focus');
  });

  it('Ctrl counts for the next key only', async () => {
    await openByTouch();
    const ctrl = () => screen.getByRole('button', { name: 'Ctrl' }).getAttribute('aria-pressed');
    press('Ctrl');
    expect(ctrl()).toBe('true');
    // An answer of the terminal itself (its focus report) is no key.
    act(() => fake.onData!('\x1b[I'));
    expect(ctrl()).toBe('true');
    act(() => fake.onData!('r'));
    expect(ctrl()).toBe('false');
    act(() => fake.onData!('r'));
    expect(await sent()).toBe('\x1b[I\x12r');

    press('Ctrl');
    press('Right arrow');
    expect(ctrl()).toBe('false');
    press('Ctrl');
    press('Ctrl');
    act(() => fake.onData!('x'));
    expect(await sent()).toBe('\x1b[I\x12r\x1b[1;5Cx');
  });

  it('a word an Android keyboard is still composing: Ctrl takes its next letter at once, a bar key lets it go first', async () => {
    await openByTouch();
    const compose = (type: string, data: string) => act(() => void fake.textarea!.dispatchEvent(new CompositionEvent(type, { data })));
    compose('compositionupdate', 'l');
    compose('compositionupdate', 'ls');
    press('Enter');
    expect(await sent()).toBe('ls\r');
    press('Ctrl');
    compose('compositionupdate', 'lsc');
    compose('compositionupdate', 'lsca');
    compose('compositionend', 'lsca');
    // xterm sends the whole word when it ends: only what has not gone out yet goes on.
    act(() => fake.onData!('lsca'));
    expect(await sent()).toBe('ls\r\x03a');
  });
});

describe('TerminalView by touch: copy and paste', () => {
  it('Copy takes the selection, else the visible text', async () => {
    await openByTouch();
    fake.rows = [{ text: '' }, { text: '$ echo a long line t' }, { text: 'hat wraps', wrapped: true }, { text: 'done' }, { text: '' }];
    press('Copy');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('$ echo a long line that wraps\ndone'));
    fake.selection = 'only this';
    press('Copy');
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('only this'));
    expect(await within(bar()).findByText('Copied')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Paste reads the clipboard', async () => {
    await openByTouch();
    press('Paste');
    await waitFor(() => expect(fake.pasted).toEqual(['echo hi\n']));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['the page has none (no HTTPS)', noClipboard],
    ['the browser refuses it', () => readText.mockRejectedValueOnce(new Error('denied'))],
  ])('Paste opens a box to paste into when %s', async (_why, without) => {
    await openByTouch();
    without();
    press('Paste');
    const dialog = await screen.findByRole('dialog', { name: 'Paste into the terminal' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Text to paste' }), { target: { value: 'code-123' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Paste' }));
    expect(fake.pasted).toEqual(['code-123']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Copy shows the text selected when the page has no clipboard', async () => {
    await openByTouch();
    noClipboard();
    fake.rows = [{ text: 'some output' }];
    press('Copy');
    const field = within(await screen.findByRole('dialog', { name: 'Copy from the terminal' })).getByRole<HTMLTextAreaElement>('textbox', { name: 'Text to copy' });
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('some output');
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Copy' }));
    expect(execCommand).toHaveBeenCalledWith('copy');
  });
});

describe('TerminalView by touch: links and size', () => {
  // Broken at the width by the program itself, as claude does.
  const url = 'https://claude.ai/oauth/authorize?code=true&state=abc';
  const rows = [{ text: 'Use the URL below:' }, ...[0, 1, 2].map((i) => ({ text: url.slice(i * COLS, (i + 1) * COLS) })), { text: '' }, { text: 'Paste code here >' }];
  const tap = (x: number, y: number) => {
    const at = { clientX: x, clientY: y };
    const target = document.querySelector('.xterm-screen')!;
    const kept = fireEvent.mouseDown(target, at);
    fireEvent.mouseUp(target, at);
    fireEvent.click(target, at);
    return kept;
  };

  it('a tap on any row of a wrapped link opens the whole link, and no keyboard', async () => {
    await openByTouch();
    fake.rows = rows;
    expect(tap(55, 65)).toBe(false);
    expect(opened()).toEqual([{ url, from: 'terminal' }]);
    // Beside the link, and on other text: xterm's own tap.
    expect(tap(195, 65)).toBe(true);
    expect(tap(15, 5)).toBe(true);
    expect(opened()).toHaveLength(1);
  });

  it('Copy link in the bar and in the long-press menu gives one link', async () => {
    fake.rows = rows;
    await openByTouch();
    fireEvent.click(await within(bar()).findByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(url));
    writeText.mockClear();
    fireEvent.contextMenu(document.querySelector('.xterm-screen')!, { clientX: 55, clientY: 45 });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Copy link/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(url));
  });

  it('with a mouse a click on a link stays with xterm', () => {
    render(<TerminalView session={session()} visible label="Terminal 1" />);
    fake.rows = rows;
    expect(tap(55, 65)).toBe(true);
    expect(opened()).toEqual([]);
  });

  it("refits when its room changes, with the cursor's line in view", async () => {
    await openByTouch();
    const before = fake.fits;
    act(() => resized!());
    expect(fake.fits).toBe(before + 1);
    expect(fake.calls).toContain('scrollToBottom');
  });
});

describe('TerminalView by touch: swipes', () => {
  const screenEl = () => document.querySelector<HTMLElement>('.xterm-screen')!;
  /** A finger goes through these points. Returns whether the browser may make a click of it. */
  const swipe = (points: Array<[x: number, y: number]>, on: Element = screenEl()): boolean => {
    const at = ([clientX, clientY]: [number, number]) => ({ touches: [{ clientX, clientY }] });
    fireEvent.touchStart(on, at(points[0]!));
    for (const p of points.slice(1)) fireEvent.touchMove(on, at(p));
    return fireEvent.touchEnd(on, { touches: [] });
  };
  /** The turns of the wheel xterm gets. */
  const wheel = () => {
    const turns: number[] = [];
    screenEl().parentElement!.addEventListener('wheel', (e) => turns.push(e.deltaY));
    return turns;
  };

  it('the scrollback goes with the finger, one line for each row of its way, and no click follows', async () => {
    await openByTouch();
    const turns = wheel();
    // 20px a row: 50px are two rows, and with the 10px left the next 10px are the third.
    expect(swipe([[50, 10], [50, 60], [50, 70], [50, 30]])).toBe(false);
    expect(fake.calls).toEqual(['scroll -2', 'scroll -1', 'scroll 2']);
    expect(turns).toEqual([]);
  });

  it('goes on when xterm draws the row under the finger anew', async () => {
    await openByTouch();
    const row = screenEl().appendChild(document.createElement('div'));
    fireEvent.touchStart(row, { touches: [{ clientX: 50, clientY: 10 }] });
    row.remove();
    fireEvent.touchMove(row, { touches: [{ clientX: 50, clientY: 50 }] });
    expect(fake.calls).toEqual(['scroll -2']);
  });

  it('a tap, a swipe sideways, two fingers and a drag of the scrollbar scroll nothing', async () => {
    await openByTouch();
    expect(swipe([[50, 10], [52, 18]])).toBe(true);
    expect(swipe([[50, 10], [90, 20], [90, 90]])).toBe(true);
    fireEvent.touchStart(screenEl(), { touches: [{ clientX: 50, clientY: 10 }, { clientX: 90, clientY: 10 }] });
    fireEvent.touchMove(screenEl(), { touches: [{ clientX: 50, clientY: 90 }, { clientX: 90, clientY: 90 }] });
    const scrollbar = screenEl().appendChild(document.createElement('div'));
    scrollbar.className = 'scrollbar';
    swipe([[195, 10], [195, 90]], scrollbar);
    expect(fake.calls).toEqual([]);
  });

  it('a finger that moves on after its long press opened the menu scrolls nothing', async () => {
    await openByTouch();
    fireEvent.touchStart(screenEl(), { touches: [{ clientX: 50, clientY: 10 }] });
    fireEvent.contextMenu(screenEl(), { clientX: 50, clientY: 10 });
    fireEvent.touchMove(screenEl(), { touches: [{ clientX: 50, clientY: 90 }] });
    expect(screen.getByRole('menu', { name: 'Terminal actions' })).toBeTruthy();
    expect(fake.calls).toEqual([]);
  });

  it('a full-screen program gets the wheel: a turn for each row, or for every three when it hears the mouse', async () => {
    await openByTouch();
    fake.buffer = 'alternate';
    const turns = wheel();
    swipe([[50, 90], [50, 30]]);
    expect(turns).toEqual([1, 1, 1]);
    fake.mouse = 'vt200';
    swipe([[50, 10], [50, 70]]);
    expect(turns).toEqual([1, 1, 1, -1]);
    expect(fake.calls).toEqual([]);
  });

  it('with a mouse as the main pointer a finger changes nothing', () => {
    render(<TerminalView session={session()} visible label="Terminal 1" />);
    fake.calls = [];
    expect(swipe([[50, 10], [50, 90]])).toBe(true);
    expect(fake.calls).toEqual([]);
  });
});
