import { create } from 'zustand';
import type { ResearchSource } from '@oide/protocol';

/**
 * What Research with an agent… opens with (ResearchDialog.tsx): the project (none: the dialog asks), the
 * folder the record is filed in, the artifact it was started on, and where it was opened from.
 */
export interface ResearchRequest {
  source: ResearchSource;
  projectId?: string | undefined;
  folderId?: string | undefined;
  from?: { id: string; title: string } | undefined;
}

interface ResearchDialogState {
  request: ResearchRequest | null;
  open(request: ResearchRequest): void;
  close(): void;
}

/**
 * The dialog opened from the Artifacts screen's header and the Command bar. The Artifacts screen hosts it
 * while it is on screen (so the new record opens once its list has it); `ResearchDialogHost` in App.tsx
 * hosts it on every other screen. A board's Research… keeps a dialog of its own (BoardViewer.tsx).
 */
export const useResearchDialog = create<ResearchDialogState>()((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

export function openResearch(request: ResearchRequest): void {
  useResearchDialog.getState().open(request);
}
