/**
 * The single live Monaco editor of the Files screen (lazy chunk: Monaco loads only when a file is
 * opened). One model per open tab, view state kept per tab, Ctrl/Cmd+S saves through files.write.
 * With Settings › Editor › Auto save on (the default), an edited file is also written a moment after
 * the last keystroke (and before its tab closes), so Ctrl/Cmd+S is never needed.
 * Markdown tabs show the rendered page alone (`mdView` preview) or the source beside it (edit; on a phone
 * the source alone); SVG tabs do the same with the rendered image. Raster images (png, jpg, webp, ico...) have no
 * model: they open in the image viewer, with its crop / resize / convert tools.
 * A changed file (`diff`) shows a Monaco diff editor instead: the version `files.changes` compares
 * against on the left (or above, unified), the tab's own model on the right, still editable (the
 * same model, so unsaved edits, the dirty dot and Ctrl/Cmd+S work in both views).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from '@oide/ui';
import type { LspDiagnostic } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { usePhone, useTouch } from '../../lib/phone';
import { toast } from '../../stores/ui';
import type { DiffLayout } from './diffView';
import { autoSaveOn, onTabsMoved, onTabsReloaded, setPendingSavesFlusher, setPendingSavesHolder, setTabsSaver, useFiles, type FileTab } from './filesStore';
import { cancelAutoSave, createSaver, isDirty, type SaveState } from './autoSave';
import { useSettings } from '../../stores/settings';
import type { UpgradeRequest } from './dependencies';
import { RasterImage, ImageView } from './ImageViewer';
import { extOf, isRasterImagePath, isSvgPath, svgDataUrl } from './imageFiles';
import { MarkdownPreview } from './MarkdownPreview';
import { trackImageOpened, type ImageTelemetryFormat } from '../../lib/telemetry';
import { showsPreview, type MarkdownView } from './markdownLinks';
import { placeSelectionBar, type SelectionPlace } from './selectionBar';
import { adoptPeekModel, lspAttach, lspDetach, modelUri, setLspFixHandler, setLspOpenHandler } from './monaco/lsp';
import { attachNpmVersions } from './monaco/npmVersions';
import { BASE_OPTIONS, FILE_MINIMAP, languageFor, languageLabel, monaco, windowOptions } from './monaco/setup';

export interface SelectionInfo {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
}

export interface EditorStatus {
  line: number;
  column: number;
  language: string;
  dirty: boolean;
  saving: boolean;
  readOnly: boolean;
  /** There is something to undo (the Undo button of touch). */
  canUndo?: boolean;
  /** Set while the changes show: what they are measured against (HEAD, or the branch's base). */
  against?: 'head' | 'branch';
  /** A raster image tab (no cursor, nothing to save). */
  image?: boolean;
  /** Auto save could not write the file: the Save button shows again so you can retry. */
  autoSaveFailed?: boolean;
}

interface Entry extends SaveState {
  model: monaco.editor.ITextModel;
  view?: monaco.editor.ICodeEditorViewState | null;
}

/**
 * Module-level on purpose: the Files screen unmounts when you leave it, and unsaved edits must be
 * there when you come back. Entries are dropped only when their tab closes.
 */
const entries = new Map<string, Entry>();
/** Ctrl/Cmd+S, Save and Auto save (autoSave.ts). */
const saver = createSaver(entries);

// Tabs about to close: write their pending auto saves now instead of asking about unsaved changes.
setPendingSavesFlusher((ids) => saver.flush(ids));
// Save in the unsaved changes dialog (closing tabs with Auto save off, or after a failed write).
setTabsSaver((ids) => saver.save(ids));
// A rename, move, delete or Discard changes is about to run: no auto save until it is done.
setPendingSavesHolder((root, paths) => saver.hold(root, paths));

// Turning Auto save on writes the files already edited; turning it off drops the pending writes.
let lastAutoSave = autoSaveOn();
useSettings.subscribe(() => {
  const now = autoSaveOn();
  if (now === lastAutoSave) return;
  lastAutoSave = now;
  for (const e of entries.values()) saver.schedule(e);
});

