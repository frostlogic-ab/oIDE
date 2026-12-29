import { create } from 'zustand';

/**
 * A minimized Spawn dialog, docked as a tab in the status bar (components/frame/SpawnDockTab.tsx).
 * While docked, the Spawn screen stays mounted (hidden) by AppFrame's SpawnHost so the goal, context,
 * attachments and choices survive while the user visits other screens. The Spawn screen registers
 * `restore` and `discard` when it docks; `null` means no draft is docked.
 */
export interface DockedSpawn {
  /** Tab text: the start of the goal, or a fallback when it is empty. */
  label: string;
  /** Brings the dialog back (navigates to Spawn with the draft's params). */
  restore(): void;
  /** Discards the draft (asks first when it holds work the user did). */
  discard(): void;
}

interface SpawnDockState {
  docked: DockedSpawn | null;
  /** Set while Spawn is mounted: docks its draft, so that leaving Spawn keeps it. False when Spawn must stay open. */
  dock: (() => boolean) | null;
}

export const useSpawnDock = create<SpawnDockState>()(() => ({ docked: null, dock: null }));

export function setDockedSpawn(docked: DockedSpawn | null): void {
  useSpawnDock.setState({ docked });
}
