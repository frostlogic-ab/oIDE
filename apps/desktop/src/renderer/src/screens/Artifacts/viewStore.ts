/**
 * The Artifacts grid's view on this computer (screen-artifacts.md › Sort and the last folder): the Sort choice and
 * the folder shown last, so coming back from the rail or Ctrl+K reopens it. localStorage, like `previewSizeStore.ts`:
 * it survives leaving the screen and restarting oIDE; agents and artifacts never see it.
 */
import { create } from 'zustand';
import { isArtifactSort, type ArtifactSort } from './model';

export const ARTIFACTS_VIEW_KEY = 'oide.artifacts.view';

export interface ArtifactsView {
  sort: ArtifactSort;
  /** The folder the grid showed last; null for the root. */
  folderId: string | null;
}

const DEFAULT_VIEW: ArtifactsView = { sort: 'edited', folderId: null };

export function readArtifactsView(): ArtifactsView {
  try {
    const v: unknown = JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem(ARTIFACTS_VIEW_KEY)) || 'null');
    if (!v || typeof v !== 'object') return DEFAULT_VIEW;
    const { sort, folderId } = v as Record<string, unknown>;
    return { sort: isArtifactSort(sort) ? sort : DEFAULT_VIEW.sort, folderId: typeof folderId === 'string' && folderId ? folderId : null };
  } catch {
    return DEFAULT_VIEW;
  }
}

function write(view: ArtifactsView): void {
  try {
    localStorage.setItem(ARTIFACTS_VIEW_KEY, JSON.stringify(view));
  } catch {
    // Storage full or unavailable: the view still holds for this session.
  }
}

export const useArtifactsView = create<
  ArtifactsView & {
    setSort(sort: ArtifactSort): void;
    setFolder(folderId: string | null): void;
    /** Back to Last edited at the root, forgetting the stored view (tests). */
    reset(): void;
  }
>((set, get) => {
  const update = (patch: Partial<ArtifactsView>) => {
    const { sort, folderId } = { ...get(), ...patch };
    if (sort === get().sort && folderId === get().folderId) return;
    write({ sort, folderId });
    set({ sort, folderId });
  };
  return {
    ...readArtifactsView(),
    setSort: (sort) => update({ sort }),
    setFolder: (folderId) => update({ folderId }),
    reset: () => {
      try {
        localStorage.removeItem(ARTIFACTS_VIEW_KEY);
      } catch {
        // Nothing stored.
      }
      set(DEFAULT_VIEW);
    },
  };
});
