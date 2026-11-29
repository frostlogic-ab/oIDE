import { create } from 'zustand';
import { trackShortcutsOverlay } from '../lib/telemetry';

/** Whether the keyboard shortcuts overlay (components/ShortcutsOverlay.tsx) is open. */
interface ShortcutsOverlayState {
  open: boolean;
  show(via: 'key' | 'command'): void;
  hide(): void;
}

export const useShortcutsOverlay = create<ShortcutsOverlayState>()((set, get) => ({
  open: false,
  show: (via) => {
    if (get().open) return;
    set({ open: true });
    trackShortcutsOverlay(via);
  },
  hide: () => set({ open: false }),
}));
