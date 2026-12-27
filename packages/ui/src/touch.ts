/**
 * The two window tests of the phone rules (docs/wiki/pages/phone.md), for code. In class names use the
 * `phone:` and `touch:` variants of tokens.css, which hold the same two queries: change both together.
 */

/** The window is narrower than a phone in landscape: size and layout follow this one. */
export const PHONE_QUERY = '(width < 700px)';
/** The main pointer is a finger: hit areas and press handling follow this one. */
export const TOUCH_QUERY = '(pointer: coarse)';

const matches = (query: string): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;

export const isPhone = (): boolean => matches(PHONE_QUERY);
export const isTouch = (): boolean => matches(TOUCH_QUERY);
