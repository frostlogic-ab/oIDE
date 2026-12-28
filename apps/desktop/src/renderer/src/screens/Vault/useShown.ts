import { useEffect, useState } from 'react';
import type { VaultEntrySummary, VaultValue } from '@oide/protocol';

/** How long a value stays on the screen. */
export const SHOWN_MS = 30_000;

export interface Shown {
  value: VaultValue | undefined;
  show(value: VaultValue): void;
  hide(): void;
}

/**
 * The value on the screen, of the entry in the panel. It goes after a while, when the window loses the focus or is hidden,
 * when the entry changes, and with the panel; a lock takes the whole unlocked screen away, and this with it.
 */
export function useShown(entry: VaultEntrySummary | undefined): Shown {
  const [shown, setShown] = useState<{ id: string; updatedAt: number; value: VaultValue }>();
  const current = shown && shown.id === entry?.id && shown.updatedAt === entry.updatedAt ? shown.value : undefined;

  useEffect(() => {
    if (!current) return setShown(undefined);
    const hide = () => setShown(undefined);
    const onVisibility = () => document.hidden && hide();
    const timer = setTimeout(hide, SHOWN_MS);
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('blur', hide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [current]);

  return {
    value: current,
    show: (value) => entry && setShown({ id: entry.id, updatedAt: entry.updatedAt, value }),
    hide: () => setShown(undefined),
  };
}
