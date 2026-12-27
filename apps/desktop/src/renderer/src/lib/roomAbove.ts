import { useLayoutEffect, useState, type RefObject } from 'react';
import { isPhone, isTouch } from '@oide/ui';

/** Runs `measure` now and on every size change of `els`. Returns the stop. */
export function onResize(els: ReadonlyArray<Element | null>, measure: () => void): () => void {
  measure();
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  const seen = new ResizeObserver(measure);
  for (const el of els) if (el) seen.observe(el);
  return () => seen.disconnect();
}

/** Free space between a popup and the edge above it. */
const GAP = 8;

/** The box that cuts off what sticks out of its top: the nearest ancestor that scrolls or clips, else the page. */
function clippingBox(el: HTMLElement): HTMLElement {
  let box = el.parentElement;
  while (box && box !== document.body && getComputedStyle(box).overflowY === 'visible') box = box.parentElement;
  return box ?? document.body;
}

/**
 * The most height a popup that stands on the message box may take, in px, so that its top stays in view when the
 * on-screen keyboard leaves little room; its list scrolls. Only on a phone or by touch: elsewhere `undefined`.
 */
export function useRoomAbove(popup: RefObject<HTMLElement | null>, open: boolean): number | undefined {
  const [room, setRoom] = useState<number>();
  useLayoutEffect(() => {
    const el = popup.current;
    if (!open || !el || !(isPhone() || isTouch())) return setRoom(undefined);
    const box = clippingBox(el);
    return onResize([box, el.offsetParent], () => {
      const height = Math.floor(el.getBoundingClientRect().bottom - box.getBoundingClientRect().top - GAP);
      // Nothing is laid out (a hidden screen): no limit.
      setRoom(height > 0 ? height : undefined);
    });
  }, [popup, open]);
  return room;
}
