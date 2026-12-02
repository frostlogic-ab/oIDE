import { create } from 'zustand';
import type { LocalLandingStatus } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';

/**
 * Local landing (ADR 0038 amendment 2026-12-02): the merge queue of each project with "Merge Verified
 * work into main on this machine" on, and the global Pause. Main evaluates and pushes `landing.changed`.
 */
interface LandingState {
  status: LocalLandingStatus;
  apply(status: LocalLandingStatus): void;
  refresh(): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
}

export const useLanding = create<LandingState>()((set, get) => ({
  status: { paused: false, projects: [] },
  apply: (status) => set({ status }),
  refresh: async () => {
    const out = await invokeOr('landing.status', undefined, null);
    if (out) get().apply(out);
  },
  setPaused: async (paused) => get().apply(await oide.invoke('landing.pause', { paused })),
}));

export function connectLanding(): () => void {
  return oide.on('landing.changed', (status) => useLanding.getState().apply(status));
}
