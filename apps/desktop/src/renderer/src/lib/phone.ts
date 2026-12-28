import { useSyncExternalStore } from 'react';
import { useKeyboardOpen } from './viewport';
import { PHONE_QUERY, TOUCH_QUERY, TURNED_QUERY, isPhone, isTouch, isTurned } from '@oide/ui';

const follow = (text: string) => (onChange: () => void) => {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia(text);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};
const followPhone = follow(PHONE_QUERY);
const followTouch = follow(TOUCH_QUERY);
const followTurned = follow(TURNED_QUERY);
/** A finger, or a window with room for one agent in a row (`max-[480px]:` in class names). */
export const ROW_TEXT_QUERY = `${TOUCH_QUERY}, (width < 480px)`;
const followRowText = follow(ROW_TEXT_QUERY);
const hasRowText = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia(ROW_TEXT_QUERY).matches;

/**
 * Whether the window is a phone's, upright or turned, as the `phone:` class variant asks (docs/wiki/pages/phone.md).
 * For a screen that renders something else there; what only looks different uses the variant.
 */
export const usePhone = (): boolean => useSyncExternalStore(followPhone, isPhone, () => false);

/**
 * Whether the phone is turned (`turned:`): `usePhone()` holds too. For what stands elsewhere there because the window is
 * low; what is only smaller uses the variant.
 */
export const useTurned = (): boolean => useSyncExternalStore(followTurned, isTurned, () => false);

/** The keyboard is open on a turned phone, which leaves about 140px: what the person is not writing in makes way. */
export const useWritingLow = (): boolean => {
  const keyboard = useKeyboardOpen();
  return useTurned() && keyboard;
};

/**
 * Whether the main pointer is a finger, the limit of the `touch:` variant: no shortcut to name and no hover. A tablet's
 * trackpad can come and go.
 */
export const useTouch = (): boolean => useSyncExternalStore(followTouch, isTouch, () => false);

/**
 * Whether the line's rows, there and in Focus's list, say in text what their tooltip says elsewhere and have a visible "…",
 * and the river's chips have a row of their own: by touch, where nothing hovers, and in a window under 480px.
 */
export const useRowText = (): boolean => useSyncExternalStore(followRowText, hasRowText, () => false);
