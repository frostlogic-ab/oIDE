import type { Terminal } from '@xterm/xterm';

/**
 * A finger scrolls a terminal: xterm 6 follows only the mouse wheel and its scrollbar. The text goes with the finger; in a
 * full-screen program (the alternate buffer, which has no scrollback) the swipe reaches the program as turns of the wheel.
 * The browser leaves vertical swipes to this by `touch-action` in terminal.css.
 */

/** A finger that moves further than this (px) swipes. Up to there it is a tap or a long press (the same 10px as in `watchLongPress`). */
const MOVE_PX = 10;
/** A program that hears the wheel moves about three rows for one turn. */
const ROWS_PER_TURN = 3;

/** Scrolls `term` by swipes over `el` until the returned function is called. `onProgram`: a swipe begins that goes to the program. */
export function scrollBySwipe(el: HTMLElement, term: Terminal, onProgram: () => void): () => void {
  let stop: (() => void) | undefined;

  const onStart = (e: TouchEvent) => {
    stop?.();
    const finger = e.touches[0];
    const target = e.target as Element | null;
    // The scrollbar, while it shows, is dragged itself.
    if (!finger || e.touches.length > 1 || !target || target.closest('.scrollbar')) return;
    const from = { x: finger.clientX, y: finger.clientY };
    let swiping = false;
    /** Where the text is, in px of the finger's way. */
    let at = from.y;

    const onMove = (move: TouchEvent) => {
      const now = move.touches[0];
      if (!now || move.touches.length > 1) return stop?.();
      const [x, y] = [Math.abs(now.clientX - from.x), Math.abs(now.clientY - from.y)];
      const program = term.buffer.active.type === 'alternate';
      if (!swiping) {
        if (Math.hypot(x, y) <= MOVE_PX) return;
        // Sideways: not for the terminal, for as long as the finger is down.
        if (x > y) return stop?.();
        swiping = true;
        if (program) onProgram();
      }
      const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!screen?.height) return;
      const turns = program && !['none', 'x10'].includes(term.modes.mouseTrackingMode);
      const step = (screen.height / term.rows) * (turns ? ROWS_PER_TURN : 1);
      const steps = Math.trunc((at - now.clientY) / step);
      if (!steps) return;
      at -= steps * step;
      if (!program) return term.scrollLines(steps);
      // xterm makes of each what the program asked for: a report of the wheel, or an arrow key.
      for (let i = 0; i < Math.abs(steps); i++) {
        term.element!.dispatchEvent(
          new WheelEvent('wheel', { deltaY: Math.sign(steps), deltaMode: WheelEvent.DOM_DELTA_LINE, clientX: now.clientX, clientY: now.clientY, bubbles: true, cancelable: true }),
        );
      }
    };
    const onEnd = (end: TouchEvent) => {
      // No click from a swipe: it opens neither a link nor the keyboard.
      if (swiping && end.cancelable) end.preventDefault();
      stop?.();
    };
    const cancel = () => stop?.();

    // On the element under the finger: xterm draws the rows anew while they scroll, and then its events no longer reach `el`.
    target.addEventListener('touchmove', onMove as EventListener, { passive: true });
    target.addEventListener('touchend', onEnd as EventListener, { passive: false });
    target.addEventListener('touchcancel', cancel);
    // A long press opened the menu.
    el.addEventListener('contextmenu', cancel);
    stop = () => {
      stop = undefined;
      target.removeEventListener('touchmove', onMove as EventListener);
      target.removeEventListener('touchend', onEnd as EventListener);
      target.removeEventListener('touchcancel', cancel);
      el.removeEventListener('contextmenu', cancel);
    };
  };

  el.addEventListener('touchstart', onStart, { passive: true });
  return () => {
    stop?.();
    el.removeEventListener('touchstart', onStart);
  };
}
