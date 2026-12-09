import { useEffect } from 'react';
import { create } from 'zustand';
import { oide } from '../../lib/bridge';
import { effectiveEdits, type DesignEditDraft, type EditStep } from './designEdits';

/**
 * Unsaved edits to an artifact's entry (docs, designs, whiteboards), kept outside the Viewer so
 * they survive leaving the Artifacts screen (left rail, Ctrl+K, a toast action: the screen
 * unmounts, and its local state with it). Mirrors how the Files screen keeps `dirty` in its store.
 *
 * The Viewer writes here on every change while it has unsaved edits, and clears it on save, "Use
 * theirs" and Discard. "Keep as draft" (back to the grid) leaves it here and the grid card shows
 * Unsaved. When the screen mounts again it reopens the Viewer on the artifact the route names, or
 * (the rail and Ctrl+K carry no artifact) on `lastOpenId`, the one whose Viewer was open when the
 * screen was left; closing the Viewer to the grid forgets it. Edits to another file of a multi-file
 * artifact are not kept (they live in the Files panel's own state).
 *
 * `design` holds the Design panel's pending direct edits per artifact (designEdits.ts): the steps
 * Undo walks back and the ones Redo brings again, on the version they were made on. They make the
 * view dirty and survive leaving the screen like a text draft (the grid shows Unsaved too).
 * `designVars` holds the Styles tab's variable edits the same way (the value typed per `--name`), so
 * turning Select off, selecting an element, switching to Code or closing the view never drops them.
 * `restores` counts Undo discard per artifact: the preview loads the page again to show them.
 */
export interface ArtifactDraft {
  /** The saved version the draft was started from. */
  baseVersion: number;
  /** That version's entry content (what Compare and a later conflict start from). */
  baseContent: string;
  /** What "unchanged" looked like (whiteboards: Excalidraw's own serialisation of the base). */
  baseline: string;
  /** The entry file the draft text belongs to; a draft whose artifact now opens on another file is dropped. */
  entry: string;
  draft: string;
}

/** The Styles tab's variable edits not saved yet: the value typed per variable name, and the version they were typed on. */
export interface VariableDraft {
  baseVersion: number;
  edits: Record<string, string>;
}

interface DraftState {
  drafts: Record<string, ArtifactDraft>;
  /** Design panel edits not saved yet, per artifact. */
  design: Record<string, DesignEditDraft>;
  /** Add one step of edits (a field change, a text edited in place); Redo's steps are dropped. */
  pushDesign: (id: string, baseVersion: number, step: EditStep) => void;
  /** Take the last step back (returned, for the frame to revert), or bring the last undone one again. */
  undoDesign: (id: string) => EditStep | undefined;
  redoDesign: (id: string) => EditStep | undefined;
  /** Replace (or with null drop) an artifact's Design panel edits. */
  setDesign: (id: string, d: DesignEditDraft | null) => void;
  /** Variable edits (Styles) not saved yet, per artifact. */
  designVars: Record<string, VariableDraft>;
  /** Replace (or with null, or no edits, drop) an artifact's variable edits. */
  setDesignVars: (id: string, d: VariableDraft | null) => void;
  /** Bumped by Undo discard: the preview loads its page again, which plays the edits brought back. */
  restores: Record<string, number>;
  bumpRestore: (id: string) => void;
  /** The artifact whose Viewer was open when the screen last unmounted (null once closed to the grid). */
  lastOpenId: string | null;
  setLastOpen: (id: string | null) => void;
  set: (id: string, d: ArtifactDraft) => void;
  clear: (id: string) => void;
  /** Drop drafts of artifacts that no longer exist. */
  prune: (existing: ReadonlySet<string>) => void;
  reset: () => void;
}

