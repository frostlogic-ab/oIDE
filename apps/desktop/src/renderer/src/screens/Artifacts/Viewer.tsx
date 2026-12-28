/**
 * "Open": the artifact full size. Left, the Agent panel (AgentPanel.tsx): the artifact's own agent,
 * which edits its files on request. Right, one content pane with a Preview | Code | Compare switch
 * (designs: Preview | Canvas | Code | Compare, the Canvas in Canvas.tsx; whiteboards: Board | Compare);
 * editors are lazy chunks:
 * - doc: Preview renders the draft live; Code is Monaco (Markdown).
 * - design: Preview is the sandboxed frame of the saved version (reloads when you save); Code is
 *   Monaco (HTML).
 * - whiteboard: the embedded Excalidraw editor.
 * History (HistoryView.tsx) shows any saved version full size, with Compare with current and Restore.
 * Compare diffs any two versions, or a version and your unsaved edits (side by side or inline, with
 * Previous / Next change on [ / ], and "These versions are identical" when nothing changed, or for an
 * artifact of several files "<entry> is the same in both versions", as only the entry is diffed); a design's
 * Compare opens on Visual instead (VisualCompare.tsx: the two versions rendered side by side, as a
 * wipe overlay, faded or as a difference), with a Visual | Code switch (Visual compares saved versions:
 * your unsaved edits are only offered in Code). Its From / To can be swapped (X), stepped together one
 * version older or newer (, / .), and the past one restored.
 * Preview has a tool switch, Select (V, designs) | Comment (C) (Comments.tsx): Comment points at the
 * preview and pins a note for the agent; Select inspects an element in the Design panel
 * (DesignPanel.tsx) and measures between two with Alt; with nothing selected the panel shows the
 * design's Styles (DesignStyles.tsx), whose Save writes a version the editor takes as its own. Esc
 * leaves either. With Select, the Design panel's fields edit an HTML design directly
 * (useDesignEditing.ts): the edits are pending like Code's (Unsaved, Save / Ctrl+S, Keep as draft, the
 * conflict banner) and Save writes them through `artifacts.applyDesignEdits`, then the Styles tab's
 * variable edits (designDrafts.ts); Code is read-only meanwhile, its notice offering Save, Discard
 * (with Undo discard) and Show in Design panel. An edit Save cannot write stays as a request for the agent.
 *
 * Save writes a new numbered version (`artifacts.save` with `baseVersion`; `artifacts.writeFiles`
 * for an artifact of several files). When an agent saves while the artifact is open
 * (`artifacts.changed` reloads `detail`), the editor loads it and says "Updated by <agent>"; with
 * unsaved edits it keeps them and shows a conflict banner instead.
 *
 * An artifact of several files (ADR 0014) gets a Files panel: the entry opens in the editors above,
 * any other text file in Monaco (FilesPanel.tsx), an image inline, and a design's other pages offer
 * "Open on this page". With no files yet (version 0, a link being retrieved or a failed retrieval)
 * the retrieval status stands in for the editors.
 *
 * On a phone (screen-artifacts.md › An open artifact on a phone) the artifact and its agent show one at a time (phone.tsx), the header has
 * Save only when there is something to save and the rest in More, the view switch shares a row with the part switch, and Files and
 * the Outline are sheets.
 *
 * A whiteboard's More actions has Turn into a design…: a new design in the same project and location,
 * its agent started with the saved whiteboard as a PNG (whiteboardPng.ts) and its id to read the text
 * from (startDesign.ts); the screen then opens the design on its Agent panel.
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { HTML_DESIGN_ENTRY, type AgentSummary, type ArtifactFile, type ArtifactMeta, type CommandOutput, type PreviewTool, type VideoExportOptions } from '@oide/protocol';
import { Badge, Button, Dialog, DiffStat, Icon, IconButton, Kbd, Menu, SegmentedControl, Select, Spinner, cn, fieldClass, isPhone } from '@oide/ui';
import { formatSize } from '../../lib/attachments';
import { invokeOr, ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { trackArtifactCompareLayout, trackArtifactCompareOpened, trackArtifactPreviewSize, trackArtifactVariants, trackArtifactVersionRestored, trackDesignEdit } from '../../lib/telemetry';
import { isWebMode, webDesignExport } from '../../lib/web/bridge';
import { MAIN_MIN_CLASS } from '../../lib/panels';
import { usePhone, useTurned, useWritingLow } from '../../lib/phone';
import { useKeyboardOpen } from '../../lib/viewport';
import { useKeymapScope } from '../../lib/useKeymap';
import { useAgents } from '../../stores/agents';
import { toast, useUi } from '../../stores/ui';
import { useSettings } from '../../stores/settings';
import { Sheet } from '../../components/Sheet';
import { ExtensionArtifactView } from '../../extensions/ExtensionArtifactView';
import { artifactTypeOf } from '../../extensions/model';
import { useExtensions } from '../../extensions/store';
import { ArtifactHeader } from './ArtifactHeader';
import { DesignCardsStrip } from './DesignCards';
import { DesignCommentPreview, DocCommentPreview, PreviewToolSwitch } from './Comments';
import { DocOutline, DocOutlineList } from './DocOutline';
import { designExportItems, downloadExport, exportDoneMessage, exportPageOf, exportProgressMessage, exportVideo, previewExportSize, unsavedExportNote, type ExportRequest } from './exportDesign';
import { ExportVideoDialog } from './ExportVideoDialog';
import { CheckButton } from './DesignCheck';
import { FilesPanel, useArtifactFile, type ArtifactFileState } from './FilesPanel';
import { hasDesignEdits, hasVariableEdits, useArtifactDrafts, usePreviewDraftPush, usePreviewDraftRev } from './draftStore';
import { assetsOf, effectiveEdits, refusedLabel, sectionCounts, splitEdits, toDesignEdits, type InsertWhat, type PendingEdit } from './designEdits';
import { discardDesignDrafts, saveVariableEdits } from './designDrafts';
import { keepDesignEdits, type SourceAt } from './useDesignEditing';
import { InsertTools } from './InsertTools';
import { loadPins, useArtifactFeedback, type ContentView } from './feedbackStore';
import { AgentSide, ArtifactPartSwitch, useArtifactPart } from './phone';
import { PHONE_EDGES, PHONE_TOOLS } from './phoneClasses';
import { PhonePreviewMenu } from './PhonePreviewMenu';
import { usePreviewSizes, usePreviewSizing } from './previewSizeStore';
import { DesignCanvas, canvasPages } from './Canvas';
import { FixImportPanel } from './FixImportPanel';
import { usePlanBuild } from './PlanBuild';
import { useResearchHandoff } from './Research/handoff';
import { ResearchStrip } from './Research/ResearchRecord';
import { VisualCompare } from './VisualCompare';
import { HistoryView } from './HistoryView';
import type { VersionDiffHandle, VersionDiffStats } from './VersionDiff';
import { RetrievalStatus, useRetrieval } from './Retrieval';
import { startDesign } from './startDesign';
import { moveMenuItems, placeLabel } from './move';
import { Variations } from './Variations';
import {
  KIND_LABEL,
  isResearch,
  DEFAULT_CUSTOM,
  PREVIEW_SIZES,
  authorLabel,
  contentForDiff,
  designFromWhiteboardTitle,
  imageDataUrl,
  isImagePath,
  isPagePath,
  languageForPath,
  liveDecision,
  sizingForWidth,
  sourceLanguage,
  formatPreviewDims,
  parsePreviewDims,
  previewSizeWidth,
  promotePlan,
  promoteReads,
  restorableSide,
  stepCompareSides,
  goneCompareSides,
  isNotKeptMessage,
  notKeptMessage,
  variantPins,
  validateContent,
  variantsOf,
  versionLabel,
  versionShortLabel,
  versionsKeptFor,
  whiteboardBrief,
  startingCodeLayout,
  type CodeLayout,
  type DesignVariant,
  type FeedbackPin,
  type FrameFit,
  type PreviewSize,
  type PreviewDims,
  type PreviewSizing,
} from './model';

const SourceEditor = lazy(() => import('./SourceEditor'));
const VersionDiff = lazy(() => import('./VersionDiff'));
const WhiteboardEditor = lazy(() => import('./WhiteboardEditor'));

type Detail = CommandOutput<'artifacts.get'>;
/**
 * The content pane: `edit` is Code (whiteboards: the Board), `preview` the preview, `canvas` a design's Canvas,
 * `history` every saved version full size (HistoryView.tsx), `compare` the diff, `variants` a design's
 * Variations (only while it has some).
 */
export type ViewerMode = 'edit' | 'preview' | 'canvas' | 'history' | 'compare' | 'variants';
/** A side of the comparison: a version number or the unsaved draft. */
export type CompareSide = number | 'draft';

export interface ViewerProps {
  detail: Detail;
  projectName: string;
  initialMode?: ViewerMode;
  /** Versions to compare when opening in Compare. */
  compare?: { from: CompareSide; to: CompareSide };
  onClose: () => void;
  onSaved: (meta: ArtifactMeta, content: string) => void;
  /** New meta from main without new content (a retrieval started or was cancelled, a new entry). */
  onMeta: (meta: ArtifactMeta) => void;
  /** A broken import was replaced by a new artifact (the empty one is deleted). */
  onReplaced: (meta: ArtifactMeta) => void;
  /** Turn into a design… made a design (`agent`: its agent, `null` when it could not start). */
  onDesignStarted?: (meta: ArtifactMeta, agent: AgentSummary | null) => void;
  onRename: () => void;
  /** More actions › Move to repository… / Move to Personal… (move.ts). */
  onMove?: () => void;
  onDelete: () => void;
}

interface Other {
  version: number;
  content: string;
  author: string | undefined;
}

