/**
 * The window tests of the phone rules (docs/wiki/pages/phone.md), for code. In class names use the
 * `phone:`, `turned:` and `touch:` variants of tokens.css, which hold the same queries: change both together.
 */

/**
 * A phone's window: size and layout follow this one. It is narrow, or it is a phone on its side: low, under a finger, on a
 * screen whose short side is a phone's. The window's height alone would not do: a tablet's keyboard makes its window as low.
 * (iPhones give the screen's sides as they are upright, Android as it is held: so either side.)
 */
export const PHONE_QUERY = '(width < 700px) or ((pointer: coarse) and (height < 500px) and ((device-width < 500px) or (device-height < 500px)))';
/** A phone on its side, which is low but has room beside what a phone shows: for what takes less height there. */
export const TURNED_QUERY = '(width >= 560px) and (pointer: coarse) and (height < 500px) and ((device-width < 500px) or (device-height < 500px))';
/** The main pointer is a finger: hit areas and press handling follow this one. */
export const TOUCH_QUERY = '(pointer: coarse)';

const matches = (query: string): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;

export const isPhone = (): boolean => matches(PHONE_QUERY);
export const isTurned = (): boolean => matches(TURNED_QUERY);
export const isTouch = (): boolean => matches(TOUCH_QUERY);