export const useArtifactDrafts = create<DraftState>((set, get) => ({
  drafts: {},
  design: {},
  designVars: {},
  restores: {},
  lastOpenId: null,
  pushDesign: (id, baseVersion, step) =>
    set((s) => {
      // Steps of an older version that leave nothing to save (every field reset) start over on this one.
      const was = s.design[id];
      const cur = was && was.baseVersion !== baseVersion && !effectiveEdits(was.steps).length ? undefined : was;
      const base = cur && cur.steps.length + cur.redo.length > 0 ? cur.baseVersion : baseVersion;
      return { design: { ...s.design, [id]: { baseVersion: base, steps: [...(cur?.steps ?? []), step], redo: [] } } };
    }),
  undoDesign: (id) => {
    const cur = get().design[id];
    const step = cur?.steps.at(-1);
    if (!cur || !step) return undefined;
    set((s) => ({ design: { ...s.design, [id]: { ...cur, steps: cur.steps.slice(0, -1), redo: [...cur.redo, step] } } }));
    return step;
  },
  redoDesign: (id) => {
    const cur = get().design[id];
    const step = cur?.redo.at(-1);
    if (!cur || !step) return undefined;
    set((s) => ({ design: { ...s.design, [id]: { ...cur, steps: [...cur.steps, step], redo: cur.redo.slice(0, -1) } } }));
    return step;
  },
  setDesign: (id, d) =>
    set((s) => {
      if (d && (d.steps.length || d.redo.length)) return { design: { ...s.design, [id]: d } };
      if (!(id in s.design)) return s;
      const { [id]: _gone, ...rest } = s.design;
      return { design: rest };
    }),
  setDesignVars: (id, d) =>
    set((s) => {
      if (d && Object.keys(d.edits).length) return { designVars: { ...s.designVars, [id]: d } };
      if (!(id in s.designVars)) return s;
      const { [id]: _gone, ...rest } = s.designVars;
      return { designVars: rest };
    }),
  bumpRestore: (id) => set((s) => ({ restores: { ...s.restores, [id]: (s.restores[id] ?? 0) + 1 } })),
  setLastOpen: (id) => set((s) => (s.lastOpenId === id ? s : { lastOpenId: id })),
  set: (id, d) =>
    set((s) => {
      const prev = s.drafts[id];
      if (prev && prev.draft === d.draft && prev.baseVersion === d.baseVersion && prev.baseline === d.baseline && prev.baseContent === d.baseContent && prev.entry === d.entry) return s;
      return { drafts: { ...s.drafts, [id]: d } };
    }),
  clear: (id) =>
    set((s) => {
      if (!(id in s.drafts)) return s;
      const { [id]: _gone, ...rest } = s.drafts;
      return { drafts: rest };
    }),
  prune: (existing) =>
    set((s) => {
      const keep = Object.entries(s.drafts).filter(([id]) => existing.has(id));
      const keepDesign = Object.entries(s.design).filter(([id]) => existing.has(id));
      const keepVars = Object.entries(s.designVars).filter(([id]) => existing.has(id));
      if (keep.length === Object.keys(s.drafts).length && keepDesign.length === Object.keys(s.design).length && keepVars.length === Object.keys(s.designVars).length) return s;
      return { drafts: Object.fromEntries(keep), design: Object.fromEntries(keepDesign), designVars: Object.fromEntries(keepVars) };
    }),
  reset: () => set({ drafts: {}, design: {}, designVars: {}, restores: {}, lastOpenId: null }),
}));

/** Whether an artifact has variable edits (Styles) not saved yet. */
export const hasVariableEdits = (s: Pick<DraftState, 'designVars'>, id: string): boolean => Object.keys(s.designVars[id]?.edits ?? {}).length > 0;

/**
 * Whether an artifact has Design panel edits that Save would write (not only requests for the agent):
 * field edits or variable edits. Field edits count as Save would write them (the effective ones), so a
 * field reset to the page's value (a `reset` edit) leaves nothing to save.
 */
export const hasDesignEdits = (s: Pick<DraftState, 'design' | 'designVars'>, id: string): boolean => {
  const steps = s.design[id]?.steps;
  const fields = !!steps?.some((st) => st.edits.some((e) => e.writable)) && effectiveEdits(steps).some((e) => e.writable);
  return fields || hasVariableEdits(s, id);
};

