import { create } from 'zustand';
import type { ArtifactKind } from '@oide/protocol';
import { trackNewBoardOpened } from '../../lib/telemetry';
import { useProjects } from '../../stores/projects';
import { useScope } from '../../stores/scope';

/** What New artifact opens with when it is asked for from outside the Artifacts screen's own buttons. */
export interface NewArtifactRequest {
  /** The kind chosen when it opens (the screen's own New artifact starts on Doc). */
  kind: ArtifactKind;
  projectId?: string | undefined;
}

interface NewArtifactState {
  request: NewArtifactRequest | null;
  open(request: NewArtifactRequest): void;
  close(): void;
}

/**
 * New artifact opened from the Command bar (New board…) the Autopilot screen and a project's setup list (Create a board…). The Artifacts
 * screen hosts it while it is on screen (so the new artifact opens once its list has it); `NewArtifactDialogHost`
 * in App.tsx hosts it on every other screen.
 */
export const useNewArtifact = create<NewArtifactState>()((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

/** The project in this window's scope; on All projects, the only project when there is just one. */
function currentProjectId(): string | undefined {
  const { scope } = useScope.getState();
  if (scope !== 'all') return scope;
  const { list } = useProjects.getState();
  return list.length === 1 ? list[0]!.id : undefined;
}

/** New artifact with Board chosen, for `projectId` or else the current project. */
export function openNewBoard(from: 'command_bar' | 'autopilot' | 'project_setup', projectId: string | undefined = currentProjectId()): void {
  trackNewBoardOpened(from);
  useNewArtifact.getState().open({ kind: 'board', projectId });
}
