import { create } from 'zustand';
import type { CliInfo, CommandOutput } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';

/** Claude Code CLI health (found, version, signed in) and usage counters for the status bar. */
export type UsageSummary = CommandOutput<'usage.summary'>;

/**
 * `connected` only once the CLI or an agent confirmed the sign-in. Found but not confirmed yet is `sign-in-checking`
 * while a check runs, else `sign-in-unknown`: neither says anything is wrong, so neither may block starting an agent.
 */
export type CliHealth = 'checking' | 'unknown' | 'connected' | 'sign-in' | 'sign-in-checking' | 'sign-in-unknown' | 'missing' | 'untested';

interface CliState {
  info: CliInfo | null;
  /** True once detection answered (or main has no CLI service yet). */
  detected: boolean;
  /** A detection this window asked for is running. */
  checking: boolean;
  usage: UsageSummary | null;
  /**
   * Looks for the CLI again. `refresh`: the person checks its own sign-in again (Check again, closing its sign-in
   * dialog), so a known "signed out" goes back to unknown; without it that is kept.
   */
  detect(refresh?: boolean): Promise<void>;
  refreshUsage(): Promise<void>;
  apply(info: CliInfo): void;
  /** Opens a terminal running `claude` so the user signs in through Anthropic's own flow. */
}

export const useCli = create<CliState>()((set) => ({
  info: null,
  detected: false,
  checking: false,
  usage: null,
  detect: async (refresh = false) => {
    set({ checking: true });
    try {
      const info = await (refresh ? invokeOr('providers.detect', { provider: 'claude', refresh }, null) : invokeOr('cli.detect', undefined, null));
      set({ info, detected: true });
    } finally {
      set({ checking: false });
    }
  },
  refreshUsage: async () => {
    set({ usage: await invokeOr('usage.summary', undefined, null) });
  },
  apply: (info) => set({ info, detected: true }),
}));

export function cliHealth(info: CliInfo | null, detected = true, checking = false): CliHealth {
  if (!info) return detected ? 'unknown' : 'checking';
  if (!info.found) return 'missing';
  if (info.signedIn === 'no') return 'sign-in';
  if (!info.inTestedRange) return 'untested';
  if (info.signedIn !== 'yes') return checking ? 'sign-in-checking' : 'sign-in-unknown';
  return 'connected';
}

/** `cliHealth` of the Codex CLI: detection that answered nothing found no CLI. */
export function codexHealth(info: CliInfo | null, detected: boolean, checking = false): CliHealth {
  return !info && detected ? 'missing' : cliHealth(info, detected, checking);
}

/** `cliHealth` of the Antigravity CLI, by the same rule as Codex. */
export function agyHealth(info: CliInfo | null, detected: boolean, checking = false): CliHealth {
  return codexHealth(info, detected, checking);
}

export function connectCli(): () => void {
  return oide.on('cli.changed', (info) => useCli.getState().apply(info));
}
