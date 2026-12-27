import { TOUCH_QUERY } from '@oide/ui';

const FIELD = 'input, textarea, select, [contenteditable="true"]';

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

  const clear = () => {
    style.removeProperty('--app-height');
    style.removeProperty('--app-top');
    shown = Infinity;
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
