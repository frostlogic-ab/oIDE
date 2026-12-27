import { vi } from 'vitest';
import { PHONE_QUERY, TOUCH_QUERY } from '@oide/ui';

/** Tests only: the window is a phone's (`phone`), the pointer a finger (`touch`). Undo with `vi.unstubAllGlobals()`. */
export function stubMedia(on: { phone?: boolean; touch?: boolean }): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: (query === PHONE_QUERY && !!on.phone) || (query === TOUCH_QUERY && !!on.touch),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}
