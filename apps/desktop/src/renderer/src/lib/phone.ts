import { useSyncExternalStore } from 'react';
import { PHONE_QUERY, isPhone } from '@oide/ui';

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/**
 * Whether the window is as narrow as a phone's, the limit of the `phone:` class variant (docs/wiki/pages/phone.md).
 * For a screen that renders something else there; what only looks different uses the variant.
 */
export const usePhone = (): boolean => useSyncExternalStore(subscribe, isPhone, () => false);
