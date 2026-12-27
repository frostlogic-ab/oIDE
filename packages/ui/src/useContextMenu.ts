import { createElement, useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react';
import { ContextMenu, type ContextMenuEntry } from './ContextMenu.js';
import { isTouchContextMenu, watchLongPress } from './longPress.js';
import { isTouch } from './touch.js';

/** How a right-click menu was opened: the pointer (right click), a finger (long press) or the keyboard (Menu key, Shift+F10). */
export type ContextMenuVia = 'pointer' | 'touch' | 'key';

export interface UseContextMenuOptions<T> {
  /** Called each time the menu opens (telemetry: `trackContextMenuOpened(surface, via)`). */
  onOpen?: (via: ContextMenuVia, target: T | undefined) => void;
  /** From the keyboard the menu opens under the element, this many px right of its left edge (12–24). */
  keyOffset?: number;
}

/** The handlers a right-clickable element spreads: `<div {...cm.bind(row)}>`. */
export interface ContextMenuBinding {
  onContextMenu: (e: MouseEvent<Element>) => void;
  onKeyDown: (e: KeyboardEvent<Element>) => void;
}

export interface UseContextMenu<T> {
  /** True while the menu is open: the caller shows `bg-selected` on its row. */
  open: boolean;
  /** What the open menu is for (the value given to `bind`), or undefined. */
  target: T | undefined;
  /** Right click or a long press opens the menu at the pointer; the Menu key or Shift+F10 opens it under the element. */
  bind: (target?: T) => ContextMenuBinding;
  /** A visible "…" button opens the same menu under itself: `onClick={(e) => cm.openFrom(e.currentTarget, row)}`. */
  openFrom: (button: Element, target?: T) => void;
  /** Closes the menu. */
  close: () => void;
  /** The `<ContextMenu>` while open, else null. Items and label may depend on the target. */
  menu: (
    items: ReadonlyArray<ContextMenuEntry> | ((target: T | undefined) => ReadonlyArray<ContextMenuEntry>),
    label: string | ((target: T | undefined) => string),
  ) => ReactElement | null;
}

/** The keyboard's way into a right-click menu: the Menu key, or Shift+F10. */
export const isContextMenuKey = (e: { key: string; shiftKey: boolean }): boolean =>
  e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10');

/**
 * One right-click menu, opened from the pointer, by a long press (longPress.ts) or from the keyboard. Each surface that has one uses this
 * hook so they all behave alike; a list uses one hook and passes the row to `bind(row)`.
 * Esc closes the menu and gives focus back to the element (see `ContextMenu`).
 */
export function useContextMenu<T = undefined>(options: UseContextMenuOptions<T> = {}): UseContextMenu<T> {
  const [state, setState] = useState<{ at: { x: number; y: number }; target: T | undefined }>();
  const opts = useRef(options);
  opts.current = options;

  const show = useCallback((at: { x: number; y: number }, target: T | undefined, via: ContextMenuVia) => {
    setState({ at, target });
    opts.current.onOpen?.(via, target);
  }, []);
  const close = useCallback(() => setState(undefined), []);

  useEffect(watchLongPress, []);

  const bind = (target?: T): ContextMenuBinding => ({
    onContextMenu: (e) => {
      e.preventDefault();
      show({ x: e.clientX, y: e.clientY }, target, isTouchContextMenu(e.nativeEvent) ? 'touch' : 'pointer');
    },
    onKeyDown: (e) => {
      if (!isContextMenuKey(e)) return;
      // preventDefault only: the key still bubbles, so a parent's key handler sees it (one that must
      // not, like the Files tree's arrow-key handler, stops it itself).
      e.preventDefault();
      const b = e.currentTarget.getBoundingClientRect();
      show({ x: b.left + (opts.current.keyOffset ?? 12), y: b.bottom }, target, 'key');
    },
  });

  const openFrom = (button: Element, target?: T) => {
    const b = button.getBoundingClientRect();
    show({ x: b.left, y: b.bottom }, target, isTouch() ? 'touch' : 'pointer');
  };

  const menu: UseContextMenu<T>['menu'] = (items, label) => {
    if (!state) return null;
    return createElement(ContextMenu, {
      at: state.at,
      label: typeof label === 'function' ? label(state.target) : label,
      items: typeof items === 'function' ? items(state.target) : items,
      onClose: close,
    });
  };

  return { open: !!state, target: state?.target, bind, openFrom, close, menu };
}
