// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LONG_PRESS_MS } from './longPress.js';
import { useContextMenu, type ContextMenuVia } from './useContextMenu.js';

function Row({ onOpen, keyOffset, onParentKey }: { onOpen?: (via: ContextMenuVia, target: string | undefined) => void; keyOffset?: number; onParentKey?: (key: string) => void }) {
  const cm = useContextMenu<string>({ onOpen, keyOffset });
  return createElement(
    'div',
    { onKeyDown: (e: { key: string }) => onParentKey?.(e.key) },
    createElement('button', { type: 'button', className: cm.open ? 'bg-selected' : '', ...cm.bind('row-1') }, 'index.ts'),
    cm.menu((t) => [{ id: 'open', label: `Open ${t}`, onSelect: () => undefined }], 'Actions for index.ts'),
  );
}

const rect = { left: 40, top: 100, right: 240, bottom: 124, width: 200, height: 24, x: 40, y: 100, toJSON: () => ({}) };
const mount = (props: Parameters<typeof Row>[0] = {}) => {
  render(createElement(Row, props));
  const row = screen.getByRole('button', { name: 'index.ts' });
  row.getBoundingClientRect = () => rect as DOMRect;
  return row;
};
const menu = () => screen.queryByRole('menu', { name: 'Actions for index.ts' });

describe('useContextMenu', () => {
  afterEach(cleanup);

  it('a right click opens the menu at the pointer and marks the row', () => {
    const onOpen = vi.fn();
    const row = mount({ onOpen });
    expect(menu()).toBeNull();
    const ev = fireEvent.contextMenu(row, { clientX: 70, clientY: 110 });
    expect(ev).toBe(false); // preventDefault: no native menu
    const m = menu()!;
    expect(m.style.left).toBe('70px');
    expect(m.style.top).toBe('110px');
    expect(screen.getByRole('menuitem', { name: 'Open row-1' })).toBeTruthy();
    expect(row.className).toContain('bg-selected');
    expect(onOpen).toHaveBeenCalledWith('pointer', 'row-1');
  });

  it.each([
    ['the Menu key', { key: 'ContextMenu' }],
    ['Shift+F10', { key: 'F10', shiftKey: true }],
  ])('%s opens it under the element', (_name, key) => {
    const onOpen = vi.fn();
    const row = mount({ onOpen, keyOffset: 24 });
    fireEvent.keyDown(row, key);
    const m = menu()!;
    expect(m.style.left).toBe('64px');
    expect(m.style.top).toBe('124px');
    expect(onOpen).toHaveBeenCalledWith('key', 'row-1');
  });

  it('opens 12px in by default, and ignores other keys (F10 without Shift)', () => {
    const row = mount();
    fireEvent.keyDown(row, { key: 'F10' });
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(menu()).toBeNull();
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    expect(menu()!.style.left).toBe('52px');
  });

  it('lets the key bubble on to a parent key handler (it only prevents the default)', () => {
    const onParentKey = vi.fn();
    const row = mount({ onParentKey });
    const ev = fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    expect(ev).toBe(false);
    expect(menu()).toBeTruthy();
    expect(onParentKey).toHaveBeenCalledWith('F10');
  });

  it('Esc closes it and gives focus back to the element', () => {
    const row = mount();
    row.focus();
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    const item = screen.getByRole('menuitem', { name: 'Open row-1' });
    expect(document.activeElement).toBe(item);
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(row);
    expect(row.className).not.toContain('bg-selected');
  });
});