// A renamed or moved file keeps its model (and unsaved edits) under its tab's new id; saving then
// writes to the new path. The model's language follows the new name.
onTabsMoved((moves) => {
  const taken = moves.map((m) => [m, entries.get(m.from)] as const);
  for (const [m] of taken) entries.delete(m.from);
  for (const [m, e] of taken) {
    if (!e) continue;
    entries.set(m.to, e);
    // An auto save that ran into the move skipped the old path: write to the new one.
    saver.schedule(e);
    const at = m.to.indexOf('::');
    const lang = languageFor(m.to.slice(at + 2));
    if (lang !== e.model.getLanguageId()) monaco.editor.setModelLanguage(e.model, lang);
    // The language server follows the document to its new path (and maybe another server).
    lspDetach(e.model);
    lspAttach(e.model, m.to.slice(0, at), m.to.slice(at + 2), e.readOnly);
  }
});

// Discard changes rewrote these files: their models take the content on disk (unsaved edits were
// warned about in the confirmation).
onTabsReloaded((ids) => {
  for (const id of ids) {
    const e = entries.get(id);
    if (!e) continue;
    // A pending auto save would write the discarded edits back over the file.
    cancelAutoSave(e);
    e.reloading = true;
    const at = id.indexOf('::');
    oide
      .invoke('files.read', { root: id.slice(0, at), path: id.slice(at + 2) })
      .then(({ content, binary }) => {
        if (binary || entries.get(id) !== e || e.model.isDisposed()) return;
        if (e.model.getValue() !== content) e.model.setValue(content);
        e.saved = e.model.getAlternativeVersionId();
        e.base = content;
        e.autoSaveFailed = false;
        useFiles.getState().setDirty(id, false);
      })
      .catch(() => {
        /* gone meanwhile: the tab shows the error when it is next opened */
      })
      .finally(() => {
        e.reloading = false;
      });
  }
});

/** Detaches a model from the live diff editor before it is disposed (Monaco throws otherwise). */
let releaseDiff: (model: monaco.editor.ITextModel) => void = () => {};

function disposeClosed(open: Set<string>): void {
  for (const [id, e] of entries) {
    if (!open.has(id)) {
      // Closed (its pending auto save was written first) or deleted: nothing more to write.
      cancelAutoSave(e);
      lspDetach(e.model);
      releaseDiff(e.model);
      e.model.dispose();
      entries.delete(id);
    }
  }
}
type OriginalState = 'loading' | 'ready' | 'binary' | 'error';
type LoadState = { state: 'loading' } | { state: 'ready' } | { state: 'binary' } | { state: 'image' } | { state: 'error'; message: string };

/** Open tabs whose image was reported opened (once per tab, not per switch back to it; closing forgets). */
const imagesSeen = new Set<string>();
function seenImage(tabId: string, path: string): void {
  if (imagesSeen.has(tabId)) return;
  imagesSeen.add(tabId);
  const ext = extOf(path);
  trackImageOpened((ext === 'jpg' ? 'jpeg' : ext) as ImageTelemetryFormat);
}

