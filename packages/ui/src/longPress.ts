/**
 * A long press opens the right-click menu on touch. iPhones send no `contextmenu` for one, so after
 * `LONG_PRESS_MS` without moving this sends that event itself, to the element under the finger: every
 * right-click handler then works by touch as it is. Android sends its own; whichever comes first counts and
 * the other is dropped. Where nothing takes the event (`preventDefault`), the browser's own long press goes on.
 */

/** Just under the half second after which phones start selecting text. */
export const LONG_PRESS_MS = 450;
/** A finger that moves further than this (px) scrolls or drags. */
const MOVE_PX = 10;
/** Some browsers send their `contextmenu` only when the finger lifts: one within this time (ms) is the same press. */
const LATE_MS = 800;
/** These have a long press of their own: selecting and pasting in a field, Monaco's and Excalidraw's menus. */
const OWN_PRESS = 'input,textarea,select,[contenteditable="true"],.monaco-editor,.excalidraw';
/** On <html> while the finger that opened a menu is down: no text selection, no link preview (tokens.css). */
const HELD_CLASS = 'oide-long-press';

interface Press {
  target: Element;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout>;
  /** This module's event opened a menu. */
  opened: boolean;
  /** The browser's own `contextmenu` for this press: it opened a menu when it was `defaultPrevented`. */
  native?: Event;
}

let press: Press | undefined;
let droppedUntil = 0;
const sent = new WeakSet<Event>();

const hasOpened = (p: Press | undefined): boolean => !!p && (p.opened || !!p.native?.defaultPrevented);

/** Whether a `contextmenu` event comes from a finger. */
export const isTouchContextMenu = (e: Event): boolean => sent.has(e) || !!press;

function release(): void {
  if (!press) return;
  clearTimeout(press.timer);
  press.target.removeEventListener('touchend', onEnd as EventListener);
  press.target.removeEventListener('touchcancel', release);
  press = undefined;
  document.documentElement.classList.remove(HELD_CLASS);
}

function fire(): void {
  const p = press;
  if (!p?.target.isConnected) return;
  const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: p.x, clientY: p.y, button: 2 });
  sent.add(e);
  p.target.dispatchEvent(e);
  if (!e.defaultPrevented) return;
  p.opened = true;
  document.documentElement.classList.add(HELD_CLASS);
  window.getSelection()?.removeAllRanges();
}

function onStart(e: TouchEvent): void {
  release();
  const touch = e.touches[0];
  const target = e.target instanceof Element ? e.target : null;
  if (!touch || e.touches.length > 1 || !target || target.closest(OWN_PRESS)) return;
  press = { target, x: touch.clientX, y: touch.clientY, timer: setTimeout(fire, LONG_PRESS_MS), opened: false };
  // On the target too: when the row goes away under the finger, its events no longer reach the document.
  target.addEventListener('touchend', onEnd as EventListener, { passive: false });
  target.addEventListener('touchcancel', release);
}

function onMove(e: TouchEvent): void {
  const touch = e.touches[0];
  if (!press || !touch || hasOpened(press)) return;
  if (Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > MOVE_PX) release();
}

function onEnd(e: TouchEvent): void {
  if (hasOpened(press)) {
    // No click on the row (or on the menu item now under the finger) from the press that opened the menu.
    if (e.cancelable) e.preventDefault();
    droppedUntil = performance.now() + LATE_MS;
  }
  release();
}

function onContextMenu(e: Event): void {
  if (sent.has(e)) return;
  if (press?.opened || performance.now() < droppedUntil) {
    e.preventDefault();
    e.stopImmediatePropagation();
  } else if (press) {
    clearTimeout(press.timer);
    press.native = e;
  }
}

/** While a menu is open under the finger, the same press neither selects text nor starts dragging the row. */
function onSelectOrDrag(e: Event): void {
  if (hasOpened(press)) e.preventDefault();
}

let users = 0;

/** Listens for long presses in the whole page until the returned function is called; more calls share one listener. */
export function watchLongPress(): () => void {
  if (users++ === 0) {
    document.addEventListener('touchstart', onStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onMove, { capture: true, passive: true });
    document.addEventListener('touchend', onEnd, { capture: true, passive: false });
    document.addEventListener('touchcancel', release, true);
    document.addEventListener('selectstart', onSelectOrDrag, true);
    document.addEventListener('dragstart', onSelectOrDrag, true);
    window.addEventListener('contextmenu', onContextMenu, true);
  }
  return () => {
    if (--users > 0) return;
    release();
    droppedUntil = 0;
    document.removeEventListener('touchstart', onStart, true);
    document.removeEventListener('touchmove', onMove, true);
    document.removeEventListener('touchend', onEnd, true);
    document.removeEventListener('touchcancel', release, true);
    document.removeEventListener('selectstart', onSelectOrDrag, true);
    document.removeEventListener('dragstart', onSelectOrDrag, true);
    window.removeEventListener('contextmenu', onContextMenu, true);
  };
}