describe('useContextMenu by touch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const at = (clientX: number, clientY: number) => ({ touches: [{ clientX, clientY }] });
  const hold = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  it('gives the focus back without a scroll: a long press leaves it where it was, maybe far from the finger', () => {
    const row = mount();
    row.focus();
    const focus = vi.spyOn(row, 'focus');
    fireEvent.contextMenu(row, { clientX: 70, clientY: 110 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open row-1' }));
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    expect(document.activeElement).toBe(row);
  });

  it('a long press opens the menu at the finger, and lifting it does not click', () => {
    const onOpen = vi.fn();
    const row = mount({ onOpen });
    fireEvent.touchStart(row, at(70, 110));
    hold(LONG_PRESS_MS - 1);
    expect(menu()).toBeNull();
    hold(1);
    expect(menu()!.style.left).toBe('70px');
    expect(menu()!.style.top).toBe('110px');
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('touch', 'row-1');
    // A cancelled touchend is what keeps the browser from sending a click.
    expect(fireEvent.touchEnd(row)).toBe(false);
    expect(menu()).toBeTruthy();
  });

  it('a short tap opens nothing and still clicks', () => {
    const row = mount();
    fireEvent.touchStart(row, at(70, 110));
    hold(200);
    expect(fireEvent.touchEnd(row)).toBe(true);
    hold(1000);
    expect(menu()).toBeNull();
  });

  it('a scroll, a second finger or a cancelled touch opens nothing', () => {
    const row = mount();
    fireEvent.touchStart(row, at(70, 110));
    fireEvent.touchMove(row, at(70, 125));
    hold(1000);
    fireEvent.touchEnd(row);
    fireEvent.touchStart(row, at(70, 110));
    fireEvent.touchStart(row, { touches: [{ clientX: 70, clientY: 110 }, { clientX: 90, clientY: 110 }] });
    hold(1000);
    fireEvent.touchEnd(row);
    fireEvent.touchStart(row, at(70, 110));
    fireEvent.touchCancel(row);
    hold(1000);
    expect(menu()).toBeNull();
  });

  it('a finger that trembles still holds', () => {
    const row = mount();
    fireEvent.touchStart(row, at(70, 110));
    fireEvent.touchMove(row, at(74, 113));
    hold(LONG_PRESS_MS);
    expect(menu()).toBeTruthy();
  });

  it("opens once when the browser sends its own contextmenu too (Android), before, after or once the finger lifts", () => {
    const onOpen = vi.fn();
    const row = mount({ onOpen });
    // Before.
    fireEvent.touchStart(row, at(70, 110));
    hold(400);
    fireEvent.contextMenu(row, { clientX: 70, clientY: 110 });
    hold(1000);
    expect(fireEvent.touchEnd(row)).toBe(false);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('touch', 'row-1');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    hold(1000);
    // After, and when it lifts.
    fireEvent.touchStart(row, at(70, 110));
    hold(LONG_PRESS_MS);
    expect(fireEvent.contextMenu(row)).toBe(false);
    fireEvent.touchEnd(row);
    expect(fireEvent.contextMenu(row)).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(2);
    // A right click later is a new one.
    hold(1000);
    fireEvent.contextMenu(row);
    expect(onOpen).toHaveBeenLastCalledWith('pointer', 'row-1');
  });

  it('while the finger that opened it is down, nothing is selected or dragged', () => {
    const row = mount();
    fireEvent.touchStart(row, at(70, 110));
    const selects = () => fireEvent(row, new Event('selectstart', { bubbles: true, cancelable: true }));
    expect(selects()).toBe(true);
    hold(LONG_PRESS_MS);
    expect(selects()).toBe(false);
    expect(fireEvent.dragStart(row)).toBe(false);
    expect(document.documentElement.className).toContain('oide-long-press');
    fireEvent.touchEnd(row);
    expect(selects()).toBe(true);
    expect(document.documentElement.className).not.toContain('oide-long-press');
  });

  it('leaves a long press in a field to the browser', () => {
    const row = mount();
    const field = row.appendChild(document.createElement('input'));
    fireEvent.touchStart(field, at(70, 110));
    hold(1000);
    expect(menu()).toBeNull();
  });

  it('stays open through the scroll and resize its own opening causes; a touch outside closes it', () => {
    const row = mount();
    fireEvent.touchStart(row, at(70, 110));
    hold(LONG_PRESS_MS);
    fireEvent.touchEnd(row);
    fireEvent.scroll(document);
    fireEvent(window, new Event('resize'));
    expect(menu()).toBeTruthy();
    fireEvent.touchStart(menu()!, at(75, 115));
    expect(menu()).toBeTruthy();
    fireEvent.touchStart(document.body, at(300, 500));
    expect(menu()).toBeNull();
  });

  it('stays inside the window when the phone is turned under it', () => {
    const row = mount();
    fireEvent.touchStart(row, at(70, 600));
    hold(LONG_PRESS_MS);
    fireEvent.touchEnd(row);
    expect(menu()!.style.top).toBe('600px');
    vi.stubGlobal('innerHeight', 390);
    fireEvent(window, new Event('resize'));
    expect(parseFloat(menu()!.style.top)).toBeLessThan(390);
  });

  it('with a mouse a scroll or a resize still closes it', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const row = mount();
    fireEvent.contextMenu(row);
    fireEvent.scroll(document);
    expect(menu()).toBeNull();
    fireEvent.contextMenu(row);
    fireEvent(window, new Event('resize'));
    expect(menu()).toBeNull();
  });
});
