// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
