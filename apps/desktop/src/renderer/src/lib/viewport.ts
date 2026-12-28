import { useSyncExternalStore } from 'react';
import { TOUCH_QUERY } from '@oide/ui';

const FIELD = 'input, textarea, select, [contenteditable="true"]';

/** What opens the on-screen keyboard: a field, Monaco's own input, or a field in a panel's frame (which looks the same from here). */
const TYPES = `${FIELD}, .native-edit-context, iframe`;
/** The window loses at least this much height to an on-screen keyboard; the browser's own bars take less. */
const KEYBOARD_MIN = 120;

let keyboardOpen = false;
const keyboardListeners = new Set<() => void>();
function setKeyboardOpen(open: boolean): void {
  if (open === keyboardOpen) return;
  keyboardOpen = open;
  // For the `writing-low:` variant (tokens.css).
  document.documentElement.toggleAttribute('data-keyboard', open);
  for (const l of keyboardListeners) l();
}
const followKeyboard = (l: () => void) => {
  keyboardListeners.add(l);
  return () => void keyboardListeners.delete(l);
};

/**
 * Whether the on-screen keyboard is open. No browser says so: it is, when a field has the focus and the window is lower
 * than it was at this width. It follows the height, not the focus: the layout must not move under a finger that leaves a field.
 */
export const useKeyboardOpen = (): boolean => useSyncExternalStore(followKeyboard, () => keyboardOpen, () => false);

/**
 * The one place that keeps the app inside the part of the window a person sees on touch, above the on-screen
 * keyboard: it sets `--app-height` and `--app-top` (tokens.css), which the app's root, `Dialog` and the menus use.
 * Chrome shrinks the page for the keyboard by itself (`interactive-widget` in index.html). Safari lays its keyboard
 * over the page and moves the visible part instead, which only `window.visualViewport` tells.
 * Without touch nothing is set, and the window's own height counts.
 */
export function followVisualViewport(): () => void {
  const view = window.visualViewport;
  if (!view || typeof window.matchMedia !== 'function') return () => undefined;
  const { style } = document.documentElement;
  const touch = window.matchMedia(TOUCH_QUERY);
  let shown = Infinity;
  /** The most height seen at each width: the window without the keyboard. */
  const full = new Map<number, number>();

  const clear = () => {
    style.removeProperty('--app-height');
    style.removeProperty('--app-top');
    shown = Infinity;
    setKeyboardOpen(false);
  };
  const follow = () => {
    if (!touch.matches) return clear();
    // Zoomed in with two fingers: the visible part is a detail of the page, not the room there is for it.
    if (view.scale > 1.01) return;
    // Safari can scroll the page itself for the keyboard; the app fills its window and never scrolls as a page.
    if (window.scrollY) window.scrollTo(0, 0);
    style.setProperty('--app-height', `${view.height}px`);
    style.setProperty('--app-top', `${view.offsetTop}px`);
    const field = document.activeElement;
    // Turned with the keyboard open: the full height at this width is not known, only that it is more.
    const known = full.get(view.width) ?? (keyboardOpen ? view.height + KEYBOARD_MIN : 0);
    full.set(view.width, Math.max(known, view.height));
    setKeyboardOpen(known - view.height >= KEYBOARD_MIN && (keyboardOpen || !!field?.matches(TYPES)));
    if (view.height < shown && field instanceof HTMLElement && field.matches(FIELD)) {
      requestAnimationFrame(() => field.scrollIntoView({ block: 'nearest' }));
    }
    shown = view.height;
  };

  follow();
  view.addEventListener('resize', follow);
  view.addEventListener('scroll', follow);
  touch.addEventListener('change', follow);
  return () => {
    view.removeEventListener('resize', follow);
    view.removeEventListener('scroll', follow);
    touch.removeEventListener('change', follow);
    clear();
  };
}
