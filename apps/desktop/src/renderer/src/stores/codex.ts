import { create } from 'zustand';
import type { CliInfo } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';

/**
 * The Codex CLI (`codex`, ADR 0040): found, version, models, signed in (`codex login status`), plan usage. Main
 * detects it at start and when Settings › Codex › CLI path changes, and pushes `providers.cliChanged`.
 */
interface CodexState {
  info: CliInfo | null;
  /** True once detection answered (or main has no Codex service yet). */
  detected: boolean;
  /** A detection this window asked for is running. */
  checking: boolean;
  /** `refresh`: run detection again (Check again), instead of the last result. */
  detect(refresh?: boolean): Promise<void>;
  apply(info: CliInfo): void;
}

export const useCodex = create<CodexState>()((set) => ({
  info: null,
  detected: false,
  checking: false,
  detect: async (refresh = false) => {
    set({ checking: true });
    try {
      set({ info: await invokeOr('providers.detect', { provider: 'codex', refresh }, null), detected: true });
    } finally {
      set({ checking: false });
    }
  },
  apply: (info) => set({ info, detected: true }),
}));

/**
 * True when Spawn and the menus may offer Codex: its CLI was found and is not known to be signed out (Codex says
 * whether it is signed in: `codex login status`).
 */
export function codexAvailable(info: CliInfo | null): boolean {
  return Boolean(info?.found) && info?.signedIn !== 'no';
}

export function connectCodex(): () => void {
  void useCodex.getState().detect();
  return oide.on('providers.cliChanged', (info) => {
    if (info.provider === 'codex') useCodex.getState().apply(info);
  });
}
