import { useSyncExternalStore } from 'react';

/** The main pointer is a finger, as on a phone: no keyboard shortcut to count on, and no hover. */
const QUERY = '(pointer: coarse)';
const query = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : undefined);

export const isTouchDevice = (): boolean => query()?.matches ?? false;

function subscribe(onChange: () => void): () => void {
  const q = query();
  q?.addEventListener('change', onChange);
  return () => q?.removeEventListener('change', onChange);
}

/** `isTouchDevice`, followed: a tablet's keyboard and trackpad can come and go. */
export const useTouchDevice = (): boolean => useSyncExternalStore(subscribe, isTouchDevice, () => false);