export interface EditorPaneProps {
  tabs: FileTab[];
  active: FileTab;
  /** Reveal a line (and select a match) in tab `tabId`, once per `nonce`. Columns are 0-based. */
  reveal?: { tabId: string; line: number; column?: number; length?: number; nonce: number; focus?: boolean };
  onStatus(s: EditorStatus): void;
  onDirty(tabId: string, dirty: boolean): void;
  /** Selection toolbar: "Ask an agent about this". */
  onAsk(sel: SelectionInfo): void;
  /** Selection toolbar: "Send to <agent>" (shown when an agent is editing this file). */
  sendTo?: { label: string; run(sel: SelectionInfo): void };
  /** Imperative save hook for the tab bar's Save button. */
  saveRef?: { current: (() => Promise<void>) | null };
  /** Set for a Markdown or SVG tab: the rendered page alone, or the source and the page side by side. */
  mdView?: MarkdownView;
  /** A relative link in the Markdown preview: open this path of the active tab's checkout. */
  onOpenFile?(path: string): void;
  /**
   * Show the active tab's changes. `oldPath` is a rename's source; a new `refresh` value (the
   * checkout's changes were reloaded) reads the original again.
   */
  diff?: { layout: DiffLayout; oldPath?: string; refresh?: unknown };
  /** Go to definition (or a peek) into another file: open it at that place. `column` is 0-based. */
  onOpenLocation?(root: string, path: string, line: number, column: number): void;
  /** Imperative hooks for the tab bar's problem counts. */
  actionsRef?: { current: EditorActions | null };
  /** package.json: the user asked to upgrade a dependency (its `↑` hint, or the context menu). */
  onUpgradeDependency?(u: UpgradeRequest, via: 'click' | 'menu'): void;
  /** The "Fix with an agent" quick fix on language-server problems (`all`: every problem of the file). */
  onFixProblems?(root: string, path: string, list: LspDiagnostic[], all: boolean): void;
}

export interface EditorActions {
  /** Move to the next error or warning (Monaco's F8) and show it. */
  nextProblem(): void;
  /** By touch there are no keys for these: the file bar has buttons. All work in the plain editor and in a diff. */
  undo(): void;
  /** Open Monaco's find field. */
  find(): void;
  /** Ask an agent about the selection, or about the file at the cursor's line. */
  ask(): void;
}

/** Re-render the preview this long after the last keystroke. */
const PREVIEW_DEBOUNCE_MS = 150;