/** The ids that have a draft or Design panel edits to save, sorted: a stable string to subscribe to (no re-render per keystroke). */
export const draftIdsKey = (s: DraftState): string => [...new Set([...Object.keys(s.drafts), ...[...Object.keys(s.design), ...Object.keys(s.designVars)].filter((id) => hasDesignEdits(s, id))])].sort().join(',');

/* ------------------------------------------------------------ live preview of unsaved edits */

/** How long typing pauses before the design preview shows the edit (each push reloads the frame). */
export const PREVIEW_DRAFT_DEBOUNCE_MS = 400;

interface PreviewDraftState {
  /**
   * Per artifact: the files main holds a preview draft of (`artifacts.previewDraft`), and a number
   * bumped each time main took a new one, which the design frame reloads on. No entry: the preview
   * shows the saved version.
   */
  live: Record<string, { rev: number; paths: string[] }>;
  mark: (id: string, path: string, on: boolean) => void;
  reset: () => void;
}

export const usePreviewDrafts = create<PreviewDraftState>((set) => ({
  live: {},
  mark: (id, path, on) =>
    set((s) => {
      const cur = s.live[id];
      const paths = new Set(cur?.paths ?? []);
      if (on) paths.add(path);
      else paths.delete(path);
      if (paths.size === 0) {
        if (!cur) return s;
        const { [id]: _gone, ...rest } = s.live;
        return { live: rest };
      }
      return { live: { ...s.live, [id]: { rev: (cur?.rev ?? 0) + 1, paths: [...paths] } } };
    }),
  reset: () => {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    sent.clear();
    set({ live: {} });
  },
}));

/** The live draft preview of an artifact (its reload number), or undefined while it shows the saved version. */
export const usePreviewDraftRev = (id: string): number | undefined => usePreviewDrafts((s) => s.live[id]?.rev);

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** What main was last sent per file (version and text), so the same draft is not sent twice. */
const sent = new Map<string, string>();

/**
 * Send one file's unsaved text to main for the design preview, after PREVIEW_DRAFT_DEBOUNCE_MS
 * without another change; null drops it at once (saved, discarded, closed). `version` is the
 * artifact's current version: main drops drafts on every new version, so a later one sends again.
 */
export function pushPreviewDraft(id: string, path: string, content: string | null, version: number): void {
  const key = `${id}\0${path}`;
  const pending = timers.get(key);
  if (pending) {
    clearTimeout(pending);
    timers.delete(key);
  }
  if (content === null) {
    if (!sent.has(key)) return;
    sent.delete(key);
    void oide
      .invoke('artifacts.previewDraft', { id, path, content: null })
      .catch(() => undefined)
      .finally(() => usePreviewDrafts.getState().mark(id, path, false));
    return;
  }
  const sig = `${version}\0${content}`;
  if (sent.get(key) === sig) return;
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      sent.set(key, sig);
      oide
        .invoke('artifacts.previewDraft', { id, path, content })
        // Only if this is still the newest draft of the file (not cleared or replaced meanwhile).
        .then(() => sent.get(key) === sig && usePreviewDrafts.getState().mark(id, path, true))
        // Refused (not a text file of this version, too large): the preview keeps the saved version.
        .catch(() => sent.get(key) === sig && sent.delete(key));
    }, PREVIEW_DRAFT_DEBOUNCE_MS),
  );
}

/**
 * Keep main's preview draft of `path` in step with the editor: `content` while it has unsaved
 * edits, null when not; dropped when the file changes or the editor closes. A null path sends nothing.
 */
export function usePreviewDraftPush(id: string, path: string | null, content: string | null, version: number): void {
  useEffect(() => {
    if (path) pushPreviewDraft(id, path, content, version);
  }, [id, path, content, version]);
  useEffect(
    () => () => {
      if (path) pushPreviewDraft(id, path, null, 0);
    },
    [id, path],
  );
}
