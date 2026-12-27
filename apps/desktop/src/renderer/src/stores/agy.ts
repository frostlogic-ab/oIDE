import { create } from 'zustand';
import type { CliInfo } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';

/**
 * The Antigravity CLI (`agy`, ADR 0030): found, version, models, signed in. Main detects it at start
 * and when Settings › Antigravity › CLI path changes, and pushes `providers.cliChanged`.
 */
interface AgyState {
  info: CliInfo | null;
  /** True once detection answered (or main has no Antigravity service yet). */
  detected: boolean;
  /** A detection this window asked for is running. */
  checking: boolean;
  /** `refresh`: run detection again (Check again), instead of the last result. */
  detect(refresh?: boolean): Promise<void>;
  apply(info: CliInfo): void;
}

export const useAgy = create<AgyState>()((set) => ({
  info: null,
  detected: false,
  checking: false,
  detect: async (refresh = false) => {
    set({ checking: true });
    try {
      set({ info: await invokeOr('providers.detect', { provider: 'antigravity', refresh }, null), detected: true });
    } finally {
      set({ checking: false });
    }
  },
  apply: (info) => set({ info, detected: true }),
}));

/** True when Spawn and the menus may offer Antigravity: its CLI was found. */
export function agyAvailable(info: CliInfo | null): boolean {
  return Boolean(info?.found);
}

export function connectAgy(): () => void {
  void useAgy.getState().detect();
  return oide.on('providers.cliChanged', (info) => {
    if (info.provider === 'antigravity') useAgy.getState().apply(info);
  });
}
