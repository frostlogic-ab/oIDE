import { useLayoutEffect, type RefObject } from 'react';
import { usePhone } from '../../../lib/phone';
import { onResize } from '../../../lib/roomAbove';

/**
 * Focus on a phone: the message box stays at the lower edge of the session (`sticky`), which scrolls under it when the
 * window is too low for all of it. This keeps the rest in step:
 *
 * - an ask is in view right above the message box when it comes and when the keyboard opens or closes, as is the end of
 *   the session while the person types;
 * - toasts sit above the ask and the message box, not on their buttons (`--toast-lift`, components/frame/Toasts.tsx).
 */
export function usePhoneDock({
  session,
  asks,
  dock,
  askId,
}: {
  /** The box that scrolls. */
  session: RefObject<HTMLElement | null>;
  /** The notes and the ask above the message box. */
  asks: RefObject<HTMLElement | null>;
  dock: RefObject<HTMLElement | null>;
  /** The request the agent waits with, if any. */
  askId: string | undefined;
}): void {
  const phone = usePhone();
  useLayoutEffect(() => {
    if (!phone) return;
    const root = document.documentElement.style;
    const toEnd = () => session.current && (session.current.scrollTop = session.current.scrollHeight);
    const stop = onResize([session.current, asks.current, dock.current], () => {
      const height = (asks.current?.offsetHeight ?? 0) + (dock.current?.offsetHeight ?? 0);
      root.setProperty('--toast-lift', `min(${height}px, calc(var(--app-height) * 0.6))`);
      // A field in the ask that has the focus stays in view too: a question form scrolls inside itself.
      if (askId || dock.current?.contains(document.activeElement)) toEnd();
    });
    return () => {
      stop();
      root.removeProperty('--toast-lift');
    };
  }, [phone, askId, session, asks, dock]);
}
