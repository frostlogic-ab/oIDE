import { create } from 'zustand';
import type { SetupState, SetupUpdateInput } from '@oide/protocol';
import { invokeOr, oide } from '../lib/bridge';
import { onWebResumed } from '../lib/web/bridge';
import { useRouter } from './router';

/**
 * First-run setup as main keeps it (ADR 0070, wiki setup.md): answers, the steps left once, and whether setup opened, was
 * left and shows in the status bar. The same in every window (`setup.changed`).
 */
interface SetupStore {
  /** Null until main has answered. */
  state: SetupState | null;
  refresh(): Promise<void>;
  /** Saves only what is given. */
  update(patch: SetupUpdateInput): Promise<void>;
  /** Whether this window is the one that opens setup by itself: true once per profile. `taken`: it was opened for something else, so nobody does. */
  claimOpen(taken: boolean): Promise<boolean>;
}

/** Counts `setup.changed`: an answer that an event overtook (web mode has two connections) is the older one. */
let events = 0;

async function ask(answer: () => Promise<SetupState | null>): Promise<void> {
  const before = events;
  const state = await answer();
  if (state && events === before) useSetup.setState({ state });
}

export const useSetup = create<SetupStore>()(() => ({
  state: null,
  refresh: () => ask(() => invokeOr('setup.get', undefined, null)),
  update: (patch) => ask(() => oide.invoke('setup.update', patch)),
  claimOpen: (taken) => invokeOr('setup.claimOpen', { taken }, false),
}));

/**
 * Whether the privacy question waits in this window: until main has answered, while setup that opened by itself was not left
 * yet (in whichever window it is), and while setup is on screen here.
 */
export function usePrivacyQuestionWaits(): boolean {
  const first = useSetup((s) => !s.state || (s.state.opened && !s.state.left));
  const here = useRouter((s) => s.route.screen === 'setup');
  return first || here;
}

export function connectSetup(): () => void {
  const offs = [
    oide.on('setup.changed', (state) => {
      events++;
      useSetup.setState({ state });
    }),
    onWebResumed(() => void useSetup.getState().refresh().catch(() => undefined)),
  ];
  return () => offs.forEach((off) => off());
}