export default function EditorPane({ tabs, active, reveal, onStatus, onDirty, onAsk, sendTo, saveRef, mdView, onOpenFile, diff, onOpenLocation, actionsRef, onUpgradeDependency, onFixProblems }: EditorPaneProps) {
  const phone = usePhone();
  const touch = useTouch();
  const touchRef = useRef(touch);
  touchRef.current = touch;
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const diffHost = useRef<HTMLDivElement>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const diffSubs = useRef<monaco.IDisposable[]>([]);
  /** The left side of the diff, and the tab it was read for. */
  const originalRef = useRef<{ model: monaco.editor.ITextModel; tabId: string } | null>(null);
  const [original, setOriginal] = useState<OriginalState>('loading');
  const againstRef = useRef<'head' | 'branch'>(undefined);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [load, setLoad] = useState<LoadState>({ state: 'loading' });
  // Bumped when the image tools replace the open image: the viewer reads it again.
  const [imageReload, setImageReload] = useState(0);
  // Discard changes rewrote the open image: show what is on disk now.
  useEffect(() => onTabsReloaded((ids) => ids.includes(activeRef.current.id) && isRasterImagePath(activeRef.current.path) && setImageReload((n) => n + 1)), []);
  const [selection, setSelection] = useState<(SelectionInfo & { place: SelectionPlace }) | null>(null);
  const selectionBar = useRef<HTMLDivElement>(null);
  const cb = useRef({ onStatus, onDirty, onAsk, onOpenLocation, onUpgradeDependency, onFixProblems });
  cb.current = { onStatus, onDirty, onAsk, onOpenLocation, onUpgradeDependency, onFixProblems };
  const mdRef = useRef(mdView);
  mdRef.current = mdView;
  const previewRef = useRef<HTMLDivElement>(null);
  // Bumped (debounced) when the active model changes, so the preview re-reads it.
  const [rev, setRev] = useState(0);
  const revTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showEditor = mdView !== 'preview';
  const showPreview = showsPreview(mdView, phone);
  // The diff replaces the editor (and the Markdown preview) while it can show; a binary or
  // unreadable original falls back to the plain editor with a note.
  const showDiff = Boolean(diff) && load.state === 'ready' && (original === 'loading' || original === 'ready');
  const diffReady = showDiff && original === 'ready';
  const diffActive = useRef(false);
  diffActive.current = diffReady;
  /** The editor the user types in: the diff's modified side while the changes show. */
  const current = (): monaco.editor.ICodeEditor | null => (diffActive.current && diffRef.current ? diffRef.current.getModifiedEditor() : editorRef.current);

  const status = (overrides: Partial<EditorStatus> = {}) => {
    if (isRasterImagePath(activeRef.current.path)) {
      const ext = extOf(activeRef.current.path);
      cb.current.onStatus({ line: 1, column: 1, language: `${ext === 'jpg' ? 'JPEG' : ext.toUpperCase()} image`, dirty: false, saving: false, readOnly: false, image: true });
      return;
    }
    const ed = current();
    const e = entries.get(activeRef.current.id);
    const pos = ed?.getPosition();
    cb.current.onStatus({
      line: pos?.lineNumber ?? 1,
      column: pos?.column ?? 1,
      language: e ? languageLabel(e.model.getLanguageId()) : '',
      dirty: e ? isDirty(e) : false,
      saving: Boolean(e?.pending),
      readOnly: e?.readOnly ?? false,
      canUndo: Boolean(e && !e.readOnly && e.model.canUndo()),
      ...(e?.autoSaveFailed ? { autoSaveFailed: true } : {}),
      ...(diffActive.current && againstRef.current ? { against: againstRef.current } : {}),
      ...overrides,
    });
  };

  // Ctrl/Cmd+S and the Save button: write now (a pending auto save is part of this write).
  const save = async () => {
    const tab = activeRef.current;
    const e = entries.get(tab.id);
    if (!e || e.readOnly) return;
    cancelAutoSave(e);
    if (await saver.write(e, false)) toast(`Saved ${tab.path}`, 'success', { duration: 2500 });
  };
  if (saveRef) saveRef.current = save;
  const statusRef = useRef(status);
  statusRef.current = status;
  if (actionsRef)
    actionsRef.current = {
      nextProblem: () => {
        const ed = editorRef.current;
        if (!ed) return;
        ed.focus();
        void ed.getAction('editor.action.marker.next')?.run();
      },
      // On the model, not through the editor: that needs the focus, which would open the keyboard.
      undo: () => {
        const e = entries.get(activeRef.current.id);
        if (e && !e.readOnly) void e.model.undo();
      },
      find: () => void current()?.getAction('actions.find')?.run(),
      ask: () => {
        const ed = current();
        const sel = ed && currentSelection(ed, activeRef.current.path);
        if (sel) cb.current.onAsk(sel);
      },
    };

  // Create the editor once.
  useEffect(() => {
    if (!host.current) return;
    const ed = monaco.editor.create(host.current, {
      ...BASE_OPTIONS,
      ...windowOptions(phone, touch),
      minimap: { ...FILE_MINIMAP, enabled: !phone },
      model: null,
      // Language servers: go straight to the definition; several references open the peek.
      gotoLocation: { multipleDefinitions: 'goto', multipleTypeDefinitions: 'goto', multipleDeclarations: 'goto', multipleImplementations: 'peek', multipleReferences: 'peek' },
    });
    editorRef.current = ed;
    setLspOpenHandler((root, path, line, column) => cb.current.onOpenLocation?.(root, path, line, column));
    setLspFixHandler((root, path, list, all) => cb.current.onFixProblems?.(root, path, list, all));
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
    ed.addAction({
      id: 'oide.askAgent',
      label: 'Ask an agent about this',
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 0,
      run: (e) => {
        const sel = currentSelection(e, activeRef.current.path);
        if (sel) cb.current.onAsk(sel);
      },
    });
    const subs = [
      // package.json: newer npm versions inline; a click asks to start an upgrade agent.
      attachNpmVersions(ed, (u, via) => cb.current.onUpgradeDependency?.(u, via)),
      ed.onDidChangeCursorPosition(() => status()),
      ed.onDidChangeCursorSelection(() => {
        const sel = currentSelection(ed, activeRef.current.path);
        const s = ed.getSelection();
        if (!sel || !s || s.isEmpty()) return setSelection(null);
        const pos = ed.getScrolledVisiblePosition(s.getStartPosition());
        const end = ed.getScrolledVisiblePosition(s.getEndPosition());
        // By touch the toolbar has a fixed place, also for a selection that starts or ends out of view.
        if (!pos && !touchRef.current) return setSelection(null);
        setSelection({ ...sel, place: { ...(pos ? { start: pos } : {}), ...(end ? { bottom: end.top + end.height } : {}) } });
      }),
      ed.onDidScrollChange((ev) => {
        // By touch the keyboard that opens for the selection scrolls too.
        if (!touchRef.current) setSelection(null);
        // Side by side: the page follows the source, proportionally.
        const pv = previewRef.current;
        if (mdRef.current !== 'edit' || !pv || !ev.scrollTopChanged) return;
        const range = ed.getScrollHeight() - ed.getLayoutInfo().height;
        pv.scrollTop = range > 0 ? (ev.scrollTop / range) * (pv.scrollHeight - pv.clientHeight) : 0;
      }),
      ed.onDidChangeModelContent(() => {
        const e = entries.get(activeRef.current.id);
        if (e) cb.current.onDirty(activeRef.current.id, isDirty(e));
        status();
        if (mdRef.current) {
          clearTimeout(revTimer.current);
          revTimer.current = setTimeout(() => setRev((n) => n + 1), PREVIEW_DEBOUNCE_MS);
        }
      }),
    ];
    saver.onWriteState = (tabId) => {
      if (tabId === activeRef.current.id) statusRef.current();
    };
    releaseDiff = (model) => {
      const de = diffRef.current;
      if (de && de.getModel()?.modified === model) de.setModel(null);
    };
    return () => {
      clearTimeout(revTimer.current);
      subs.forEach((d) => d.dispose());
      releaseDiff = () => {};
      saver.onWriteState = () => {};
      diffSubs.current.forEach((d) => d.dispose());
      diffSubs.current = [];
      diffRef.current?.dispose();
      diffRef.current = null;
      originalRef.current?.model.dispose();
      originalRef.current = null;
      ed.dispose();
      editorRef.current = null;
      // Closing the last tab unmounts the pane before the effect below sees the new tab list: drop
      // the models of tabs that are gone, so reopening the file reads it fresh. Leaving the screen
      // keeps the tabs (and their unsaved edits).
      disposeClosed(new Set(useFiles.getState().tabs.map((t) => t.id)));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch models when the active tab changes.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    let cancelled = false;
    const prev = ed.getModel();
    if (prev) {
      for (const e of entries.values()) if (e.model === prev) e.view = ed.saveViewState();
    }
    setSelection(null);
    const show = (e: Entry) => {
      ed.setModel(e.model);
      ed.updateOptions({ readOnly: e.readOnly });
      if (e.view) ed.restoreViewState(e.view);
      setLoad({ state: 'ready' });
      setRev((n) => n + 1);
      cb.current.onDirty(active.id, isDirty(e));
      status();
    };
    // A raster image: the viewer reads it (files.readImage), no model.
    if (isRasterImagePath(active.path)) {
      ed.setModel(null);
      setLoad({ state: 'image' });
      cb.current.onDirty(active.id, false);
      status();
      return;
    }
    const have = entries.get(active.id);
    if (have) {
      show(have);
      return;
    }
    ed.setModel(null);
    setLoad({ state: 'loading' });
    oide
      .invoke('files.read', { root: active.root, path: active.path })
      .then(({ content, binary }) => {
        if (cancelled) return;
        if (binary) {
          setLoad({ state: 'binary' });
          return;
        }
        let uri = modelUri(active.root, active.path);
        const existing = monaco.editor.getModel(uri);
        // A renamed tab keeps its model under the old URI: a new file at that path needs its own.
        const owned = existing && [...entries.values()].some((x) => x.model === existing);
        if (owned) uri = uri.with({ query: `n=${Date.now()}` });
        // A model a references peek created for this file becomes the tab's, with the content on disk.
        if (existing && !owned) adoptPeekModel(existing, content);
        const model = (!owned && existing) || monaco.editor.createModel(content, languageFor(active.path), uri);
        const e: Entry = { model, saved: model.getAlternativeVersionId(), base: content, readOnly: content.length > 5_000_000 };
        entries.set(active.id, e);
        // Auto save follows the model, not the editor: a pending write still lands after you leave Files.
        model.onDidChangeContent(() => saver.schedule(e));
        // A file outside every project has no workspace for a language server (they run for trusted projects).
        if (!active.external) lspAttach(model, active.root, active.path, e.readOnly);
        if (isSvgPath(active.path)) seenImage(active.id, active.path);
        show(e);
      })
      .catch((err: unknown) => !cancelled && setLoad({ state: 'error', message: ipcErrorMessage(err) }));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.id]);

  // The diff editor, created the first time a changed file shows its changes.
  const ensureDiff = (): monaco.editor.IStandaloneDiffEditor | null => {
    if (diffRef.current || !diffHost.current) return diffRef.current;
    const de = monaco.editor.createDiffEditor(diffHost.current, {
      ...BASE_OPTIONS,
      originalEditable: false,
      ...windowOptions(phone, touch),
      ...diffWindowOptions(phone),
      renderSideBySide: diff?.layout === 'split',
      // The layout is the user's pick: never switch to unified on its own when the pane is narrow. On a phone the
      // screen asks for unified itself (`shownDiffView`).
      useInlineViewWhenSpaceIsLimited: false,
      renderMarginRevertIcon: false,
      ignoreTrimWhitespace: false,
      diffAlgorithm: 'advanced',
    });
    diffRef.current = de;
    const me = de.getModifiedEditor();
    me.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
    me.addAction({
      id: 'oide.askAgent',
      label: 'Ask an agent about this',
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 0,
      run: (e) => {
        const sel = currentSelection(e, activeRef.current.path);
        if (sel) cb.current.onAsk(sel);
      },
    });
    diffSubs.current = [me.onDidChangeCursorPosition(() => status())];
    return de;
  };

  // Read the original whenever a tab shows its changes, and again when the checkout's changes reload
  // (a commit moves HEAD, a save changes the file list). Only a new tab shows the spinner.
  const diffOn = Boolean(diff);
  useEffect(() => {
    if (!diffOn || load.state !== 'ready') return;
    const e = entries.get(active.id);
    const de = ensureDiff();
    if (!e || !de) return;
    let cancelled = false;
    const left = originalRef.current;
    const sameTab = left && left.tabId === active.id && !left.model.isDisposed() && de.getModel()?.modified === e.model;
    if (!sameTab) setOriginal('loading');
    oide
      .invoke('files.original', { root: active.root, path: active.path, ...(diff?.oldPath ? { oldPath: diff.oldPath } : {}) })
      .then((r) => {
        if (cancelled || entries.get(active.id) !== e || e.model.isDisposed() || diffRef.current !== de) return;
        againstRef.current = r.against;
        if (r.kind === 'binary') return setOriginal('binary');
        const content = r.kind === 'text' ? r.content : '';
        const lang = e.model.getLanguageId();
        let o = originalRef.current;
        if (!o || o.model.isDisposed()) {
          o = { model: monaco.editor.createModel(content, lang), tabId: active.id };
          originalRef.current = o;
        } else {
          o.tabId = active.id;
          if (o.model.getValue() !== content) o.model.setValue(content);
          if (o.model.getLanguageId() !== lang) monaco.editor.setModelLanguage(o.model, lang);
        }
        const cur = de.getModel();
        if (cur?.original !== o.model || cur?.modified !== e.model) de.setModel({ original: o.model, modified: e.model });
        de.getModifiedEditor().updateOptions({ readOnly: e.readOnly });
        setOriginal('ready');
        status();
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.warn('files.original failed', ipcErrorMessage(err));
        setOriginal('error');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffOn, active.id, load.state, diff?.oldPath, diff?.refresh]);

  useEffect(() => {
    diffRef.current?.updateOptions({ renderSideBySide: diff?.layout === 'split' });
  }, [diff?.layout]);

  // The phone was turned, or a trackpad came or went.
  useEffect(() => {
    editorRef.current?.updateOptions({ ...windowOptions(phone, touch), minimap: { ...FILE_MINIMAP, enabled: !phone } });
    diffRef.current?.updateOptions({ ...windowOptions(phone, touch), ...diffWindowOptions(phone) });
  }, [phone, touch]);

  // The selection toolbar is as wide as its agent's name: measured, then placed. The keyboard that opens makes the box lower.
  useLayoutEffect(() => {
    const bar = selectionBar.current;
    const box = bar?.parentElement;
    if (!bar || !box || !selection) return;
    const place = () => {
      const at = placeSelectionBar({ width: bar.offsetWidth, height: bar.offsetHeight }, { width: box.clientWidth, height: box.clientHeight }, selection.place, touch);
      bar.style.top = `${at.top}px`;
      bar.style.left = `${at.left}px`;
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(place);
    ro.observe(box);
    return () => ro.disconnect();
  }, [selection, touch, sendTo?.label]);

  // Switching between the changes and the editor: lay the shown one out at once, report its cursor.
  useEffect(() => {
    if (diffReady) diffRef.current?.layout();
    else editorRef.current?.layout();
    setSelection(null);
    status();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffReady]);

  // Reveal a line (Review "Open in editor", quick open "file.ts:42", a search result), once each.
  const revealed = useRef<number>(undefined);
  useEffect(() => {
    const ed = current();
    if (!ed || !reveal || reveal.tabId !== active.id || revealed.current === reveal.nonce || load.state !== 'ready' || !showEditor) return;
    if (showDiff && !diffReady) return; // wait for the diff to have the file
    revealed.current = reveal.nonce;
    ed.layout(); // it may have just been shown (preview → edit): measure before centring the line
    const lineNumber = Math.max(1, Math.min(reveal.line, ed.getModel()?.getLineCount() ?? reveal.line));
    const startColumn = (reveal.column ?? 0) + 1;
    ed.revealLineInCenter(lineNumber);
    if (reveal.length) ed.setSelection({ startLineNumber: lineNumber, startColumn, endLineNumber: lineNumber, endColumn: startColumn + reveal.length });
    else ed.setPosition({ lineNumber, column: startColumn });
    if (reveal.focus) ed.focus();
  }, [reveal, load.state, active.id, showEditor, showDiff, diffReady]);

  // Leaving the preview: lay the editor out at once (its ResizeObserver fires a frame later).
  useEffect(() => {
    if (showEditor) editorRef.current?.layout();
  }, [showEditor, mdView]);

  const previewSource = useMemo(
    () => (mdView && load.state === 'ready' ? (entries.get(active.id)?.model.getValue() ?? '') : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rev, active.id, load.state, Boolean(mdView)],
  );

  // Dispose models of closed tabs, and (on mount too) report every open tab's dirty state from its
  // model, so the tab dots and close warnings match the editor after coming back to Files.
  const openIds = tabs.map((t) => t.id).join('\n');
  useEffect(() => {
    const open = new Set(openIds.split('\n'));
    disposeClosed(open);
    for (const id of imagesSeen) if (!open.has(id)) imagesSeen.delete(id);
    for (const id of open) {
      const e = entries.get(id);
      cb.current.onDirty(id, e ? isDirty(e) : false);
    }
  }, [openIds]);

  return (
    <div className="relative flex-1 min-h-0 flex">
      <div
        ref={host}
        className={showEditor && !showDiff ? 'flex-1 min-w-0 min-h-0' : 'hidden'}
        data-testid="monaco-host"
        style={{ visibility: load.state === 'ready' ? 'visible' : 'hidden' }}
      />
      <div
        ref={diffHost}
        className={showDiff ? 'flex-1 min-w-0 min-h-0' : 'hidden'}
        data-testid="monaco-diff-host"
        data-layout={diff?.layout}
        style={{ visibility: diffReady ? 'visible' : 'hidden' }}
      />
      {showDiff && !diffReady && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Spinner label={`Loading the changes to ${active.path}`} />
        </div>
      )}
      {diff && load.state === 'ready' && (original === 'binary' || original === 'error') && (
        <div role="status" className="absolute top-0 right-0 z-10 m-2 px-2.5 py-1 rounded-md bg-card border border-line-2 font-sans text-[11.5px] text-ink-3">
          {original === 'binary' ? 'The changes to this file cannot be shown (binary or too large).' : 'The changes to this file could not be read.'}
        </div>
      )}
      {showPreview && !showDiff && load.state === 'ready' && isSvgPath(active.path) && (
        <ImageView
          key={active.id}
          src={svgDataUrl(previewSource)}
          svgSource={previewSource}
          bytes={new TextEncoder().encode(previewSource).length}
          path={active.path}
          root={active.root}
          source="svg"
          onSaved={(p: string) => onOpenFile?.(p)}
          onEdit={() => useFiles.getState().pinTab(active.id)}
          className={`flex-1 min-w-0 ${mdView === 'edit' ? 'border-l border-line' : ''}`}
        />
      )}
      {showPreview && !showDiff && load.state === 'ready' && !isSvgPath(active.path) && (
        <MarkdownPreview
          source={previewSource}
          path={active.path}
          onOpenFile={(p: string) => onOpenFile?.(p)}
          scrollRef={previewRef}
          className={`flex-1 min-w-0 ${mdView === 'edit' ? 'border-l border-line' : ''}`}
        />
      )}
      {load.state === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Spinner label={`Opening ${active.path}`} />
        </div>
      )}
      {load.state === 'image' && (
        <RasterImage root={active.root} path={active.path} reload={imageReload} onOpened={() => seenImage(active.id, active.path)} onEdit={() => useFiles.getState().pinTab(active.id)} onSaved={(p: string, replaced: boolean) => (replaced ? setImageReload((n) => n + 1) : onOpenFile?.(p))} />
      )}
      {load.state === 'binary' && <div className="absolute inset-0 px-5 py-6 text-[12.5px] text-ink-3">This is a binary file. oIDE does not edit binary files.</div>}
      {load.state === 'error' && (
        <div role="alert" className="absolute inset-0 px-5 py-6 text-[12.5px] text-bad">
          Couldn't open {active.path}: {load.message}
        </div>
      )}
      {selection && load.state === 'ready' && showEditor && !showDiff && (
        <div
          ref={selectionBar}
          className="absolute z-10 flex phone:flex-wrap gap-1 p-1 max-w-[calc(100%-16px)] rounded-[9px] bg-card border border-line-3 shadow-[0_8px_24px_rgba(0,0,0,0.45)] font-sans"
          role="toolbar"
          aria-label="Selection actions"
        >
          <button
            type="button"
            className="shrink-0 h-7 touch:h-11 px-2.5 rounded-sm bg-accent text-on-accent font-semibold text-[12px] border-0 cursor-pointer hover:brightness-110"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => cb.current.onAsk(selection)}
          >
            Ask an agent about this
          </button>
          {sendTo && (
            <button
              type="button"
              className="min-w-0 truncate h-7 touch:h-11 px-2.5 rounded-sm bg-transparent text-ink text-[12px] border-0 cursor-pointer hover:bg-raised"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => sendTo.run(selection)}
            >
              {sendTo.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The strip and the button column a diff keeps beside its text: a phone gives that room to the text. */
const diffWindowOptions = (phone: boolean): monaco.editor.IDiffEditorOptions => ({ renderOverviewRuler: !phone, renderGutterMenu: !phone });

function currentSelection(ed: monaco.editor.ICodeEditor, path: string): SelectionInfo | null {
  const model = ed.getModel();
  const s = ed.getSelection();
  if (!model || !s) return null;
  const startLine = s.startLineNumber;
  const endLine = s.endColumn === 1 && s.endLineNumber > s.startLineNumber ? s.endLineNumber - 1 : s.endLineNumber;
  return { path, startLine, endLine, text: s.isEmpty() ? '' : model.getValueInRange(s) };
}
