import { useEffect } from 'react';
import { create } from 'zustand';
import type { CommandOutput } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';

/**
 * Whether a pull request can be opened, per project (`git.prAvailable`: a git remote, and gh installed and
 * signed in). A yes is kept for the session. A no is asked again, because the person fixes it outside oIDE's
 * view (`gh auth login` or `git remote add` in a terminal): when a button mounts, on `git.changed`, when the
 * window gets the focus back, and when the Clone tab found gh signed in.
 */
export type PrAvailability = CommandOutput<'git.prAvailable'>;

export const usePrAvailabilityStore = create<{ byProject: Record<string, PrAvailability> }>()(() => ({ byProject: {} }));

const inflight = new Map<string, Promise<void>>();

/** Ask main unless the answer is already yes. Calls during a question share it. */
export function askPrAvailable(projectId: string): Promise<void> {
  const known = usePrAvailabilityStore.getState().byProject[projectId];
  if (known?.available) return Promise.resolve();
  const running = inflight.get(projectId);
  if (running) return running;
  const p = invokeOr('git.prAvailable', { projectId }, { available: true })
    // A failed question says nothing: keep what is known, else show the button (it reports its own errors).
    .catch(() => known ?? { available: true })
    .then((r) => usePrAvailabilityStore.setState((s) => ({ byProject: { ...s.byProject, [projectId]: r } })))
    .finally(() => inflight.delete(projectId));
  inflight.set(projectId, p);
  return p;
}

/** Ask again for every project whose answer was no. */
export function recheckPrAvailability(): void {
  for (const [id, r] of Object.entries(usePrAvailabilityStore.getState().byProject)) if (!r.available) void askPrAvailable(id);
}

/** What main said for the project, once a tile asked (undefined until then): the agent menu hides Open pull request on false. */
export const knownPrAvailable = (projectId: string): boolean | undefined => usePrAvailabilityStore.getState().byProject[projectId]?.available;

/** Main's no with its reason, asked on mount; undefined while a pull request can be opened, until main answers, and without a project. */
export function usePrUnavailable(projectId: string | undefined): PrAvailability | undefined {
  useEffect(() => {
    if (projectId) void askPrAvailable(projectId);
  }, [projectId]);
  const known = usePrAvailabilityStore((s) => (projectId ? s.byProject[projectId] : undefined));
  return known?.available === false ? known : undefined;
}

/** True until main says no. */
export const usePrAvailable = (projectId: string): boolean => usePrUnavailable(projectId) === undefined;

/** Session-long, so the agent menu is right on screens without a tile too. */
export function connectPrAvailability(): () => void {
  const off = oide.on('git.changed', ({ projectId }) => {
    if (knownPrAvailable(projectId) === false) void askPrAvailable(projectId);
  });
  window.addEventListener('focus', recheckPrAvailability);
  return () => {
    off();
    window.removeEventListener('focus', recheckPrAvailability);
  };
}