export function Viewer({
  detail,
  projectName,
  initialMode,
  compare: initialCompare,
  onClose,
  onSaved,
  onMeta,
  onReplaced,
  onDesignStarted,
  onRename,
  onMove,
  onDelete,
}: ViewerProps) {
  const { meta } = detail;
  const kind = meta.kind;
  const agents = useAgents((s) => s.byId);
  const agentTitle = (id: string) => agents[id]?.title;

  const installed = useExtensions((s) => s.installed);
  const extType = artifactTypeOf(installed, meta.type);
  /** The saved version the editor is based on. */
  // Unsaved edits kept when the screen was left (draftStore.ts): resume them. When the artifact moved
  // on meanwhile, the draft keeps its old base and the conflict banner below takes over.
  const [resumed] = useState(() => {
    const d = useArtifactDrafts.getState().drafts[detail.meta.id];
    // A draft of another entry file (an agent moved the artifact's page) is not this file's text.
    return d && d.entry === detail.meta.entry && d.baseVersion <= detail.meta.version && d.draft !== d.baseline ? d : undefined;
  });
  // Whiteboards open on the board; docs and designs on the last choice of Preview or Code, or on
  // Code when unsaved edits come back (extension types always start on their own viewer, Preview).
  const [mode, setModeState] = useState<ViewerMode>(
    () => initialMode ?? (kind === 'whiteboard' ? 'edit' : meta.type ? 'preview' : resumed ? 'edit' : lastView(useArtifactFeedback.getState().view, kind)),
  );
  /** The Preview toolbar's tool: Select (designs) or Comment, at most one; null is the plain preview. */
  const [tool, setTool] = useState<PreviewTool | null>(null);
  /** A design Preview's Layers panel (the toolbar's Layers, Alt+1), kept while the app runs. */
  const layersOpen = useArtifactFeedback((s) => s.layersOpen);
  const setLayersOpen = useArtifactFeedback((s) => s.setLayersOpen);
  /** Whether the design frame is served by main with its picker (not srcdoc, not a React notice). */
  const [pickable, setPickable] = useState(false);
  /** Preview › Check: bumped per click (the design frame runs its checks once per number). */
  const [checkRequest, setCheckRequest] = useState(0);
  /** The Insert group (F / T): each new number inserts at the preview's selection (Comments.tsx). */
  const [insertRequest, setInsertRequest] = useState<{ n: number; what: InsertWhat; file?: File } | undefined>(undefined);
  const requestInsert = (what: InsertWhat, file?: File) => setInsertRequest((r) => ({ n: (r?.n ?? 0) + 1, what, ...(file ? { file } : {}) }));
  const [checking, setChecking] = useState(false);
  const phone = usePhone();
  const turned = useTurned();
  const writingLow = useWritingLow();
  /** On a phone: the artifact, or its agent. */
  const part = useArtifactPart(meta.id);
  const showArtifact = () => useArtifactFeedback.getState().showPart(meta.id, 'artifact');
  /** On a phone: the sheet that is open. */
  const [sheet, setSheet] = useState<'files' | 'outline' | null>(null);
  // Its comment pins, kept in oIDE's database (read once per session; whiteboards have none).
  useEffect(() => {
    if (kind !== 'whiteboard') void loadPins(meta.id);
  }, [kind, meta.id]);
  /** The design Preview's Size (remembered per artifact across restarts, previewSizeStore.ts) and where the frame sits. */
  const sizing = usePreviewSizing(meta.id);
  const sizeWidth = previewSizeWidth(sizing);
  const changeSizing = (next: PreviewSizing, where: 'preview' | 'compare' | 'canvas', via: 'click' | 'key') => {
    const cur = usePreviewSizes.getState().byArtifact[meta.id];
    const changed = (cur?.size ?? 'fit') !== next.size || !!cur?.landscape !== !!next.landscape || cur?.custom?.w !== next.custom?.w || cur?.custom?.h !== next.custom?.h;
    if (!changed) return;
    usePreviewSizes.getState().setSizing(meta.id, next);
    trackArtifactPreviewSize(next.size, { landscape: !!next.landscape && next.size !== 'fit', where, via });
  };
  const [fit, setFit] = useState<FrameFit | null>(null);
  /** Preview on another page than the entry (a Canvas frame opened in Preview); null is the entry. */
  const [previewPage, setPreviewPage] = useState<string | null>(null);
  /** Where Show in Code put the cursor (the file, and its place); cleared once you go elsewhere. */
  const [reveal, setReveal] = useState<{ path: string; at: { line: number; column: number } | { offset: number } } | null>(null);
  const setMode = (m: ViewerMode) => {
    setModeState(m);
    setPreviewPage(null);
    if (m !== 'edit') setReveal(null);
    // Preview and Canvas each have their own frames: a tool does not carry from one to the other.
    if (m !== mode) setTool(null);
    if (kind !== 'whiteboard' && m !== 'compare' && m !== 'variants' && m !== 'history') useArtifactFeedback.getState().setView(m === 'edit' ? 'code' : m === 'canvas' ? 'canvas' : 'preview');
  };
  /** A Canvas frame's label, double-clicked: Preview on that page at that size. */
  const openInPreview = (page: string, width: number) => {
    setMode('preview');
    setPreviewPage(page === meta.entry ? null : page);
    // The frame's width as it is: its named size, else Custom at that width (portrait).
    const named = sizingForWidth(width);
    changeSizing(named.size === 'custom' ? named : { ...sizing, size: named.size, landscape: false }, 'canvas', 'click');
  };
  const [base, setBase] = useState(resumed ? { version: resumed.baseVersion, content: resumed.baseContent } : { version: meta.version, content: detail.content });
  const [draft, setDraft] = useState(resumed ? resumed.draft : detail.content);
  /** What "unchanged" looks like: the base content, or (whiteboards) Excalidraw's serialisation of it. */
  const [baseline, setBaseline] = useState<string | null>(resumed ? resumed.baseline : kind === 'whiteboard' ? null : detail.content);
  const [sceneKey, setSceneKey] = useState(0);
  const [notice, setNotice] = useState<Other | null>(null);
  const [conflict, setConflict] = useState<Other | null>(null);
  const [compare, setCompare] = useState<{ from: CompareSide; to: CompareSide } | null>(
    initialCompare ?? null,
  );
  /** Bumped by each "Compare" / "See changes" click: Compare opens afresh (a design's on Visual). */
  const [compareKey, setCompareKey] = useState(0);
  /** A doc Preview's Outline: the heading last picked (DocOutline.tsx). */
  const [outlineJump, setOutlineJump] = useState<{ id: string; n: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const own = useRef(new Set<number>());
  const dirty = baseline !== null && draft !== baseline;
  // The Design panel's edits waiting for Save (draftStore.ts `design`; not the requests for the agent).
  const designDirty = useArtifactDrafts((s) => hasDesignEdits(s, meta.id));
  const [savingDesign, setSavingDesign] = useState(false);
  const live = useRef({ base, dirty, designDirty, entry: meta.entry });
  /** The entry file the editor's text belongs to (`live.entry` moves as soon as an agent changes it). */
  const draftEntry = useRef(meta.entry);
  live.current = { ...live.current, base, dirty, designDirty };
  // A kept draft of an entry file the artifact no longer opens on (an agent changed its page since):
  // it is not this file's text, so it is dropped (by the effect below) and the user is told.
  const [staleDraft] = useState(() => {
    const d = useArtifactDrafts.getState().drafts[detail.meta.id];
    return Boolean(d && d.entry !== detail.meta.entry);
  });
  const staleToasted = useRef(false);
  useEffect(() => {
    if (!staleDraft || staleToasted.current) return;
    staleToasted.current = true;
    toast(`${meta.title} now opens on another page, so your unsaved edits to the old one were discarded.`, 'warning');
  }, [staleDraft, meta.title]);
  // Keep the unsaved entry edits outside this component so leaving the screen does not lose them.
  // Not cleared on unmount: that is the point. Save, "Use theirs" and Discard make it not dirty or clear it.
  useEffect(() => {
    const drafts = useArtifactDrafts.getState();
    if (dirty && baseline !== null) drafts.set(meta.id, { baseVersion: base.version, baseContent: base.content, baseline, entry: draftEntry.current, draft });
    else drafts.clear(meta.id);
  }, [dirty, baseline, draft, base, meta.id]);
  // Design panel edits kept from an earlier visit, or brought back by Undo discard, made on a version
  // the artifact has moved on from: the conflict banner asks Keep mine or Use theirs (the frame shows
  // the current version meanwhile).
  const restores = useArtifactDrafts((s) => s.restores[meta.id] ?? 0);
  useEffect(() => {
    const d = useArtifactDrafts.getState().design[meta.id];
    // Only edits Save would still write: steps whose every change was reset leave nothing to keep.
    if (d && effectiveEdits(d.steps).some((e) => e.writable) && d.baseVersion < meta.version) {
      setConflict((c) => c ?? { version: meta.version, content: detail.content, author: authorOf(meta.version) });
    }
    // On open, and after each Undo discard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restores]);
  const retrieval = useRetrieval(meta, onMeta);
  // Several files: the Files panel, and one other file open at a time (null = the entry).
  const multi = (meta.fileCount ?? 1) > 1;
  const [files, setFiles] = useState<ArtifactFile[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [switchTo, setSwitchTo] = useState<string | null>(null);
  const otherPath = multi && selected && selected !== meta.entry ? selected : null;
  const otherInfo = otherPath ? files?.find((f) => f.path === otherPath) : undefined;
  // A design's variations (pages under variants/): the Variations view, only while there are some.
  const variants = useMemo(() => (kind === 'design' && !meta.type && files ? variantsOf(files) : []), [kind, meta.type, files]);
  /** The variant whose page Preview shows (Variations › Comment), if `previewPage` is one. */
  const previewVariant = previewPage ? variants.find((v) => v.previewPath === previewPage) : undefined;
  /** The variant last used (Use this one), for Discard the others. */
  const [usedVariant, setUsedVariant] = useState<string | null>(null);
  /** Variations › Discard of variants with comments on their pages: asked first (how many comments go). */
  const [confirmDiscard, setConfirmDiscard] = useState<{ list: DesignVariant[]; comments: number } | null>(null);
  // The last variation used or discarded (or a version without them): back to the Preview, at once.
  const view: ViewerMode = mode === 'variants' && !variants.length ? 'preview' : mode;
  // An updater, not `setModeState('preview')`: this effect can still be pending when a click on
  // another view lands (React flushes it after that click's update on a slow machine), and its
  // stale `mode` would then put that click back on Preview.
  useEffect(() => {
    if (mode === 'variants' && !variants.length) setModeState((m) => (m === 'variants' ? 'preview' : m));
  }, [mode, variants.length]);
  useEffect(() => {
    if (!multi) return setFiles(null);
    let on = true;
    invokeOr('artifacts.files', { id: meta.id }, [])
      .then((list) => on && setFiles(list))
      .catch((err) => on && setError(`Couldn't list the files: ${ipcErrorMessage(err)}`));
    return () => {
      on = false;
    };
  }, [meta.id, meta.version, multi]);

  // A broken import puts the cursor in its paste box instead. A layout effect, so focus moves in
  // the commit that opens the view: a passive effect could run after the first keypress and take
  // focus back from what that key moved it to (seen as a flaky test on a slow CI runner).
  useLayoutEffect(() => {
    if (!meta.brokenImport) headingRef.current?.focus();
    // On open only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const authorOf = (version: number) => detail.versions.find((v) => v.version === version)?.author;
  const file = useArtifactFile({
    id: meta.id,
    path: otherPath && otherInfo?.text !== false ? otherPath : null,
    version: meta.version,
    authorOf,
    own,
    onSaved: (next) => {
      toast(`Saved ${otherPath} as v${next.version}`, 'success');
      onSaved(next, base.content);
    },
  });
  const anyDirty = dirty || file.dirty || designDirty;
  // A design's Plan the build… (screen-artifacts.md › Plan the build): the header and More actions. The
  // planner reads the saved version, so unsaved edits make it Save and plan… (off with a conflict open).
  const saveEdits = {
    unsaved: anyDirty,
    canSave: !conflict && !file.conflict,
    save: async () => {
      if (file.dirty) await file.save();
      if (live.current.dirty || live.current.designDirty) await save();
    },
  };
  const planBuild = usePlanBuild(meta, saveEdits);
  // A research record's hand-over (research.md › Hand-over): Plan cards…, Create design… and Write doc…,
  // in the header before Save and in More actions; Save and … with unsaved edits, as Plan the build.
  const handoff = useResearchHandoff(meta, saveEdits);

  // Live preview of unsaved design edits (draftStore.ts): main previews the entry's and the open
  // file's unsaved text, sent a moment after typing stops; dropped on save, discard and close.
  const livePreview = kind === 'design' && !extType && !meta.brokenImport && meta.version > 0;
  usePreviewDraftPush(meta.id, livePreview ? draftEntry.current : null, dirty ? draft : null, meta.version);
  usePreviewDraftPush(meta.id, livePreview && otherPath && file.base ? otherPath : null, file.dirty ? file.draft : null, meta.version);
  const draftRev = usePreviewDraftRev(meta.id);
  const onDraft = livePreview && draftRev !== undefined;

  // An artifacts.changed reload brought a newer version: ours, someone else's, or a conflict.
  useEffect(() => {
    const incoming = {
      version: detail.meta.version,
      content: detail.content,
      author: authorOf(detail.meta.version),
    };
    // The entry moved to another file ("Open on this page", or an agent): the editor starts from it.
    if (detail.meta.entry !== live.current.entry) {
      live.current.entry = detail.meta.entry;
      if (!live.current.dirty) return loadOther(incoming, false);
    }
    const d = liveDecision({
      baseVersion: live.current.base.version,
      incomingVersion: incoming.version,
      ownVersions: own.current,
      dirty: live.current.dirty || live.current.designDirty,
    });
    // A version that left the entry as it was (another file changed): no reload, no conflict. Design
    // panel edits are anchored in the version they were made on, so for them any new version is one.
    if ((d === 'reload' || d === 'conflict') && incoming.content === live.current.base.content && !live.current.designDirty) {
      setBase({ version: incoming.version, content: incoming.content });
      return;
    }
    if (d === 'own') setBase({ version: incoming.version, content: incoming.content });
    else if (d === 'reload') loadOther(incoming, true);
    else if (d === 'conflict') setConflict(incoming);
    // Only a new version, content or entry matters here; the rest is read through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.meta.version, detail.content, detail.meta.entry]);

  /** Replace the editor content with another saved version (an agent's, or "Use theirs"). */
  const loadOther = (o: Other, announce: boolean) => {
    draftEntry.current = detail.meta.entry;
    setBase({ version: o.version, content: o.content });
    setDraft(o.content);
    setBaseline(kind === 'whiteboard' ? null : o.content);
    setSceneKey((k) => k + 1);
    setConflict(null);
    setError(null);
    setNotice(announce ? o : null);
  };

  const requestClose = () => (anyDirty ? setConfirmClose(true) : onClose());
  useKeymapScope('artifact-viewer', {
    'view.back': () => {
      // Esc inside the whiteboard belongs to Excalidraw (deselect, close a menu).
      if (document.activeElement?.closest('.oide-whiteboard')) return;
      requestClose();
    },
  });

  // A ref, not state: two Ctrl/Cmd+S handlers (the editor's and the view's) can fire in one tick.
  const savingNow = useRef(false);
  /**
   * Save the Design panel's edits: one version through `artifacts.applyDesignEdits` (on top of the
   * conflict's version when one is open: Keep mine), then the variable edits as another. Edits main
   * refused are never dropped: they stay as requests for the agent, with why (an element written as
   * code, one that moved, …), named in a toast and listed in the Design panel.
   */
  /** True when the edits went through (false: busy, or it failed and says why), for Save and export. */
  const saveDesign = async (): Promise<boolean> => {
    if (savingNow.current) return false;
    savingNow.current = true;
    setSavingDesign(true);
    setError(null);
    try {
      if (!(await writeDesignEdits())) return false;
      if (!hasVariableEdits(useArtifactDrafts.getState(), meta.id)) return true;
      const r = await saveVariableEdits(meta);
      if (r.status === 'saved') {
        stylesSaved(r.meta);
        // Keep mine with only variable edits: they are on top now.
        if (!hasDesignEdits(useArtifactDrafts.getState(), meta.id)) setConflict(null);
      }
      else if (r.status === 'error') setError(r.error);
      return r.status !== 'error';
    } finally {
      savingNow.current = false;
      setSavingDesign(false);
    }
  };
  /** The field, Layers and Insert edits as one version; false when it failed (a conflict, an error). */
  const writeDesignEdits = async (): Promise<boolean> => {
    const d = useArtifactDrafts.getState().design[meta.id];
    if (!d) return true;
    const pairs = splitEdits(d.steps)
      .save.map((e) => [e, toDesignEdits([e])[0]] as const)
      .filter((p): p is readonly [PendingEdit, NonNullable<(typeof p)[1]>] => !!p[1]);
    if (!pairs.length) return true;
    const over = conflict;
    try {
      // New images (Insert › Image, Replace) go with the edits that name them.
      const assets = assetsOf(pairs.map((p) => p[0]));
      const r = await oide.invoke('artifacts.applyDesignEdits', { id: meta.id, baseVersion: d.baseVersion, edits: pairs.map((p) => p[1]), ...(over ? { over: over.version } : {}), ...(assets.length ? { assets } : {}) });
      const refused = new Set(r.refused.map((x) => x.index));
      keepDesignEdits(meta.id, (e) => !e.writable, r.meta?.version);
      trackDesignEdit('saved', sectionCounts(pairs.filter((_, i) => !refused.has(i)).map((p) => p[0])));
      // Never dropped: what main could not write stays as a request for the agent, with why. Text or
      // classes written as code keep their source (the element is still there); the others go by
      // their selector, since their source no longer points where it did.
      const toAsk = r.refused.map((x): PendingEdit => {
        const { src, ...rest } = pairs[x.index]![0];
        return { ...rest, ...(x.reason === 'expression' && src ? { src } : {}), writable: false, refused: x.reason };
      });
      if (toAsk.length) {
        useArtifactDrafts.getState().pushDesign(meta.id, r.meta?.version ?? d.baseVersion, { edits: toAsk });
        trackDesignEdit('refused', sectionCounts(toAsk));
      }
      const code = r.refused.filter((x) => x.reason === 'expression');
      const other = r.refused.filter((x) => x.reason !== 'expression');
      if (code.length && !other.length) toast(`${code.length === 1 ? 'One change is' : `${code.length} changes are`} written as code in the design: use Ask the agent to make ${code.length === 1 ? 'it' : 'them'}.`, 'info');
      else if (toAsk.length) {
        const names = toAsk.map((e, i) => refusedLabel(e, r.refused[i]!.reason));
        toast(`${names.length === 1 ? "One change couldn't" : `${names.length} changes couldn't`} be saved: ${names.slice(0, 3).join('; ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}. ${names.length === 1 ? 'It stays' : 'They stay'} in the Design panel as ${names.length === 1 ? 'a request' : 'requests'} for the agent.`, 'warning');
      }
      if (r.meta) {
        own.current.add(r.meta.version);
        const fresh = await oide.invoke('artifacts.get', { id: meta.id });
        loadOther({ version: fresh.meta.version, content: fresh.content, author: 'user' }, false);
        onSaved(fresh.meta, fresh.content);
        toast(`Saved ${meta.title} as v${r.meta.version}`, 'success');
        return true;
      }
      return true;
    } catch (err) {
      if (ipcErrorCode(err) === 'conflict') {
        try {
          const fresh = await oide.invoke('artifacts.get', { id: meta.id });
          setConflict({ version: fresh.meta.version, content: fresh.content, author: fresh.versions.find((v) => v.version === fresh.meta.version)?.author });
        } catch {
          setError(ipcErrorMessage(err));
        }
      } else setError(ipcErrorMessage(err));
      return false;
    }
  };
  /** The close dialog's Discard: the Design panel's pending edits go (requests and variable edits too). */
  const dropDesign = () => {
    const d = useArtifactDrafts.getState().design[meta.id];
    useArtifactDrafts.getState().setDesignVars(meta.id, null);
    if (!d) return;
    const { save: pending, ask } = splitEdits(d.steps);
    useArtifactDrafts.getState().setDesign(meta.id, null);
    trackDesignEdit('discarded', sectionCounts([...pending, ...ask]));
  };
  /** The read-only Code notice's Show in Design panel: the Preview with Select on. */
  const showDesignPanel = () => {
    setMode('preview');
    setTool('select');
  };
  /** True when a new version was saved (false: nothing to save, or it failed and says why). */
  const save = async (): Promise<boolean> => {
    if (!dirty && designDirty) return saveDesign();
    if (!dirty || saving || savingNow.current) return false;
    const content = draft;
    const invalid = validateContent(kind, content);
    if (invalid) {
      setError(invalid);
      return false;
    }
    savingNow.current = true;
    setSaving(true);
    setError(null);
    // With a conflict open, saving keeps your version on top of theirs (theirs stays in History).
    const over = conflict;
    try {
      const note = over ? `Edited by you over v${over.version}` : 'Edited by you';
      const baseVersion = over ? over.version : base.version;
      // Several files: only the entry changes in the new version, the other files stay as they are.
      const next = multi
        ? await oide.invoke('artifacts.writeFiles', { id: meta.id, files: [{ path: meta.entry, encoding: 'utf8', data: content }], note, baseVersion })
        : await oide.invoke('artifacts.save', { id: meta.id, content, note, baseVersion });
      own.current.add(next.version);
      draftEntry.current = meta.entry;
      setBase({ version: next.version, content });
      setBaseline(content);
      setConflict(null);
      setNotice(null);
      onSaved(next, content);
      toast(`Saved ${meta.title} as v${next.version}`, 'success');
      return true;
    } catch (err) {
      if (ipcErrorCode(err) === 'conflict') {
        try {
          const fresh = await oide.invoke('artifacts.get', { id: meta.id });
          setConflict({
            version: fresh.meta.version,
            content: fresh.content,
            author: fresh.versions.find((v) => v.version === fresh.meta.version)?.author,
          });
        } catch {
          setError(ipcErrorMessage(err));
        }
      } else setError(ipcErrorMessage(err));
      return false;
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  };

  const views: Array<{ value: ViewerMode; label: string }> =
    kind === 'whiteboard'
      ? [
          { value: 'edit', label: 'Board' },
          { value: 'history', label: 'History' },
          { value: 'compare', label: 'Compare' },
        ]
      : [
          { value: 'preview', label: 'Preview' },
          ...(kind === 'design' && !extType ? [{ value: 'canvas' as const, label: 'Canvas' }] : []),
          { value: 'edit', label: 'Code' },
          ...(!extType ? [{ value: 'history' as const, label: 'History' }] : []),
          { value: 'compare', label: 'Compare' },
          ...(variants.length ? [{ value: 'variants' as const, label: 'Variations' }] : []),
        ];
  // Over the content; on a phone in the row of the part switch.
  const viewSwitch = <SegmentedControl label="View" options={views} value={view} onChange={setMode} />;
  const canComment = (view === 'preview' || view === 'canvas') && kind !== 'whiteboard' && !extType;
  const canSize = view === 'preview' && kind === 'design' && !extType;
  const commentBlocked = kind === 'design' && !pickable ? 'Comments and Select need the live preview, which the desktop app serves for the saved version.' : undefined;
  // Comments point at elements of the saved version: off while the preview shows unsaved edits.
  // (Only the entry's Preview shows them: Canvas frames and another page opened in Preview are saved.)
  const commentOnDraft = onDraft && mode === 'preview' && !previewPage ? 'The preview shows your unsaved changes. Save them to comment on the page.' : undefined;
  const shownTool = commentBlocked || (tool === 'comment' && commentOnDraft) ? null : tool;
  // V / C switch the tool (a second press turns it off); not while typing (the keymap leaves fields alone).
  const toolKey = (t: PreviewTool) => {
    if (t === 'select' && kind !== 'design') return;
    if (t === 'comment' && commentOnDraft) return;
    setTool((cur) => (cur === t ? null : t));
  };
  // On a phone with the keyboard open (a comment, a field of the Design sheet, text in the page) the switches and tools
  // give their room to the page and the form. Not for a field among the tools: hiding it would close the keyboard again.
  const keyboard = useKeyboardOpen();
  const tools = useRef<HTMLDivElement>(null);
  const [typing, setTyping] = useState(false);
  useLayoutEffect(() => setTyping(keyboard && !tools.current?.contains(document.activeElement)), [keyboard]);
  const quiet = phone && typing && part === 'artifact' && canComment && otherPath === null;
  const canCheck = canComment && view === 'preview' && kind === 'design';
  const checkBlocked = !pickable ? 'Checks need the live preview, which the desktop app serves for the saved version.' : undefined;

  const openCompare = (sides: { from: CompareSide; to: CompareSide }) => {
    setCompare(sides);
    setCompareKey((k) => k + 1);
    setMode('compare');
    // Asked for from the Agent panel too (a conversation's versions).
    showArtifact();
  };

  /** Compare's code diff: two columns or one. */
  const [codeLayout, setCodeLayout] = useState<CodeLayout>(() => startingCodeLayout({ phone: isPhone(), panelOpen: useArtifactFeedback.getState().panelOpen }));

  /**
   * History's and Compare's Restore: the whole snapshot of `version` (every file, and its entry)
   * becomes a new version (`artifacts.restore`), which the editors then start from. Resolves to it.
   */
  const [restoring, setRestoring] = useState(false);
  const restoreBlocked = anyDirty ? 'Save or discard your changes first: Restore makes a new version from the past one.' : undefined;
  const restoreVersion = async (version: number, from: 'history' | 'compare'): Promise<number | undefined> => {
    if (restoring || restoreBlocked) return undefined;
    setRestoring(true);
    setError(null);
    try {
      // Its entry's text, for the editors (the restore brings back every file and the entry it had).
      const { content } = await oide.invoke('artifacts.readVersion', { id: meta.id, version });
      const next = await oide.invoke('artifacts.restore', { id: meta.id, version, baseVersion: base.version });
      own.current.add(next.version);
      loadOther({ version: next.version, content, author: 'user' }, false);
      onSaved(next, content);
      trackArtifactVersionRestored(from, kind);
      toast(`Restored v${version} as v${next.version}`, 'success');
      return next.version;
    } catch (err) {
      setError(ipcErrorCode(err) === 'conflict' ? 'Someone saved a newer version meanwhile. Try again.' : `Couldn't restore v${version}: ${ipcErrorMessage(err)}`);
      return undefined;
    } finally {
      setRestoring(false);
    }
  };

  /** Files panel: open another file; unsaved edits to the one open (not the entry) need a confirm. */
  const select = (path: string) => {
    const next = path === meta.entry ? null : path;
    if (next === otherPath) return;
    if (file.dirty) return setSwitchTo(path);
    setSelected(next);
    setError(null);
  };

  const pickFile = (path: string) => {
    setReveal(null);
    select(path);
  };
  // Not over History and Compare: they show whole versions, and need the room.
  const filesButton = phone && multi && (otherPath !== null || (view !== 'history' && view !== 'compare')) && (
    <Button icon="folder" aria-haspopup="dialog" onClick={() => setSheet('files')} className="shrink-0" {...(canSize && otherPath === null ? { 'aria-label': 'Files' } : {})}>
      {canSize && otherPath === null ? null : 'Files'}
    </Button>
  );
  const jumpTo = (id: string) => setOutlineJump((j) => ({ id, n: (j?.n ?? 0) + 1 }));

  /** Design panel › Show in Code: Code on the element's file, the cursor at its place. */
  const showInCode = (at: SourceAt) => {
    const path = multi ? at.file : meta.entry;
    setMode('edit');
    select(path);
    setReveal({ path, at: 'line' in at ? { line: at.line, column: at.column } : { offset: at.offset } });
  };

  /** "Open on this page": a new version whose entry is `path` (no file changes). */
  const openOn = async (path: string) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const next = await oide.invoke('artifacts.writeFiles', { id: meta.id, entry: path, note: `Opens on ${path}`, baseVersion: meta.version });
      own.current.add(next.version);
      setSelected(null);
      onMeta(next);
      toast(`${meta.title} now opens on ${path}`, 'success');
    } catch (err) {
      setError(ipcErrorCode(err) === 'conflict' ? 'Someone saved a newer version meanwhile. Try again.' : ipcErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  /**
   * The Undo on Use this one's and Discard's toasts: the version before comes back as a new one
   * (`artifacts.restore`, only on top of the version it made: anything saved since wins) and so do the
   * comments it moved or removed (pins live outside versions, so restoring files alone would lose them).
   * Waits while there are unsaved edits, which the restored text would replace.
   */
  const undoVariants = async (o: { version: number; over: number; pins: readonly FeedbackPin[]; count: number; what: string }) => {
    if (live.current.dirty || live.current.designDirty) {
      toast(`Save or discard your changes to ${meta.title} first, then undo ${o.what} from History.`, 'warning');
      return;
    }
    try {
      const restored = await oide.invoke('artifacts.restore', { id: meta.id, version: o.version, baseVersion: o.over });
      own.current.add(restored.version);
      useArtifactFeedback.getState().putBack(meta.id, o.pins);
      setUsedVariant(null);
      trackArtifactVariants('undone', o.count);
      const fresh = await oide.invoke('artifacts.get', { id: meta.id });
      loadOther({ version: fresh.meta.version, content: fresh.content, author: 'user' }, false);
      onSaved(fresh.meta, fresh.content);
      const comments = o.pins.length ? (o.pins.length === 1 ? ' and its comment' : ` and its ${o.pins.length} comments`) : '';
      toast(`Undid ${o.what}: ${meta.title} is back as v${o.version} was${comments}.`, 'success');
    } catch (err) {
      toast(
        ipcErrorCode(err) === 'conflict'
          ? `Couldn't undo ${o.what}: a newer version of ${meta.title} was saved since. History still has v${o.version}.`
          : `Couldn't undo ${o.what}: ${ipcErrorMessage(err)}`,
        'warning',
      );
    }
  };
  /** A toast's Undo (kept up longer than a plain success toast, so there is time to take it). */
  const undoAction = (o: Parameters<typeof undoVariants>[0]) => ({ action: { label: 'Undo', run: () => void undoVariants(o) }, duration: 15000 });

  /** Variations › Use this one: the variant's page replaces the entry, as one new version (`promotePlan`). */
  const applyVariant = async (v: DesignVariant) => {
    if (saving || dirty) return;
    setSaving(true);
    setError(null);
    const before = meta.version;
    const count = variants.length;
    try {
      const [existing, reads] = await Promise.all([
        oide.invoke('artifacts.files', { id: meta.id, version: meta.version }),
        Promise.all(promoteReads(v).map(async (path) => [path, await oide.invoke('artifacts.readFile', { id: meta.id, path, version: meta.version })] as const)),
      ]);
      const plan = promotePlan({ entry: meta.entry, variant: v, contents: Object.fromEntries(reads), existing: existing.map((f) => f.path) });
      const next = await oide.invoke('artifacts.writeFiles', { id: meta.id, files: plan.files, deletes: plan.deletes, ...(plan.entry ? { entry: plan.entry } : {}), note: plan.note, baseVersion: meta.version });
      own.current.add(next.version);
      const text = plan.files.find((f) => f.path === next.entry)?.data ?? '';
      // The entry's text is the variant's now: the editors start from it, with nothing to announce.
      loadOther({ version: next.version, content: text, author: 'user' }, false);
      onSaved(next, text);
      setPreviewPage(null);
      setUsedVariant(v.name);
      // Comments on the variant's page are on the entry now (same page, same elements).
      const fb = useArtifactFeedback.getState();
      const moved = variantPins(fb.pins[meta.id] ?? [], v);
      fb.movePins(meta.id, moved.map((p) => p.id), v.react ? HTML_DESIGN_ENTRY : next.entry);
      trackArtifactVariants('used', count);
      toast(
        plan.renamed
          ? `${meta.title} now opens on variant ${v.name}. The design already had files of the same name, so the variant's are ${plan.renamed.join(', ')}.`
          : `${meta.title} now opens on variant ${v.name}`,
        'success',
        undoAction({ version: before, over: next.version, pins: moved, count, what: `using variant ${v.name}` }),
      );
    } catch (err) {
      setError(ipcErrorCode(err) === 'conflict' ? 'Someone saved a newer version meanwhile. Try again.' : `Couldn't use variant ${v.name}: ${ipcErrorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  /**
   * Variations › Discard and Discard the others: asked first when comments are pinned on those pages
   * (they go with them; the toast's Undo brings both back), at once otherwise.
   */
  const requestDiscard = (list: readonly DesignVariant[]) => {
    if (saving || !list.length) return;
    const pins = useArtifactFeedback.getState().pins[meta.id] ?? [];
    const comments = list.reduce((n, v) => n + variantPins(pins, v).length, 0);
    if (comments) setConfirmDiscard({ list: [...list], comments });
    else void discardVariants(list);
  };

  /** Variations › Discard (one) and Discard the others (every one left): their files go, as one new version. */
  const discardVariants = async (list: readonly DesignVariant[]) => {
    if (saving || !list.length) return;
    setSaving(true);
    setError(null);
    const names = list.map((v) => v.name).join(', ');
    const before = meta.version;
    try {
      const note = `Discarded ${list.length === 1 ? 'variant' : 'variants'} ${names}`.slice(0, 500);
      const next = await oide.invoke('artifacts.writeFiles', { id: meta.id, deletes: list.flatMap((v) => v.files), note, baseVersion: meta.version });
      own.current.add(next.version);
      onMeta(next);
      if (list.length === variants.length) setUsedVariant(null);
      if (previewVariant && list.includes(previewVariant)) setPreviewPage(null);
      // Their pages are gone, and the comments pinned on them with them.
      const fb = useArtifactFeedback.getState();
      const gone = list.flatMap((v) => variantPins(fb.pins[meta.id] ?? [], v));
      if (gone.length) fb.remove(meta.id, gone.map((p) => p.id));
      trackArtifactVariants('discarded', list.length);
      const comments = gone.length ? ` and ${gone.length === 1 ? 'the comment' : `the ${gone.length} comments`} on ${list.length === 1 ? 'it' : 'them'}` : '';
      toast(
        list.length === 1 ? `Discarded variant ${names}${comments}` : `Discarded ${list.length} variations${comments}`,
        'success',
        undoAction({ version: before, over: next.version, pins: gone, count: list.length, what: list.length === 1 ? `discarding variant ${names}` : `discarding ${list.length} variations` }),
      );
    } catch (err) {
      setError(ipcErrorCode(err) === 'conflict' ? 'Someone saved a newer version meanwhile. Try again.' : `Couldn't discard: ${ipcErrorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  /** Variations › Open: Preview full size on the variant's page (null: the entry), no tool on. */
  const openVariant = (v: DesignVariant | null) => {
    setMode('preview');
    setTool(null);
    setPreviewPage(v ? v.previewPath : null);
    if (v) trackArtifactVariants('opened', variants.length);
  };

  /** Variations › Comment: Preview on the variant's page with the Comment tool on. */
  const commentOnVariant = (v: DesignVariant) => {
    setMode('preview');
    setPreviewPage(v.previewPath);
    setTool('comment');
  };

  /** The Design panel's Styles tab wrote a version: ours (no "Updated by" notice); load it. */
  const stylesSaved = (next: ArtifactMeta) => {
    own.current.add(next.version);
    onMeta(next);
  };

  const noFiles = meta.version === 0;
  const fileMode = otherPath !== null;

  // Pins linked both ways (Comments.tsx): a tray row asked to show its pin, or Re-pin was chosen on a
  // lost one. The Preview comes forward on the pin's page (the entry file, if another one is open),
  // and Re-pin turns Comment on, so the next pick moves the pin.
  const pinFocus = useArtifactFeedback((s) => (s.focus?.artifactId === meta.id && s.focus.from === 'tray' ? s.focus : null));
  const repinId = useArtifactFeedback((s) => (s.repin?.artifactId === meta.id ? s.repin.id : null));
  // An ask from before this view opened (left unanswered) does not move it.
  const focusAtOpen = useRef(useArtifactFeedback.getState().focus?.seq ?? 0);
  const toPin = useRef<(id: string, repin: boolean) => void>(() => undefined);
  toPin.current = (id, repin) => {
    const pin = useArtifactFeedback.getState().pins[meta.id]?.find((p) => p.id === id);
    if (!pin || kind === 'whiteboard' || extType) return;
    showArtifact();
    if (fileMode) {
      if (file.dirty) {
        toast('Save or discard your changes to this file first: comments show on the preview.', 'info');
        if (repin) useArtifactFeedback.getState().setRepin(null);
        return;
      }
      setSelected(null);
    }
    const page = kind === 'design' && pin.page && pin.page !== meta.entry ? pin.page : null;
    if (mode !== 'preview') setMode('preview');
    setPreviewPage(page);
    if (!repin) return;
    if (onDraft && !page) {
      toast('The preview shows your unsaved changes. Save them, then Re-pin.', 'info');
      useArtifactFeedback.getState().setRepin(null);
      return;
    }
    setTool('comment');
  };
  useEffect(() => {
    if (pinFocus && pinFocus.seq > focusAtOpen.current) toPin.current(pinFocus.id, false);
  }, [pinFocus]);
  useEffect(() => {
    if (repinId) toPin.current(repinId, true);
  }, [repinId]);
  // Re-pin does not outlive the view it was asked in.
  useEffect(
    () => () => {
      const store = useArtifactFeedback.getState();
      if (store.repin?.artifactId === meta.id) store.setRepin(null);
    },
    [meta.id],
  );

  // More actions › Export (exportDesign.ts): a design's saved version, rendered by main, of the page the
  // Preview shows (a variation, a Canvas frame opened in Preview). In web mode only when the server has a
  // headless Chromium to render it in, and then as browser downloads. One at a time; an "Exporting…"
  // toast at once; the done toast offers Show in folder. Unsaved edits are named before it runs.
  const webExport = isWebMode();
  const canExport = kind === 'design' && !extType && !noFiles && !meta.brokenImport && meta.retrieval?.status !== 'retrieving' && (!webExport || webDesignExport());
  const [exporting, setExporting] = useState(false);
  const exportPage = exportPageOf(previewPage, meta.entry, previewVariant);
  const unsavedNote = unsavedExportNote(meta.version, anyDirty);
  /** An export (an image's request, or Make video's options) asked for while edits are unsaved: the confirmation names them first. */
  const [exportAsk, setExportAsk] = useState<ExportRequest | { video: VideoExportOptions; projectId?: string } | null>(null);
  // Export video… (ExportVideoDialog): starts a video agent on the Wall. Not one at a time: another video can start.
  const [videoOpen, setVideoOpen] = useState(false);
  const [videoBusy, setVideoBusy] = useState(false);
  // A design without an open project: main answered needs_project, so the dialog asks which one (until it closes).
  const [videoAskProject, setVideoAskProject] = useState(false);
  // Save and export: only when one Save covers every unsaved edit (and no conflict needs a choice first).
  const unsavedSources = [dirty, file.dirty, designDirty].filter(Boolean).length;
  const canSaveAndExport = unsavedSources === 1 && !conflict;
  const runExport = async (req: ExportRequest) => {
    if (exporting) return;
    setExporting(true);
    const progress = toast(exportProgressMessage(meta.title, req, req.page ? exportPage : undefined), 'info', { duration: 0, key: `export:${meta.id}` });
    try {
      const out = await oide.invoke('artifacts.export', { id: meta.id, ...req });
      useUi.getState().dismissToast(progress);
      if (out.status === 'download') downloadExport(out);
      const done = exportDoneMessage(meta.title, out);
      const path = out.status === 'saved' ? out.path : undefined;
      if (done) toast(done, 'success', path ? { action: { label: 'Show in folder', run: () => void revealExport(path) } } : {});
    } catch (err) {
      useUi.getState().dismissToast(progress);
      toast(`Couldn't export ${meta.title}: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };
  /** The done toast's Show in folder: main opens only what an export of this session wrote. */
  const revealExport = async (path: string) => {
    try {
      await oide.invoke('artifacts.revealExport', { path });
    } catch (err) {
      toast(`Couldn't show the export in its folder: ${ipcErrorMessage(err)}`, 'error');
    }
  };
  const requestExport = (req: ExportRequest) => {
    if (exporting) return;
    if (anyDirty) setExportAsk(req);
    else void runExport(req);
  };
  /** Make video: the dialog stays open (busy) through main's folder dialog, and closes once the agent started. */
  const closeVideo = () => {
    setVideoOpen(false);
    setVideoAskProject(false);
  };
  const runVideoExport = async (options: VideoExportOptions, projectId?: string) => {
    if (videoBusy) return;
    setVideoBusy(true);
    try {
      const out = await exportVideo(meta, options, projectId);
      if (out === 'started') closeVideo();
      else if (out === 'needs_project') setVideoAskProject(true);
    } finally {
      setVideoBusy(false);
    }
  };
  const requestVideoExport = (options: VideoExportOptions, projectId?: string) => {
    if (anyDirty) setExportAsk({ video: options, ...(projectId ? { projectId } : {}) });
    else void runVideoExport(options, projectId);
  };
  const runAsked = (req: ExportRequest | { video: VideoExportOptions; projectId?: string }) => ('video' in req ? runVideoExport(req.video, req.projectId) : runExport(req));
  const saveAndExport = async () => {
    const req = exportAsk;
    setExportAsk(null);
    if (!req) return;
    const saved = file.dirty ? await file.save() : await save();
    if (saved) await runAsked(req);
  };

  // Turn into a design… (whiteboards): the saved scene as a PNG, then a design whose agent starts with it.
  const [turning, setTurning] = useState(false);
  const turnBlocked = !meta.projectId
    ? "This whiteboard belongs to no project, and the design's agent runs in one."
    : dirty
      ? "Save the whiteboard first: the design's agent reads the saved version."
      : noFiles
        ? 'The whiteboard has nothing saved yet.'
        : undefined;
  const turnIntoDesign = async () => {
    if (turning || turnBlocked || !meta.projectId) return;
    setTurning(true);
    try {
      const { whiteboardPng } = await import('./whiteboardPng');
      const image = await whiteboardPng(base.content);
      const started = await startDesign({
        title: designFromWhiteboardTitle(meta.title),
        projectId: meta.projectId,
        location: meta.location,
        from: 'whiteboard',
        text: whiteboardBrief(meta),
        attachments: [image],
      });
      if (started.error) toast(`Created ${started.meta.title}, but its agent couldn't start: ${started.error}`, 'error');
      else toast(`Created ${started.meta.title}. Its agent is turning the whiteboard into a design.`, 'success');
      onDesignStarted?.(started.meta, started.agent);
    } catch (err) {
      toast(`Couldn't turn ${meta.title} into a design: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setTurning(false);
    }
  };
  useKeymapScope('artifact-preview-tools', { 'artifacts.selectTool': () => toolKey('select'), 'artifacts.commentTool': () => toolKey('comment') }, { enabled: canComment && !commentBlocked && !fileMode });
  useKeymapScope('artifact-preview-layers', { 'artifacts.layers': () => setLayersOpen(!layersOpen) }, { enabled: canSize && !fileMode });
  // 0-4 pick a Size (Fit, Desktop, Tablet, Mobile, Custom), Shift+R turns it to landscape and back: on a
  // design's Preview and in Compare (Visual uses the same width); not while typing.
  const sizeWhere = canSize ? 'preview' : 'compare';
  const sizeKey = (size: PreviewSize) => () => changeSizing({ ...sizing, size }, sizeWhere, 'key');
  useKeymapScope(
    'artifact-preview-size',
    {
      'artifacts.sizeFit': sizeKey('fit'),
      'artifacts.sizeDesktop': sizeKey('desktop'),
      'artifacts.sizeTablet': sizeKey('tablet'),
      'artifacts.sizeMobile': sizeKey('mobile'),
      'artifacts.sizeCustom': sizeKey('custom'),
      'artifacts.sizeLandscape': () => {
        if (sizing.size !== 'fit') changeSizing({ ...sizing, landscape: !sizing.landscape }, sizeWhere, 'key');
      },
    },
    { enabled: (canSize || (view === 'compare' && kind === 'design' && !extType)) && !fileMode },
  );
  // F / T insert a frame / a text (as in Figma); not while typing (the keymap leaves fields alone).
  useKeymapScope('artifact-preview-insert', { 'artifacts.insertFrame': () => requestInsert('frame'), 'artifacts.insertText': () => requestInsert('text') }, { enabled: canSize && !commentBlocked && !fileMode && !previewVariant });
  const savingAny = fileMode ? file.saving : saving || savingDesign;
  const canSave = fileMode ? file.dirty && !file.saving : (dirty && !saving) || (designDirty && !savingDesign);
  // A research record reads "Research record · v3" (screen-artifacts.md › Research records).
  const research = isResearch(meta);
  const metaLine = research
    ? ['Research record', noFiles ? 'no files yet' : `v${base.version}`].join(' · ')
    : [
        extType ? `${extType.label} (${extType.displayName})` : KIND_LABEL[kind],
        placeLabel(meta, projectName),
        noFiles ? 'no files yet' : `v${base.version}`,
        ...(multi ? [`${meta.fileCount} files`] : []),
      ].join(' · ');

  const switches = phone && !quiet && !meta.brokenImport && !noFiles && (
    <ArtifactPartSwitch meta={meta} label={research ? 'Record' : extType ? extType.label : KIND_LABEL[kind]} part={part} views={fileMode ? undefined : viewSwitch} inHeader={turned} />
  );

  return (
    <section
      aria-label={`${meta.title} (open)`}
      className="flex-1 min-w-0 flex flex-col"
      onKeyDown={(e) => {
        // Ctrl/Cmd+S saves from anywhere in the open view (the Preview, the agent panel); the editors
        // handle it themselves, so a key from inside one is left to it.
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's' || e.defaultPrevented) return;
        if ((e.target as Element | null)?.closest?.('.monaco-editor, .excalidraw')) return;
        e.preventDefault();
        // Same target as the Save button: the open file when one is, else the entry.
        void (fileMode ? file.save() : save());
      }}
    >
      <ArtifactHeader
        title={meta.title}
        meta={metaLine}
        metaTitle={metaLine}
        onBack={requestClose}
        headingRef={headingRef}
        badge={anyDirty && <Badge tone="warn">Unsaved changes</Badge>}
        switches={turned && switches}
        hidden={writingLow && part === 'agent'}
        strip={turned && part === 'agent' ? null : research ? <ResearchStrip artifactId={meta.id} /> : <DesignCardsStrip meta={meta} />}
        actions={
          <>
            {!phone && planBuild.available && !meta.brokenImport && !noFiles && (
              <Button size={32} icon="agents" aria-label={planBuild.label} onClick={planBuild.open} disabled={planBuild.blocked !== undefined} title={planBuild.hint}>
                {planBuild.label}
              </Button>
            )}
            {!phone &&
              handoff.available &&
              !meta.brokenImport &&
              !noFiles &&
              ([handoff.plan, handoff.design, handoff.doc] as const).map((a, i) => (
                <Button key={i} size={32} {...(i === 0 ? { icon: 'agents' as const } : {})} onClick={a.open} disabled={a.blocked !== undefined} title={a.hint}>
                  {a.label}
                </Button>
              ))}
            {!meta.brokenImport && !noFiles && (!phone || canSave || savingAny) && (
              <Button size={32} variant="primary" onClick={() => void (fileMode ? file.save() : save())} disabled={!canSave}>
                {savingAny ? 'Saving…' : 'Save'}
              </Button>
            )}
            <Menu
              label={`More actions for ${meta.title}`}
              align="end"
              trigger={exporting ? <Spinner size={14} aria-hidden="true" /> : <Icon name="more" size={16} />}
              {...(exporting ? { triggerTitle: 'Exporting…' } : {})}
              triggerClassName="h-8 w-8 rounded-md border border-line-3 text-ink-2 hover:bg-raised"
              items={[
                ...(canExport
                  ? designExportItems({
                      size: previewExportSize(sizeWidth, fit),
                      busy: exporting,
                      web: webExport,
                      ...(exportPage ? { page: exportPage } : {}),
                      ...(unsavedNote ? { unsaved: unsavedNote } : {}),
                      run: requestExport,
                      ...(webExport ? {} : { video: () => setVideoOpen(true) }),
                    })
                  : []),
                ...(kind === 'whiteboard' && onDesignStarted
                  ? [
                      {
                        id: 'design',
                        label: turning ? 'Turning into a design…' : 'Turn into a design…',
                        icon: 'image' as const,
                        disabled: turning || Boolean(turnBlocked),
                        ...(turnBlocked ? { title: turnBlocked } : {}),
                        onSelect: () => void turnIntoDesign(),
                      },
                    ]
                  : []),
                ...(planBuild.available && !meta.brokenImport && !noFiles
                  ? [{ id: 'plan-build', label: planBuild.label, disabled: planBuild.blocked !== undefined, ...(planBuild.hint ? { title: planBuild.hint } : {}), onSelect: planBuild.open }]
                  : []),
                ...(planBuild.canCreateBoard && !meta.brokenImport && !noFiles
                  ? [
                      {
                        id: 'new-board',
                        label: 'New board',
                        disabled: planBuild.creating || planBuild.createBlocked !== undefined,
                        ...(planBuild.createHint ? { title: planBuild.createHint } : {}),
                        onSelect: planBuild.createBoard,
                      },
                    ]
                  : []),
                ...(handoff.available && !meta.brokenImport && !noFiles
                  ? [
                      ...(['plan', 'design', 'doc'] as const).map((k) => {
                        const a = handoff[k];
                        return { id: `research-${k}`, label: a.label, disabled: a.blocked !== undefined, ...(a.hint ? { title: a.hint } : {}), onSelect: a.open };
                      }),
                      ...(handoff.plan.canCreateBoard
                        ? [
                            {
                              id: 'research-new-board',
                              label: 'New board',
                              disabled: handoff.plan.creating || handoff.plan.createBlocked !== undefined,
                              ...(handoff.plan.createHint ? { title: handoff.plan.createHint } : {}),
                              onSelect: handoff.plan.createBoard,
                            },
                          ]
                        : []),
                    ]
                  : []),
                { id: 'rename', label: 'Rename', onSelect: onRename },
                ...(onMove ? moveMenuItems(meta, Object.values(agents), onMove) : []),
                { id: 'delete', label: 'Delete', danger: true, icon: 'trash', onSelect: onDelete },
              ]}
            />
          </>
        }
      />

      {!fileMode && conflict && (
        <Banner tone="warn" role="alert">
          <span className="flex-1">
            <strong className="font-semibold text-ink">
              {cap(authorLabel(conflict.author, agentTitle))}
            </strong>{' '}
            saved v{conflict.version} while you were editing. Your changes are not saved yet; saving keeps
            yours as a new version on top (v{conflict.version} stays in History).
          </span>
          {dirty && (
            <Button size={28} onClick={() => openCompare({ from: conflict.version, to: 'draft' })}>
              Compare
            </Button>
          )}
          <Button size={28} variant="primary" onClick={() => void save()} disabled={saving || savingDesign}>
            Keep mine
          </Button>
          <Button
            size={28}
            variant="ghost"
            onClick={() => {
              // Field edits were made on the older version: they go, with Undo discard (which brings
              // this banner back). Variable edits stay: Save writes them on whatever version is newest.
              discardDesignDrafts(meta.id, { design: true });
              loadOther(conflict, false);
            }}
          >
            Use theirs
          </Button>
        </Banner>
      )}
      {!fileMode && !conflict && notice && (
        <Banner tone="review" role="status">
          <span className="flex-1">
            Updated by{' '}
            <strong className="font-semibold text-ink">{authorLabel(notice.author, agentTitle)}</strong> · v
            {notice.version}
          </span>
          {notice.version > 1 && (
            <Button size={28} onClick={() => openCompare({ from: notice.version - 1, to: notice.version })}>
              See changes
            </Button>
          )}
          <Button size={28} variant="ghost" onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </Banner>
      )}
      {error && (
        <div
          id="viewer-error"
          role="alert"
          className="px-5 py-2 text-[12.5px] text-bad bg-bad-bg border-b border-bad-line"
        >
          {error}
        </div>
      )}

      {fileMode && <FileBanners file={file} path={otherPath} agentTitle={agentTitle} />}

      {meta.brokenImport ? (
        <div className="flex-1 min-h-0 overflow-auto p-4">
          <div className="max-w-[720px] mx-auto">
            <FixImportPanel meta={meta} actions={retrieval} autoFocus onReplaced={onReplaced} onDelete={onDelete} />
          </div>
        </div>
      ) : noFiles ? (
        <div className="flex-1 min-h-0 overflow-auto p-4">
          <div className="max-w-[560px] mx-auto">
            {meta.retrieval ? (
              <RetrievalStatus meta={meta} actions={retrieval} onDelete={onDelete} />
            ) : (
              <p className="m-0 text-[12.5px] text-ink-3">This artifact has no files yet.</p>
            )}
          </div>
        </div>
      ) : (
      <>
      {!turned && switches}
      <div className="flex-1 min-h-0 flex phone:relative">
        <AgentSide part={part} meta={meta} version={base.version} versions={detail.versions} onCompare={(from, to) => openCompare({ from, to })} />
      <main aria-label={`${meta.title} content`} className={cn('flex-1 min-h-0 flex gap-4 p-4 phone:p-0', MAIN_MIN_CLASS, phone && part === 'agent' && 'invisible')}>
        {multi && !phone && (
          <FilesPanel
            files={files}
            entry={meta.entry}
            selected={otherPath}
            onSelect={pickFile}
          />
        )}
        {fileMode ? (
          <OtherFile
            meta={meta}
            path={otherPath}
            info={otherInfo}
            file={file}
            reveal={reveal?.path === otherPath ? reveal.at : null}
            busy={saving}
            entryDirty={dirty}
            onOpenOn={(p) => void openOn(p)}
            filesButton={filesButton}
            preview={kind === 'design' && !phone ? <PreviewPane kind={kind} meta={meta} draft={draft} saved={base} dirty={dirty} draftRev={onDraft ? draftRev : undefined} tool={null} onTool={setTool} onPickable={setPickable} /> : null}
          />
        ) : (
      <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 phone:gap-0">
        <div ref={tools} className={cn('flex items-center gap-2 flex-wrap', quiet && 'hidden')}>
          {!phone && viewSwitch}
          <div className={cn('contents phone:flex phone:w-full phone:items-center phone:gap-2 phone:py-1 phone:empty:hidden', canSize ? 'phone:gap-1.5 phone:flex-wrap phone:px-2' : PHONE_TOOLS)}>
          {filesButton}
          {view === 'preview' && kind === 'doc' && !extType && <DocOutline source={draft} onJump={jumpTo} {...(phone ? { onSheet: () => setSheet('outline') } : {})} />}
          {canSize && (
            <PreviewSizeControl sizing={sizing} fit={fit} inRow onChange={(next) => changeSizing(next, 'preview', 'click')} />
          )}
          {canSize && previewPage && (
            <span className="flex items-center gap-1 text-[11.5px] text-ink-3 phone:order-last phone:basis-full phone:min-w-0 phone:flex-wrap">
              {previewVariant ? (
                <span className="text-ink-2">
                  Variant <strong className="font-semibold text-ink">{previewVariant.name}</strong>
                </span>
              ) : (
                <span className="font-mono text-ink-2">{previewPage}</span>
              )}
              <Button size={28} variant="ghost" onClick={() => setPreviewPage(null)}>
                Show {meta.entry}
              </Button>
              {previewVariant && (
                <Button size={28} variant="ghost" onClick={() => setMode('variants')}>
                  Back to variations
                </Button>
              )}
            </span>
          )}
          {!phone && <span className="flex-1" />}
          {canCheck && !phone && <CheckButton running={checking} onCheck={() => setCheckRequest((n) => n + 1)} disabledReason={checkBlocked} />}
          {canSize && !phone && !previewVariant && <InsertTools onInsert={requestInsert} {...(commentBlocked ? { disabledReason: 'Inserting needs the live preview, which the desktop app serves for the saved version.' } : {})} />}
          {canSize && (
            <button
              type="button"
              aria-pressed={layersOpen}
              aria-keyshortcuts="Alt+1"
              title={commentBlocked ? 'Layers need the live preview, which the desktop app serves for the saved version.' : 'Show or hide Layers (Alt+1)'}
              disabled={!!commentBlocked}
              onClick={() => setLayersOpen(!layersOpen)}
              className={cn(
                'h-7 touch:min-h-11 px-2.5 phone:min-w-11 phone:justify-center rounded-md border text-[12px] flex items-center gap-1.5 shrink-0 disabled:opacity-50',
                layersOpen ? 'border-accent bg-selected text-ink' : 'border-line-3 bg-transparent text-ink-2 hover:bg-raised',
              )}
            >
              <Icon name="layers" size={14} />
              <span className="phone:sr-only">Layers</span>
              <span aria-hidden className="phone:hidden touch:hidden text-[10.5px] text-ink-3 font-mono">
                Alt+1
              </span>
            </button>
          )}
          {canComment && <PreviewToolSwitch tool={shownTool} onTool={setTool} select={kind === 'design'} disabledReason={commentBlocked} commentDisabledReason={commentOnDraft} compact={phone && canSize} />}
          {canSize && phone && (
            <PhonePreviewMenu
              landscape={sizing.size !== 'fit' && !!sizing.landscape}
              {...(sizing.size === 'fit' ? {} : { onLandscape: () => changeSizing({ ...sizing, landscape: !sizing.landscape }, 'preview', 'click') })}
              onCheck={() => setCheckRequest((n) => n + 1)}
              checking={checking}
              {...(previewVariant ? {} : { onInsert: requestInsert })}
              {...(commentBlocked ? { disabledReason: commentBlocked } : {})}
            />
          )}
          </div>
        </div>
      <div className="flex-1 min-w-0 min-h-0 flex gap-4">
        <Suspense fallback={<Loading />}>
          {view === 'edit' && kind === 'whiteboard' && (
            <div className={cn('flex-1 min-w-0 min-h-0 rounded-xl border border-line-2 overflow-hidden', PHONE_EDGES)}>
              <WhiteboardEditor
                key={sceneKey}
                content={draft}
                title={meta.title}
                onChange={(json, initial) => {
                  // The first serialisation after loading a version is "unchanged"; a remount that
                  // restores your draft (back from Compare) keeps the earlier baseline.
                  if (initial) setBaseline((b) => b ?? json);
                  setDraft(json);
                  setError(null);
                }}
                onSave={() => void save()}
              />
            </div>
          )}
          {view === 'edit' && kind !== 'whiteboard' && (
            <div className="flex-1 min-w-0 min-h-0 flex flex-col">
              {designDirty && (
                <div role="note" aria-label="Design panel edits" className="mb-2 flex items-center gap-1.5 flex-wrap text-[12px] text-ink-3">
                  <span className="flex-1 min-w-[200px]">The code is read-only while the Design panel has unsaved edits: save or discard them first.</span>
                  <Button size={28} variant="ghost" onClick={showDesignPanel}>
                    Show in Design panel
                  </Button>
                  <Button size={28} variant="ghost" disabled={savingDesign} onClick={() => discardDesignDrafts(meta.id, { design: true, vars: true })} aria-label="Discard the Design panel edits">
                    Discard
                  </Button>
                  <Button size={28} variant="primary" disabled={savingDesign || !!conflict} onClick={() => void save()} aria-label="Save the Design panel edits" title={conflict ? 'Choose Keep mine or Use theirs above first.' : undefined}>
                    {savingDesign ? 'Saving…' : 'Save'}
                  </Button>
                </div>
              )}
              <SourceEditor
                value={draft}
                reveal={reveal?.path === meta.entry ? reveal.at : null}
                readOnly={designDirty}
                language={sourceLanguage(kind, meta.entry)}
                label={`Source of ${meta.title}`}
                onChange={(v) => {
                  setDraft(v);
                  setError(null);
                }}
                onSave={() => void save()}
              />
            </div>
          )}
          {view === 'preview' &&
            (extType ? (
              // An extension artifact type: its own viewer and editor (sandboxed iframe).
              <div className={cn('flex-1 min-w-0 min-h-0 rounded-xl border border-line-2 bg-raised overflow-hidden flex flex-col', PHONE_EDGES)}>
                <ExtensionArtifactView meta={meta} content={base.content} type={extType} onSaved={onSaved} />
              </div>
            ) : (
              <PreviewPane kind={kind} meta={meta} draft={draft} saved={base} dirty={dirty} draftRev={onDraft ? draftRev : undefined} tool={shownTool} onTool={setTool} onPickable={setPickable} width={sizeWidth} onFit={setFit} checkRequest={checkRequest} onChecking={setChecking} onStylesSaved={stylesSaved} page={previewPage ?? undefined} onSaveEdits={() => void save()} savingEdits={savingDesign} layersOpen={layersOpen && canSize} onLayersOpen={setLayersOpen} insertRequest={insertRequest} outlineJump={outlineJump} onShowInCode={showInCode} />
            ))}
          {view === 'canvas' &&
            (multi && !files ? (
              <Loading />
            ) : (
              <DesignCanvas
                meta={meta}
                saved={base}
                pages={canvasPages(meta.entry, multi ? files : null, isPagePath)}
                tool={commentBlocked ? null : tool}
                onTool={setTool}
                onPickable={setPickable}
                onOpenInPreview={openInPreview}
                codeDirty={dirty || file.dirty}
                {...(dirty || designDirty ? { onSave: () => void save() } : {})}
                saving={saving || savingDesign}
              />
            ))}
          {view === 'variants' && (
            <Variations
              meta={meta}
              variants={variants}
              currentHtml={base.content}
              width={sizeWidth}
              used={usedVariant}
              busy={saving}
              useBlocked={dirty ? 'Save or discard your changes to the entry first.' : undefined}
              onUse={(v) => void applyVariant(v)}
              onOpen={openVariant}
              onComment={commentOnVariant}
              onDiscard={(v) => requestDiscard([v])}
              onDiscardOthers={() => requestDiscard(variants)}
            />
          )}
          {view === 'history' && (
            <HistoryView
              meta={meta}
              versions={detail.versions}
              content={detail.content}
              agentTitle={agentTitle}
              width={kind === 'design' ? sizeWidth : undefined}
              restoreBlocked={restoreBlocked}
              restoring={restoring}
              onRestore={(v) => restoreVersion(v, 'history')}
              onCompare={(v) => openCompare({ from: v, to: meta.version })}
            />
          )}
          {view === 'compare' && (
            <Compare
              key={compareKey}
              detail={detail}
              draft={dirty ? draft : null}
              sides={compare}
              onSides={setCompare}
              agentTitle={agentTitle}
              visual={kind === 'design' && !extType}
              width={sizeWidth}
              sizeControl={<PreviewSizeControl sizing={sizing} fit={null} onChange={(next) => changeSizing(next, 'compare', 'click')} />}
              codeLayout={codeLayout}
              onCodeLayout={setCodeLayout}
              restoreBlocked={restoreBlocked}
              restoring={restoring}
              onRestore={async (v) => {
                const before = meta.version;
                const next = await restoreVersion(v, 'compare');
                // Show what the restore changed: the version it replaced → the new one.
                if (next !== undefined) setCompare({ from: before, to: next });
              }}
            />
          )}
        </Suspense>
      </div>
      </div>
        )}
      </main>
      </div>
      </>
      )}
      {phone && sheet === 'files' && multi && (
        <Sheet title="Files" onClose={() => setSheet(null)}>
          <FilesPanel
            sheet
            files={files}
            entry={meta.entry}
            selected={otherPath}
            onSelect={(p) => {
              setSheet(null);
              pickFile(p);
            }}
          />
        </Sheet>
      )}
      {phone && sheet === 'outline' && (
        <Sheet title="Outline" onClose={() => setSheet(null)}>
          <DocOutlineList
            source={draft}
            onJump={(id) => {
              setSheet(null);
              jumpTo(id);
            }}
          />
        </Sheet>
      )}

      <Dialog
        open={switchTo !== null}
        onClose={() => setSwitchTo(null)}
        title="Discard your changes?"
        description={`Your edits to ${otherPath ?? 'this file'} are not saved.`}
        footer={
          <>
            <Button size={32} onClick={() => setSwitchTo(null)}>
              Keep editing
            </Button>
            <Button
              size={32}
              variant="danger"
              onClick={() => {
                const to = switchTo;
                setSwitchTo(null);
                setSelected(to === meta.entry ? null : to);
              }}
            >
              Discard
            </Button>
          </>
        }
      />
      <ExportVideoDialog
        open={videoOpen}
        onClose={closeVideo}
        title={meta.title}
        {...(exportPage ? { page: exportPage } : {})}
        busy={videoBusy}
        askProject={videoAskProject}
        onSubmit={requestVideoExport}
      />
      <Dialog
        open={exportAsk !== null}
        onClose={() => setExportAsk(null)}
        title="Export without your unsaved changes?"
        description={`${unsavedNote ?? `Exports v${meta.version}`}. Save first to include your edits${file.dirty ? ` to ${otherPath}` : ''}.`}
        footer={
          <>
            <Button size={32} onClick={() => setExportAsk(null)}>
              Cancel
            </Button>
            <Button
              size={32}
              onClick={() => {
                const req = exportAsk;
                setExportAsk(null);
                if (req) void runAsked(req);
              }}
            >
              Export v{meta.version}
            </Button>
            {canSaveAndExport && (
              <Button size={32} variant="primary" onClick={() => void saveAndExport()}>
                Save and export
              </Button>
            )}
          </>
        }
      />
      <Dialog
        open={confirmClose}
        onClose={() => setConfirmClose(false)}
        title="Discard your changes?"
        description={
          dirty || designDirty
            ? `Your edits to ${meta.title} are not saved. Keep them as a draft to come back to from the grid.${file.dirty ? ` Edits to ${otherPath} are not kept.` : ''}`
            : `Your edits to ${otherPath ?? meta.title} are not saved.`
        }
        footer={
          <>
            <Button size={32} onClick={() => setConfirmClose(false)}>
              Keep editing
            </Button>
            {(dirty || designDirty) && (
              <Button
                size={32}
                onClick={() => {
                  // The draft stays in the store (the grid card shows Unsaved); only the editor closes.
                  setConfirmClose(false);
                  onClose();
                }}
              >
                Keep as draft
              </Button>
            )}
            <Button
              size={32}
              variant="danger"
              onClick={() => {
                useArtifactDrafts.getState().clear(meta.id);
                dropDesign();
                onClose();
              }}
            >
              Discard
            </Button>
          </>
        }
      />
      <Dialog
        open={confirmDiscard !== null}
        onClose={() => setConfirmDiscard(null)}
        title={confirmDiscard && confirmDiscard.list.length === 1 ? `Discard variant ${confirmDiscard.list[0]!.name}?` : `Discard ${confirmDiscard?.list.length ?? 0} variations?`}
        description={
          confirmDiscard
            ? `${confirmDiscard.comments === 1 ? 'One comment is' : `${confirmDiscard.comments} comments are`} pinned on ${confirmDiscard.list.length === 1 ? 'its page' : 'their pages'}, and ${confirmDiscard.comments === 1 ? 'it goes' : 'they go'} with ${confirmDiscard.list.length === 1 ? 'it' : 'them'}. Undo on the notice that follows brings both back.`
            : undefined
        }
        footer={
          <>
            <Button size={32} onClick={() => setConfirmDiscard(null)}>
              Keep
            </Button>
            <Button
              size={32}
              variant="danger"
              onClick={() => {
                const list = confirmDiscard?.list ?? [];
                setConfirmDiscard(null);
                void discardVariants(list);
              }}
            >
              {confirmDiscard?.comments === 1 ? 'Discard with the comment' : 'Discard with the comments'}
            </Button>
          </>
        }
      />
      {planBuild.dialog}
      {handoff.dialog}
    </section>
  );
}

/** The "Updated by" and conflict banners of a non-entry file (same wording as the entry's). */
function FileBanners({ file, path, agentTitle }: { file: ArtifactFileState; path: string; agentTitle: (id: string) => string | undefined }) {
  if (file.conflict)
    return (
      <Banner tone="warn" role="alert">
        <span className="flex-1">
          <strong className="font-semibold text-ink">{cap(authorLabel(file.conflict.author, agentTitle))}</strong> saved v{file.conflict.version} with changes to{' '}
          <span className="font-mono">{path}</span> while you were editing it. Saving keeps yours as a new version on top (v{file.conflict.version} stays in History).
        </span>
        <Button size={28} variant="primary" onClick={() => void file.save()} disabled={file.saving}>
          Keep mine
        </Button>
        <Button size={28} variant="ghost" onClick={file.takeTheirs}>
          Use theirs
        </Button>
      </Banner>
    );
  if (file.notice)
    return (
      <Banner tone="review" role="status">
        <span className="flex-1">
          Updated by <strong className="font-semibold text-ink">{authorLabel(file.notice.author, agentTitle)}</strong> · v{file.notice.version}
        </span>
        <Button size={28} variant="ghost" onClick={file.dismissNotice}>
          Dismiss
        </Button>
      </Banner>
    );
  if (file.error)
    return (
      <div role="alert" className="px-5 py-2 text-[12.5px] text-bad bg-bad-bg border-b border-bad-line">
        {file.error}
      </div>
    );
  return null;
}

/** A non-entry file: Monaco for text, the image inline, a note for other binary files. */
function OtherFile({
  meta,
  path,
  info,
  file,
  busy,
  entryDirty,
  onOpenOn,
  preview,
  filesButton,
  reveal,
}: {
  meta: ArtifactMeta;
  path: string;
  info: ArtifactFile | undefined;
  file: ArtifactFileState;
  reveal?: { line: number; column: number } | { offset: number } | null;
  busy: boolean;
  entryDirty: boolean;
  onOpenOn: (path: string) => void;
  preview: ReactNode;
  /** On a phone: opens the files. */
  filesButton: ReactNode;
}) {
  const binary = info?.text === false;
  const openOnBlocked = file.dirty || entryDirty;
  const header = (
    <div className="flex items-center gap-2 flex-wrap min-h-[28px] phone:px-2 phone:pt-1">
      {filesButton}
      <span className="font-mono text-[12px] text-ink-2 truncate phone:min-w-0 phone:flex-1">{path}</span>
      {info && <span className="text-[11.5px] text-ink-3">{formatSize(info.size)}</span>}
      <span className="flex-1 phone:hidden" />
      {meta.kind === 'design' && isPagePath(path) && (
        <Button size={28} onClick={() => onOpenOn(path)} disabled={busy || openOnBlocked} title={openOnBlocked ? 'Save your changes first.' : undefined}>
          Open on this page
        </Button>
      )}
    </div>
  );
  if (binary) {
    return (
      <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2">
        {header}
        {isImagePath(path) ? <ImageFile id={meta.id} path={path} version={meta.version} /> : <p className="m-0 text-[12.5px] text-ink-3">A binary file. It can&apos;t be shown here.</p>}
      </div>
    );
  }
  return (
    <>
      <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2">
        {header}
        <div className="flex-1 min-h-0 flex flex-col">
          {file.base ? (
            <Suspense fallback={<Loading />}>
              <SourceEditor key={path} value={file.draft} reveal={reveal ?? null} language={languageForPath(path)} label={`Source of ${path}`} onChange={file.setDraft} onSave={() => void file.save()} />
            </Suspense>
          ) : file.error ? null : (
            <Loading />
          )}
        </div>
      </div>
      {preview}
    </>
  );
}

/** An image file of the current version, as a data: URL (the renderer CSP allows data: images). */
function ImageFile({ id, path, version }: { id: string; path: string; version: number }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    setSrc(null);
    setFailed(null);
    oide
      .invoke('artifacts.readFile', { id, path })
      .then((c) => on && setSrc(c.encoding === 'base64' ? imageDataUrl(path, c.data) : null))
      .catch((err) => on && setFailed(ipcErrorMessage(err)));
    return () => {
      on = false;
    };
  }, [id, path, version]);
  if (failed)
    return (
      <div role="alert" className="text-[12.5px] text-bad">
        Couldn&apos;t open {path}: {failed}
      </div>
    );
  return (
    <div className="flex-1 min-h-0 rounded-xl border border-line-2 bg-raised overflow-auto flex items-start justify-center p-4">
      {src ? <img src={src} alt={path} className="max-w-full h-auto" /> : <Spinner label={`Loading ${path}`} />}
    </div>
  );
}

/** The view a doc or design opens on: the last one chosen (Canvas only for designs). */
function lastView(view: ContentView, kind: ArtifactMeta['kind']): ViewerMode {
  if (view === 'code') return 'edit';
  return view === 'canvas' && kind === 'design' ? 'canvas' : 'preview';
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function Loading() {
  return (
    <div className="flex-1 flex items-center justify-center">
      <Spinner label="Loading the editor" />
    </div>
  );
}

function Banner({
  tone,
  role,
  children,
}: {
  tone: 'warn' | 'review';
  role: 'alert' | 'status';
  children: ReactNode;
}) {
  return (
    <div
      role={role}
      className={
        tone === 'warn'
          ? 'flex items-center gap-2 flex-wrap px-5 py-2 text-[12.5px] text-ink-2 bg-warn-bg border-b border-warn-line'
          : 'flex items-center gap-2 flex-wrap px-5 py-2 text-[12.5px] text-ink-2 bg-review-bg border-b border-review-line'
      }
    >
      {children}
    </div>
  );
}

/**
 * Doc: live render of the draft. Design: the sandboxed frame, on the saved version (reloads on save)
 * or, with `draftRev`, on the unsaved edits main previews (reloads on each new draft).
 * Both take comments while the Comment tool is on; a design is inspected with Select (Comments.tsx).
 */
function PreviewPane({
  kind,
  meta,
  draft,
  saved,
  dirty,
  draftRev,
  tool,
  onTool,
  onPickable,
  checkRequest,
  onChecking,
  width,
  onFit,
  onStylesSaved,
  page,
  onSaveEdits,
  savingEdits,
  layersOpen,
  onLayersOpen,
  insertRequest,
  onShowInCode,
  outlineJump,
}: {
  kind: ArtifactMeta['kind'];
  meta: ArtifactMeta;
  draft: string;
  saved: { version: number; content: string };
  dirty: boolean;
  draftRev?: number | undefined;
  tool: PreviewTool | null;
  onTool: (tool: PreviewTool | null) => void;
  onPickable: (pickable: boolean) => void;
  checkRequest?: number;
  onChecking?: (running: boolean) => void;
  /** Design: the Size's CSS width (undefined at Fit). */
  width?: number;
  onFit?: (fit: FrameFit) => void;
  onStylesSaved?: (meta: ArtifactMeta) => void;
  /** Design: another page than the entry (a Canvas frame's, or a variation's). */
  page?: string;
  /** Design: save the Design panel's edits. */
  onSaveEdits?: () => void;
  savingEdits?: boolean;
  /** Design: the Layers panel (the toolbar's Layers, Alt+1). */
  layersOpen?: boolean;
  onLayersOpen?: (open: boolean) => void;
  /** Design: the Insert group's last request. */
  insertRequest?: { n: number; what: InsertWhat; file?: File };
  /** Design panel › Show in Code. */
  onShowInCode?: (at: SourceAt) => void;
  /** Doc: the Outline's last pick (DocOutline.tsx). */
  outlineJump?: { id: string; n: number } | null;
}) {
  if (kind === 'doc') return <DocCommentPreview meta={meta} source={draft} commenting={tool === 'comment'} onCommenting={(on) => onTool(on ? 'comment' : null)} jump={outlineJump} />;
  return <DesignCommentPreview meta={meta} saved={saved} dirty={dirty} draftRev={draftRev} tool={tool} onTool={onTool} onPickable={onPickable} width={width} onFit={onFit} checkRequest={checkRequest} onChecking={onChecking} onStylesSaved={onStylesSaved} page={page} onShowInCode={onShowInCode} onSaveEdits={onSaveEdits} savingEdits={savingEdits} layersOpen={layersOpen} onLayersOpen={onLayersOpen} insertRequest={insertRequest} />;
}

/**
 * A design Preview's Size: Fit (the pane's width) or a fixed CSS width (Desktop 1440, Tablet 768,
 * Mobile 390, or Custom: a typed width, or width × height), a radio group like the View switch; with
 * Custom, its field. Then Landscape (not at Fit: the device turned, the page laid out at its height)
 * and the width the page is laid out at and, when the pane is narrower than that, the scale it is
 * drawn at. Shared by Preview and Compare › Visual (`fit` null: no pane measured, no scale note).
 * On a phone the sizes are a select. `inRow` (Preview): the select shares one row with the other tools, so Landscape is
 * in their menu, Custom's field goes on a row of its own and the two notes are left out.
 */
function PreviewSizeControl({ sizing, fit, inRow, onChange }: { sizing: PreviewSizing; fit: FrameFit | null; inRow?: boolean; onChange: (next: PreviewSizing) => void }) {
  const phone = usePhone();
  const alone = phone && !!inRow;
  const value = sizing.size;
  const options: Array<{ value: PreviewSize; label: ReactNode }> = [
    ...PREVIEW_SIZES.map((s) => ({
      value: s.value,
      label: s.width ? (
        <>
          {s.label} <span className="font-mono text-[11px] opacity-80">{s.width}</span>
        </>
      ) : (
        s.label
      ),
    })),
    { value: 'custom', label: 'Custom' },
  ];
  const width = value === 'fit' ? fit?.w : previewSizeWidth(sizing);
  const scaled = value !== 'fit' && fit && fit.scale < 1 ? Math.round(fit.scale * 100) : null;
  const landscape = value !== 'fit' && !!sizing.landscape;
  return (
    <>
      {phone ? (
        <Select
          label="Size"
          hideLabel
          size={28}
          containerClassName={alone ? 'flex-1 min-w-0' : undefined}
          className={cn('pl-2', alone && 'w-full')}
          options={[...PREVIEW_SIZES.map((s) => ({ value: s.value, label: s.width ? `${s.label} ${s.width}` : s.label })), { value: 'custom', label: 'Custom' }]}
          value={value}
          onChange={(e) => onChange({ ...sizing, size: e.target.value as PreviewSize })}
        />
      ) : (
        <SegmentedControl label="Size" options={options} value={value} onChange={(size) => onChange({ ...sizing, size })} />
      )}
      {value === 'custom' && <CustomSizeField {...(alone ? { className: 'order-last basis-full' } : {})} dims={sizing.custom ?? DEFAULT_CUSTOM} onCommit={(custom) => onChange({ ...sizing, custom })} />}
      {!alone && <button
        type="button"
        aria-label="Landscape"
        aria-pressed={landscape}
        disabled={value === 'fit'}
        title={value === 'fit' ? 'Landscape: pick a size first' : landscape ? 'Landscape (Shift+R): back to portrait' : 'Landscape (Shift+R): turn the device'}
        onClick={() => onChange({ ...sizing, landscape: !landscape })}
        className={cn(
          'inline-flex items-center justify-center w-7 h-7 touch:min-w-11 touch:min-h-11 rounded-sm border disabled:opacity-50 disabled:cursor-not-allowed',
          landscape ? 'bg-selected text-ink border-line-3' : 'bg-transparent text-ink-3 border-transparent not-disabled:hover:bg-raised not-disabled:hover:text-ink',
        )}
      >
        <Icon name="rotate" size={16} />
      </button>}
      {!alone && !!width && (
        <span className="font-mono text-[11.5px] text-ink-3" title="The width the page is laid out at">
          {Math.round(width)} px
        </span>
      )}
      {!alone && scaled !== null && (
        <span role="note" className="text-[11.5px] text-ink-3">
          Scaled to {scaled}%
        </span>
      )}
    </>
  );
}

/**
 * Size › Custom: "1440" or "375×667" (also "375x667"), each side 240 to 2560. Enter or leaving the
 * field sets it; Esc puts back the current size; anything else is marked invalid and not used.
 */
function CustomSizeField({ dims, className, onCommit }: { dims: PreviewDims; className?: string; onCommit: (dims: PreviewDims) => void }) {
  const shown = formatPreviewDims(dims);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const parsed = parsePreviewDims(text);
  const commit = () => {
    if (parsed) onCommit(parsed);
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label="Custom size: a width, or width × height"
      aria-invalid={!parsed}
      title={parsed ? 'A width (1440) or width × height (375×667), 240 to 2560 px' : 'Type a width from 240 to 2560 px, or width × height (375×667)'}
      placeholder="1440 or 375×667"
      spellCheck={false}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setText(shown);
        }
      }}
      className={fieldClass(28, 'card', !parsed, cn('w-[104px] font-mono', className))}
    />
  );
}

interface CompareProps {
  detail: Detail;
  /** Unsaved edits, when there are any (offered as a side). */
  draft: string | null;
  sides: { from: CompareSide; to: CompareSide } | null;
  onSides: (s: { from: CompareSide; to: CompareSide }) => void;
  agentTitle: (id: string) => string | undefined;
  /** A design (not an extension type): offer Visual, and open on it. */
  visual: boolean;
  /** The Preview's Size as a CSS width (undefined: Fit), for Visual's frames. */
  width: number | undefined;
  /** The Size switch, shown in Visual's toolbar (so a size can be picked without leaving Compare). */
  sizeControl?: ReactNode;
  /** The code diff's layout (kept by the Viewer while it is open). */
  codeLayout: CodeLayout;
  onCodeLayout: (l: CodeLayout) => void;
  /** Why Restore is off (unsaved edits), if it is. */
  restoreBlocked: string | undefined;
  restoring: boolean;
  onRestore: (version: number) => Promise<void>;
}

type CompareView = 'visual' | 'code';

/** Two saved versions to render (Visual compares saved versions): a draft side becomes the latest version. */
function servedSides(s: { from: CompareSide; to: CompareSide }, latest: number): { from: number; to: number } {
  if (s.from !== 'draft' && s.to !== 'draft') return { from: s.from, to: s.to };
  const saved = s.from !== 'draft' ? s.from : s.to !== 'draft' ? s.to : undefined;
  return saved !== undefined && saved !== latest ? { from: saved, to: latest } : { from: Math.max(1, latest - 1), to: latest };
}

/**
 * Pick two versions (or a version and your draft) and diff them; a design shows them rendered first
 * (Visual), with a Visual | Code switch. ⇄ swaps From and To (X); ‹ › move both one version older or
 * newer (, / .); Restore brings back the past side. The code diff steps through its changes ([ / ]).
 */
function Compare({ detail, draft, sides, onSides, agentTitle, visual, width, sizeControl, codeLayout, onCodeLayout, restoreBlocked, restoring, onRestore }: CompareProps) {
  const { meta, versions } = detail;
  const phone = usePhone();
  const latest = meta.version;
  const fallback = useMemo<{ from: CompareSide; to: CompareSide }>(
    () => (draft !== null ? { from: latest, to: 'draft' } : { from: Math.max(1, latest - 1), to: latest }),
    [draft, latest],
  );
  const cur =
    sides && (sides.from !== 'draft' || draft !== null) && (sides.to !== 'draft' || draft !== null)
      ? sides
      : fallback;
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [stats, setStats] = useState<VersionDiffStats | null>(null);
  /** The change the code diff last stepped to (0-based). */
  const [change, setChange] = useState<number | null>(null);
  const diff = useRef<VersionDiffHandle>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Visual needs two saved versions; it opens there unless asked to compare your unsaved changes.
  const canVisual = visual && versions.length >= 2;
  const [view, setViewState] = useState<CompareView>(() => (canVisual && !(sides && (sides.from === 'draft' || sides.to === 'draft')) ? 'visual' : 'code'));
  const shown: CompareView = canVisual ? view : 'code';
  useEffect(() => {
    trackArtifactCompareOpened(shown, meta.kind);
    // Once per Compare opened; switches are counted in setView.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setView = (v: CompareView) => {
    if (v === shown) return;
    setViewState(v);
    setStats(null);
    trackArtifactCompareOpened(v, meta.kind);
    // Visual compares saved versions only: a draft side becomes the latest version.
    if (v === 'visual' && (cur.from === 'draft' || cur.to === 'draft')) onSides(servedSides(cur, latest));
  };
  const isVisual = shown === 'visual';
  const sidesShown: { from: CompareSide; to: CompareSide } = isVisual ? servedSides(cur, latest) : cur;

  const textOf = (s: CompareSide): string | undefined =>
    s === 'draft' ? (draft ?? undefined) : s === latest ? detail.content : texts[String(s)];
  // A side naming a version that is no longer kept (artifacts keep their newest N, ADR 0051; a compare
  // opened from an older link): never asked for, the pane says so instead.
  const keptCount = versionsKeptFor(meta.kind, useSettings((s) => s.settings?.artifacts?.keepVersions));
  const gone = goneCompareSides(sidesShown, versions, latest);

  useEffect(() => {
    let live = true;
    setFailed(null);
    for (const s of [sidesShown.from, sidesShown.to]) {
      if (s === 'draft' || s === latest || texts[String(s)] !== undefined || gone.includes(s)) continue;
      oide
        .invoke('artifacts.readVersion', { id: meta.id, version: s })
        .then(({ content }) => live && setTexts((t) => ({ ...t, [String(s)]: content })))
        .catch((err) => {
          if (!live) return;
          // Pruned since the list was read: the store's own "no longer kept" words, not an error.
          const msg = ipcErrorMessage(err);
          setFailed(isNotKeptMessage(msg) ? msg : `Couldn't load v${s}: ${msg}`);
        });
    }
    return () => {
      live = false;
    };
    // texts is a cache; re-running on it would refetch nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidesShown.from, sidesShown.to, latest, meta.id]);

  const many = versions.length >= 2 || draft !== null;
  const swap = () => onSides({ from: sidesShown.to, to: sidesShown.from });
  const older = stepCompareSides(sidesShown, versions, -1);
  const newer = stepCompareSides(sidesShown, versions, 1);
  const a = textOf(sidesShown.from);
  const b = textOf(sidesShown.to);
  const same = sidesShown.from === sidesShown.to;
  const original = a === undefined ? undefined : contentForDiff(meta.kind, a);
  const modified = b === undefined ? undefined : contentForDiff(meta.kind, b);
  // Code diffs the entry file only (`artifacts.readVersion`): with several files, an equal entry says
  // nothing about the others, so the note is about the entry, not the versions.
  const identical = !same && original !== undefined && original === modified;
  const severalFiles = (meta.fileCount ?? 1) > 1;
  // Other sides: the last pair's counts and position no longer apply (reset during render, so the
  // new diff's first report is not wiped by an effect running after it).
  const pairKey = `${String(sidesShown.from)}|${String(sidesShown.to)}|${shown}`;
  const [pair, setPair] = useState(pairKey);
  if (pair !== pairKey) {
    setPair(pairKey);
    setStats(null);
    setChange(null);
  }
  const showDiff = !isVisual && !same && !identical && !failed && original !== undefined && modified !== undefined;
  const stepChange = (dir: 1 | -1) => {
    if (showDiff && stats?.changes) diff.current?.step(dir);
  };
  useKeymapScope(
    'artifact-compare',
    {
      'artifacts.compareSwap': swap,
      'artifacts.olderVersion': () => void (older && onSides(older)),
      'artifacts.newerVersion': () => void (newer && onSides(newer)),
      'review.nextHunk': () => stepChange(1),
      'review.prevHunk': () => stepChange(-1),
    },
    { enabled: many },
  );

  if (!many) {
    return (
      <div className="flex-1 flex items-center justify-center text-[12.5px] text-ink-3">
        Only one version so far. Save a change to compare versions.
      </div>
    );
  }

  const options = [
    ...(draft !== null && !isVisual ? [{ value: 'draft', label: 'Your unsaved changes' }] : []),
    // Only kept versions are offered; a side on a gone one shows it, not pickable, so the select tells the truth.
    ...versions.map((v) => ({ value: String(v.version), label: versionLabel(v, agentTitle) })),
    ...gone.map((n) => ({ value: String(n), label: `v${n} · no longer kept`, disabled: true })),
  ];
  const parse = (v: string): CompareSide => (v === 'draft' ? 'draft' : Number(v));
  const name = (s: CompareSide) => (s === 'draft' ? 'your changes' : `v${s}`);
  const short = (n: number) => {
    const v = versions.find((x) => x.version === n);
    return v ? versionShortLabel(v, agentTitle) : `v${n}`;
  };
  const past = restorableSide(sidesShown, latest);
  const restorable = past !== undefined && !gone.includes(past) ? past : undefined;
  const setCodeLayout = (l: CodeLayout) => {
    if (l === codeLayout) return;
    onCodeLayout(l);
    trackArtifactCompareLayout(l === 'inline' ? 'code_inline' : 'code_side_by_side');
  };

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 phone:gap-1">
      <div className="flex items-end gap-2 flex-wrap phone:gap-y-1 phone:px-2">
        {canVisual && (
          <div className="pb-0.5 mr-1 phone:mr-0 phone:pb-0">
            <SegmentedControl
              label="Compare as"
              options={[
                { value: 'visual', label: 'Visual' },
                { value: 'code', label: 'Code' },
              ]}
              value={shown}
              onChange={setView}
            />
          </div>
        )}
        {/* On a phone the two versions are a row of their own, under the other buttons. */}
        <div className="contents phone:flex phone:items-end phone:gap-2 phone:w-full phone:order-1">
          <Select
            label="From"
            size={28}
            options={options}
            value={String(sidesShown.from)}
            onChange={(e) => onSides({ ...sidesShown, from: parse(e.target.value) })}
            containerClassName="min-w-[220px] phone:min-w-0 phone:flex-1 phone:gap-0.5"
            className="phone:w-full"
          />
          <IconButton icon="swap" aria-label="Swap From and To" aria-keyshortcuts="X" title="Swap From and To (X)" onClick={swap} variant="outline" />
          <Select
            label="To"
            size={28}
            options={options}
            value={String(sidesShown.to)}
            onChange={(e) => onSides({ ...sidesShown, to: parse(e.target.value) })}
            containerClassName="min-w-[220px] phone:min-w-0 phone:flex-1 phone:gap-0.5"
            className="phone:w-full"
          />
        </div>
        <span className="flex items-center gap-1">
          <IconButton icon="chevron-left" aria-label="Both one version older" aria-keyshortcuts="," title="Both one version older (,)" disabled={!older} onClick={() => older && onSides(older)} variant="outline" />
          <IconButton icon="chevron-right" aria-label="Both one version newer" aria-keyshortcuts="." title="Both one version newer (.)" disabled={!newer} onClick={() => newer && onSides(newer)} variant="outline" />
        </span>
        {restorable !== undefined && (
          <Button size={28} icon="undo" onClick={() => void onRestore(restorable)} disabled={restoring || restoreBlocked !== undefined} title={restoreBlocked ?? `Make v${restorable} the current version again (a new version: nothing is lost)`}>
            {restoring ? 'Restoring…' : `Restore v${restorable}`}
          </Button>
        )}
        <span className="text-[12.5px] text-ink-3 pb-1.5 phone:pb-0" aria-live="polite">
          {same ? (
            <span role="note">Same version on both sides</span>
          ) : (
            <>
              <span className="phone:sr-only">
                Comparing {name(sidesShown.from)} with {name(sidesShown.to)}
                {showDiff && stats && ' · '}
              </span>
              {showDiff && stats && (
                <>
                  <DiffStat additions={stats.additions} deletions={stats.deletions} />
                  {' lines'}
                </>
              )}
            </>
          )}
        </span>
      </div>
      {!isVisual && !same && !identical && !gone.length && (
        <div className={cn('flex items-center gap-2 flex-wrap', PHONE_TOOLS)}>
          <SegmentedControl
            label="Diff layout"
            options={[
              { value: 'side', label: 'Side by side' },
              { value: 'inline', label: 'Inline' },
            ]}
            value={codeLayout}
            onChange={setCodeLayout}
          />
          <span className="flex items-center gap-1">
            <Button size={28} variant="ghost" icon="arrow-up" {...(phone ? {} : { kbd: '[' })} aria-keyshortcuts="[" disabled={!stats?.changes} onClick={() => stepChange(-1)}>
              <span className="phone:sr-only">Previous change</span>
            </Button>
            <Button size={28} variant="ghost" icon="arrow-down" {...(phone ? {} : { kbd: ']' })} aria-keyshortcuts="]" disabled={!stats?.changes} onClick={() => stepChange(1)}>
              <span className="phone:sr-only">Next change</span>
            </Button>
          </span>
          {stats && stats.changes > 0 && (
            <span className="text-[12px] text-ink-3" aria-live="polite">
              {change === null ? `${stats.changes} ${stats.changes === 1 ? 'change' : 'changes'}` : `Change ${change + 1} of ${stats.changes}`}
            </span>
          )}
        </div>
      )}
      {same ? (
        <Notice>
          Same version on both sides. Pick another version, use ‹ › to step both, or <Kbd>X</Kbd> to swap.
        </Notice>
      ) : gone.length ? (
        <Notice>
          {notKeptMessage(gone[0]!, keptCount)} Pick a kept version in From and To.
        </Notice>
      ) : failed && isNotKeptMessage(failed) ? (
        <Notice>{failed} Pick a kept version in From and To.</Notice>
      ) : isVisual && sidesShown.from !== 'draft' && sidesShown.to !== 'draft' ? (
        <VisualCompare
          artifactId={meta.id}
          title={meta.title}
          from={{ version: sidesShown.from, label: short(sidesShown.from), html: textOf(sidesShown.from) ?? '' }}
          to={{ version: sidesShown.to, label: short(sidesShown.to), html: textOf(sidesShown.to) ?? '' }}
          width={width}
          sizeControl={sizeControl}
        />
      ) : failed ? (
        <div role="alert" className="text-[12.5px] text-bad">
          {failed}
        </div>
      ) : original === undefined || modified === undefined ? (
        <Loading />
      ) : identical && severalFiles ? (
        <Notice>
          <span className="font-mono">{meta.entry}</span> is the same in {name(sidesShown.from)} and {name(sidesShown.to)}. Code compares only this file; the
          artifact&apos;s other files may still differ{canVisual ? ' (Visual shows the versions rendered)' : ''}.
          {canVisual && (
            <span className="block mt-3">
              <Button size={28} onClick={() => setView('visual')}>
                Compare as Visual
              </Button>
            </span>
          )}
        </Notice>
      ) : identical ? (
        <Notice>These versions are identical: {name(sidesShown.from)} and {name(sidesShown.to)} have the same text.</Notice>
      ) : (
        <VersionDiff
          // One diff per pair: Monaco reports a diff only when its texts change, and a new pair can have
          // the same texts as the last one (after a Restore, say), which would leave it without a count.
          key={pairKey}
          ref={diff}
          original={original}
          modified={modified}
          language={sourceLanguage(meta.kind, meta.entry)}
          label={`Changes from ${name(sidesShown.from)} to ${name(sidesShown.to)}`}
          inline={codeLayout === 'inline'}
          onStats={setStats}
          onCurrent={setChange}
        />
      )}
    </div>
  );
}

/** A message in place of the comparison (the same version twice, or nothing changed). */
function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex-1 min-h-0 rounded-xl border border-line-2 bg-panel flex items-center justify-center p-6 text-center text-[13px] text-ink-2">
      <p className="m-0 max-w-[420px]">{children}</p>
    </div>
  );
}
