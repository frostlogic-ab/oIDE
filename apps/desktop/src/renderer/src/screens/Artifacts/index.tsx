/**
 * Artifacts screen (docs/wiki/raw/design/Artifacts.dc.html, page: docs/wiki/pages/screen-artifacts.md).
 *
 * Grid of local artifacts filtered by kind, the shared project scope and a search; a detail pane
 * with a live preview, Open, Give to an agent, Update (a linked artifact, retrieved again by an
 * agent), Open in claude.ai (or Figma), Rename, Delete, Agents using it and History (view, restore or compare
 * versions); one New artifact dialog (from a link, files, or blank). A link is retrieved by an agent
 * (ADR 0014): the card and the detail pane show it retrieving, or why it failed. Open shows the
 * editor for the kind (Viewer.tsx). Folders (ADR 0053): a breadcrumb, folder tiles before the cards and New folder
 * (FolderTiles.tsx, folders.ts); the route's `folderId` is the folder shown, so Back and Forward step through them.
 * Sort (Last edited, Name, Kind, Created) and the folder shown last are remembered on this computer (viewStore.ts).
 * Cards and folder tiles drag onto a folder tile, a breadcrumb segment, "Up to <parent>" or the folder shown
 * (useGridDrag.ts, dragMove.ts), with Undo on the toast.
 * Right-click menus (screen-artifacts.md › Folders › Context menus): a card's, a folder tile's and the empty grid's,
 * also from the Menu key and Shift+F10; F2 renames and Delete asks to delete the focused card or tile.
 * Selecting several (screen-artifacts.md › Folders › Selecting several, selection.ts): Ctrl/Cmd-click, Shift-click and
 * Ctrl/Cmd+A pick cards and tiles; the detail pane then sums them up, and a drag, Move to folder… or Delete… takes them all.
 * On touch and on a phone (screen-artifacts.md › On a phone): a tap opens a card or tile, "…" has its menu with Details (the
 * detail pane as a sheet), and Select picks several by tapping, with a bar of what can be done with them (SelectionBar).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { ARTIFACT_FOLDER_LIMITS, type AgentSummary, type ArtifactFolder, type ArtifactFolders, type ArtifactMeta, type ArtifactUse, type ArtifactVersion, type CommandOutput } from '@oide/protocol';
import { Badge, Button, EmptyState, Icon, IconButton, LinkButton, Menu, Spinner, StatusDot, agentStatusMeta, cn, isContextMenuKey, useContextMenu, type ContextMenuEntry } from '@oide/ui';
import { HeaderSlot } from '../../components/frame/HeaderSlot';
import { invokeOr, ipcErrorMessage, isNotImplemented, oide } from '../../lib/bridge';
import { artifactAgentMarks, useAgents, type ArtifactAgentMark } from '../../stores/agents';
import { projectName as nameOf, useProjects } from '../../stores/projects';
import { artifactGrid, closeArtifactViewer, navigate, useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { toast } from '../../stores/ui';
import { trackArtifactVersionRestored, trackContextMenuOpened } from '../../lib/telemetry';
import { copyText } from '../Files/TreeActions';
import { BulkDeleteDialog, DeleteDialog, DeleteFolderDialog, MoveArtifactDialog, MoveToFolderDialog, NewArtifactDialog, RenameDialog, type FolderDeleteResult } from './Dialogs';
import { moveBlocked, moveMenuItems, placeLabel } from './move';
import { commitArtifact } from '../../components/ArtifactCommit';
import { openArtifactAgent } from './openArtifactAgent';
import { draftIdsKey, hasDesignEdits, useArtifactDrafts } from './draftStore';
import { useFileDrop, type DroppedFiles } from './drop';
import { BrokenImportBadge, FixImportPanel } from './FixImportPanel';
import { ArtifactPreview, KindThumb } from './Preview';
import { ArtifactKindBadge } from './ArtifactKindBadge';
import { ArtifactThumbnail } from './Thumbnail';
import { ProjectPrompt, RetrievalCardLine, RetrievalStatus, useRetrieval } from './Retrieval';
import { Viewer, type CompareSide, type ViewerMode } from './Viewer';
import { BoardViewer } from './Board/BoardViewer';
import { ResearchDialog } from './Research/ResearchDialog';
import { useNewArtifact } from './newArtifactStore';
import { openResearch, useResearchDialog } from './Research/researchStore';
import { DesignCardsSection } from './DesignCards';
import { DROP_OVER, FolderBreadcrumb, FolderTile } from './FolderTiles';
import { artifactCount, artifactsIn, childrenOf, countIn, folderLabel, pathOf, subtreeOf } from './folders';
import { applyMove, applyOrigin, dragLabel, movesOnto, originOf, placeGroups, type DragItems, type MoveOrigin } from './dragMove';
import { useGridDrag } from './useGridDrag';
import {
  artifactKey,
  clear,
  deletePlan,
  deleteResult,
  emptySelection,
  folderKey,
  inView,
  itemsOf,
  primaryAfter,
  range,
  selectAll,
  selectOnly,
  selectionSummary,
  toggle,
  visibleKeys,
  type ItemKey,
  type Selection,
} from './selection';
import { PlanBuildSection, usePlanBuild } from './PlanBuild';
import { ResearchHandoffSection, useResearchHandoff } from './Research/handoff';
import { ResearchQuestion } from './Research/ResearchRecord';
import { useArtifactsView } from './viewStore';
import { OnceTip } from '../../components/OnceTip';
import {
  ARTIFACT_SORTS,
  KIND_TABS,
  activeRetrieval,
  agentsUsing,
  openLinkOf,
  canUpdateFromLink,
  filterArtifacts,
  isArtifactSort,
  kindCounts,
  kindLabelOf,
  isResearch,
  relativeTime,
  retrievalLine,
  sortArtifacts,
  usageLine,
  versionLabel,
  type KindTab,
} from './model';
import './artifacts.css';
import { ResizableAside, type PanelSheet } from '../../components/ResizableAside';
import { MAIN_MIN_CLASS, PANELS } from '../../lib/panels';
import { useBackStep } from '../../lib/backStep';
import { onResize } from '../../lib/roomAbove';
import { usePhone, useTouch } from '../../lib/phone';

type Detail = CommandOutput<'artifacts.get'>;
type OpenAs = { mode?: ViewerMode; compare?: { from: CompareSide; to: CompareSide } };

const NO_FOLDERS: ArtifactFolders = { folders: [], placement: {} };

/** List + uses log + folders (ADR 0053), refreshed on `artifacts.changed`. */
function useLibrary() {
  const [list, setList] = useState<ArtifactMeta[] | null>(null);
  const [uses, setUses] = useState<Record<string, ArtifactUse[]>>({});
  const [error, setError] = useState<string | null>(null);
  /** True once a list came back from main. A failed first load leaves `list` empty but not `loaded`. */
  const [loaded, setLoaded] = useState(false);
  const [folders, setFolders] = useState<ArtifactFolders>(NO_FOLDERS);
  /** True once folders came back (or failed): a route's folder that is not among them is gone. */
  const [foldersLoaded, setFoldersLoaded] = useState(false);
  /**
   * Loads overlap (an import's `created` then a rename's `renamed`), and `artifacts.list` reads files
   * for never-edited imports, so an older load can resolve last: only the latest one is applied.
   */
  const seq = useRef(0);
  const folderSeq = useRef(0);

  const loadFolders = useCallback(async () => {
    const mine = ++folderSeq.current;
    try {
      const f = await invokeOr('artifacts.folders', {}, NO_FOLDERS);
      if (mine === folderSeq.current) setFolders(f);
    } catch {
      // Folders are an extra: a failed read keeps the last ones, and the grid still lists every artifact.
    } finally {
      if (mine === folderSeq.current) setFoldersLoaded(true);
    }
  }, []);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    void loadFolders();
    try {
      const l = await invokeOr('artifacts.list', {}, []);
      if (mine !== seq.current) return;
      setList(l);
      setLoaded(true);
      setError(null);
      if (!l.length) return;
      const u = await invokeOr('artifacts.uses', { ids: l.map((a) => a.id).slice(0, 500) }, {});
      if (mine === seq.current) setUses(u);
    } catch (err) {
      if (mine !== seq.current) return;
      setList((prev) => prev ?? []);
      setError(ipcErrorMessage(err));
    }
  }, [loadFolders]);

  useEffect(() => {
    void load();
    // A folder change (create, rename, place…) touches no artifact: only the folders are read again.
    return oide.on('artifacts.changed', (e) => void (e.change === 'folders' ? loadFolders() : load()));
  }, [load, loadFolders]);

  return { list, loaded, uses, error, reload: load, folders, foldersLoaded, setFolders, reloadFolders: loadFolders };
}

function useDetail(id: string | undefined) {
  const [detail, setDetail] = useState<Detail | null>(null);
  /**
   * Loads overlap (an artifact written twice in a row: each `artifacts.changed` starts one) and main
   * reads files for each, so an older load can resolve last: only the latest one is applied. Else the
   * open Viewer stays on the older version (its Assets read for it, missing a page written since).
   */
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!id) return setDetail(null);
    try {
      const got = await oide.invoke('artifacts.get', { id });
      if (mine === seq.current) setDetail(got);
    } catch (err) {
      if (mine !== seq.current) return;
      if (!isNotImplemented(err)) toast(`Couldn't load the artifact: ${ipcErrorMessage(err)}`, 'error');
      setDetail(null);
    }
  }, [id]);
  useEffect(() => {
    setDetail((d) => (d?.meta.id === id ? d : null));
    void load();
    return oide.on('artifacts.changed', (e) => {
      if (e.id && e.id !== id) return;
      // Deleted (by an agent, or in another window): drop it instead of reporting a failed load.
      if (e.change === 'deleted') return setDetail(null);
      // A card approval changes no file: the open board reloads its approvals itself.
      if (e.change === 'approval') return;
      void load();
    });
  }, [id, load]);
  return { detail, setDetail, reload: load };
}

export default function ArtifactsScreen() {
  const route = useRouter((s) => s.route);
  const routeId = route.screen === 'artifacts' ? route.params.artifactId : undefined;
  const scope = useScope((s) => s.scope);
  const setScope = useScope((s) => s.setScope);
  const projects = useProjects((s) => s.list);
  const agents = useAgents((s) => s.byId);
  // Artifact agents are not on the Wall: the card says when one works or needs you (ADR 0017, amendment 2026-12-07).
  const marks = useMemo(() => artifactAgentMarks(Object.values(agents)), [agents]);
  const { list, loaded, uses, error: listError, reload: reloadList, folders: lib, foldersLoaded, setFolders, reloadFolders } = useLibrary();
  const [kind, setKind] = useState<KindTab>('all');
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<'new' | 'rename' | 'move' | 'delete' | null>(null);
  /** Move to folder… (an artifact or a folder) and Delete folder…, from the right-click menus. */
  const [folderDialog, setFolderDialog] = useState<{ kind: 'move-artifact' | 'move-folder' | 'delete-folder'; id: string } | null>(null);
  /** How the open Viewer was asked to show (Compare from History); whether it is open is the route's. */
  const [openAs, setOpenAs] = useState<(OpenAs & { id: string }) | null>(null);
  /** Files dropped on the grid, handed to the New artifact dialog (Files). */
  const [dropped, setDropped] = useState<DroppedFiles | null>(null);

  const projectName = useCallback((id: string | undefined) => (id ? nameOf(projects, id) : 'Personal'), [projects]);
  // Folders (ADR 0053). The route's folder, else (an artifact opened from elsewhere) the selected artifact's, else the
  // root; a folder that is gone is the root.
  const { folders, placement } = lib;
  const routeFolder = route.screen === 'artifacts' ? route.params.folderId : undefined;
  const wantedFolder = routeFolder ?? (routeId ? placement[routeId] : undefined);
  const folderId = wantedFolder && folders.some((f) => f.id === wantedFolder) ? wantedFolder : undefined;
  const searching = query.trim() !== '';
  const sort = useArtifactsView((s) => s.sort);
  /** Every artifact that matches the kind, project and search, in any folder (what folder counts count). */
  const matching = useMemo(() => filterArtifacts(list ?? [], { kind, project: scope, query }, projectName), [list, kind, scope, query, projectName]);
  // A search looks through every folder; otherwise the grid is the current folder's artifacts, after its subfolders.
  const visible = useMemo(
    () => sortArtifacts(searching ? matching : artifactsIn(folderId, matching, placement, folders), sort),
    [searching, matching, folderId, placement, folders, sort],
  );
  /** "Designs 4": what each kind tab would show here (the project and search applied, in this folder or all when searching). */
  const tabCounts = useMemo(() => {
    const any = filterArtifacts(list ?? [], { kind: 'all', project: scope, query }, projectName);
    return kindCounts(searching ? any : artifactsIn(folderId, any, placement, folders));
  }, [list, scope, query, projectName, searching, folderId, placement, folders]);
  const subfolders = useMemo(() => (searching ? [] : childrenOf(folders, folderId)), [searching, folders, folderId]);
  // Selecting several (selection.ts): cards and tiles picked by hand, made in this view (folder, kind, project, search);
  // another view starts with none. With none picked, the route's artifact (the primary) is the one shown selected.
  const view = `${folderId ?? ''}|${kind}|${scope}|${query.trim()}`;
  const [rawSelection, setSelection] = useState<Selection>(() => emptySelection(view));
  const selection = inView(rawSelection, view);
  const viewRef = useRef(view);
  viewRef.current = view;
  const pick = useCallback((f: (s: Selection) => Selection) => setSelection((s) => f(inView(s, viewRef.current))), []);
  // Dropped for good on a view change, so going back to the earlier view does not bring it back.
  useEffect(() => setSelection((s) => inView(s, view)), [view]);
  // A finger has no double click, right click or Ctrl; a phone has no room for the detail pane beside the grid.
  const touch = useTouch();
  const phone = usePhone();
  const handheld = touch || phone;
  /** Select (touch, phone): a tap picks instead of opening, until Done, a finished action or another folder. */
  const [selecting, setSelecting] = useState(false);
  const endSelecting = useCallback(() => {
    setSelecting(false);
    pick(clear);
  }, [pick]);
  useBackStep(selecting, endSelecting);
  /** On a phone: the project and the order are shown, under the search field. */
  const [filtering, setFiltering] = useState(false);
  /** The artifact whose details are open as a sheet (a phone only; elsewhere they are beside the grid). */
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  /** The folder whose name is in inline rename (New folder). */
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  /** New folder inside (a tile's menu) steps into that folder: the new tile opens in rename there. */
  const pendingRename = useRef<string | null>(null);
  // A layout effect: it lands with the folder change itself, so a passive one flushed late cannot end a rename that New
  // folder started in the meantime (the first load resolving the route's folder, then a quick click).
  useLayoutEffect(() => {
    const made = pendingRename.current;
    pendingRename.current = null;
    pick((s) => (made ? selectOnly(s, folderKey(made)) : clear(s)));
    setRenamingFolder(made);
    setSelecting(false);
  }, [folderId, pick]);
  // A route to a folder deleted since (Back to it, another window): the root, without an error.
  const routeFolderGone = Boolean(routeFolder) && foldersLoaded && !folders.some((f) => f.id === routeFolder);
  // Back from the rail or Ctrl+K (a route naming no folder and no artifact, and not a step of Back or Forward): the
  // folder shown last. One that is gone since falls back to the root (above); a route naming an artifact opens its folder.
  const [lastFolder] = useState(() => {
    const { route: r, forward } = useRouter.getState();
    const bare = r.screen === 'artifacts' && !r.params.folderId && !r.params.artifactId && forward.length === 0;
    return bare ? useArtifactsView.getState().folderId : null;
  });
  useEffect(() => {
    if (lastFolder) useRouter.getState().replace('artifacts', { folderId: lastFolder });
  }, [lastFolder]);
  // Remember the folder shown, once folders are known (before that every folder looks gone).
  useEffect(() => {
    if (foldersLoaded) useArtifactsView.getState().setFolder(folderId ?? null);
  }, [foldersLoaded, folderId]);
  useEffect(() => {
    if (!routeFolderGone || route.screen !== 'artifacts') return;
    const { folderId: _gone, ...rest } = route.params;
    useRouter.getState().replace('artifacts', rest);
  }, [routeFolderGone, route]);
  const selectedId = routeId && (list ?? []).some((a) => a.id === routeId) ? routeId : visible[0]?.id;
  const { detail, setDetail, reload } = useDetail(selectedId);
  const select = (id: string) => useRouter.getState().replace('artifacts', artifactGrid(id, folderId).params);
  /** The grid's items in the order shown: folder tiles, then cards. */
  const order = useMemo(() => [...subfolders.map((f) => folderKey(f.id)), ...visible.map((a) => artifactKey(a.id))], [subfolders, visible]);
  const picked = visibleKeys(selection.keys, order);
  /** What is shown selected: the items picked, else the primary card (not where its details are not beside the grid). */
  const chosen = picked.length ? picked : !selecting && !(touch && phone) && selectedId && visible.some((a) => a.id === selectedId) ? [artifactKey(selectedId)] : [];
  const chosenSet = new Set(chosen);
  const multi = chosen.length > 1;
  // The primary changed elsewhere (Show in folder, a new artifact, a delete): a selection without it is dropped.
  const lastPrimary = useRef(selectedId);
  useEffect(() => {
    if (lastPrimary.current === selectedId) return;
    lastPrimary.current = selectedId;
    // Select has no primary: what is picked does not hang on the first card, which changes with any save.
    if (selectedId && !selecting) pick((s) => (s.keys.includes(artifactKey(selectedId)) ? s : clear(s)));
  }, [selectedId, selecting, pick]);
  /**
   * A click on a card or tile: alone, or with Ctrl/Cmd (toggle) or Shift (a range, added to with Ctrl/Cmd too). A tap opens
   * it; while Select is on, it picks it or lets it go.
   */
  const clickItem = (key: ItemKey, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    const add = selecting || e.ctrlKey || e.metaKey;
    if (!add && !e.shiftKey) {
      if (touch) return key.startsWith('a:') ? openCard(key.slice(2)) : goToFolder(key.slice(2));
      pick((s) => selectOnly(s, key));
      if (key.startsWith('a:')) select(key.slice(2));
      return;
    }
    // A Shift-click with nothing picked by hand ranges from the card shown selected.
    const from = selection.anchor ?? (chosen.length === 1 ? chosen[0]! : null);
    const next = e.shiftKey ? range({ ...selection, anchor: from }, key, order, add, chosen) : toggle(selection, key, chosen);
    pick(() => next);
    // Not while Select is on: with no folder in the route, a search result from another folder would move the grid there.
    if (selecting) return;
    const primary = primaryAfter(next.keys, key, selectedId);
    if (primary && primary !== selectedId) select(primary);
  };
  /** Step into a folder (or up to one, or the root): a step in history, so Back comes back here. */
  const goToFolder = (id: string | undefined) => navigate('artifacts', id ? { folderId: id } : {});
  // The Viewer is open while the route says so (`open`), so Back and Forward step through it: opening is a
  // `navigate` (the grid is the step before), closing goes back to the grid (router.ts). It keeps the folder.
  const routeOpen = route.screen === 'artifacts' && route.params.open === true && Boolean(routeId) && routeId === selectedId;
  const opened: false | OpenAs = routeOpen ? (openAs && openAs.id === selectedId ? openAs : {}) : false;
  const openViewer = (id: string, o?: OpenAs) => {
    setOpenAs(o ? { ...o, id } : null);
    navigate('artifacts', { artifactId: id, open: true, ...(folderId ? { folderId } : {}) });
  };
  /** From the grid: the card is the one selected when the viewer closes. */
  const openCard = (id: string) => {
    select(id);
    openViewer(id);
  };
  useEffect(() => {
    if (!routeOpen) setOpenAs(null);
    else setDetailsFor(null);
  }, [routeOpen]);
  /** Meta from main (a retrieval started or was cancelled, a new entry): a new version reloads. */
  const applyMeta = (m: ArtifactMeta) => {
    if (!detail || detail.meta.id !== m.id) return;
    if (detail.meta.version !== m.version || detail.meta.entry !== m.entry) return void reload();
    setDetail((d) => (d && d.meta.id === m.id ? { ...d, meta: m } : d));
  };

  // Back from another screen with unsaved edits (draftStore.ts): reopen the editor on the artifact the
  // route names when it has a draft, or (the rail and Ctrl+K carry no artifact) on the one whose Viewer was
  // open when the screen was left. Once, and not again after the user went back to the grid (that is what
  // "Keep as draft" does: the card's Unsaved badge is the way back). A route that already opens it (Back to
  // the open artifact) is left as it is, so the Viewer is not opened twice; a grid reached by Back or Forward
  // (a Forward step is left) is that history step, so it stays the grid and Forward keeps working.
  const resumed = useRef(false);
  const [leftOpen] = useState(() => useArtifactDrafts.getState().lastOpenId);
  const [byHistory] = useState(() => useRouter.getState().forward.length > 0);
  const draftIds = useArtifactDrafts(draftIdsKey);
  const hasDraft = useMemo(() => new Set(draftIds.split(',')), [draftIds]);
  useEffect(() => {
    // Only after a list really came back: a failed load must not look like "every artifact is gone".
    if (!list || !loaded) return;
    const store = useArtifactDrafts.getState();
    store.prune(new Set(list.map((a) => a.id)));
    if (resumed.current) return;
    resumed.current = true;
    // An agent moved the artifact to another entry file while away: the old text is not that file's.
    for (const a of list) {
      const d = useArtifactDrafts.getState().drafts[a.id];
      if (!d || d.entry === a.entry) continue;
      store.clear(a.id);
      toast(`${a.title} now opens on another page, so your unsaved edits to the old one were discarded.`, 'warning');
    }
    const now = useArtifactDrafts.getState();
    // A text draft, or Design panel edits not saved yet (draftStore.ts).
    const kept = (x: string) => Boolean(now.drafts[x]) || hasDesignEdits(now, x);
    const id = byHistory ? undefined : routeId ? (kept(routeId) ? routeId : undefined) : leftOpen && kept(leftOpen) ? leftOpen : undefined;
    store.setLastOpen(id ?? null);
    if (!id) return;
    navigate('artifacts', { artifactId: id, open: true });
  }, [list, loaded, routeId, leftOpen, byHistory]);
  // A design's "On cards" link opens its board on that card (kanban-boards.md › Designs); Back to it does too.
  const openOnCard = routeOpen && route.screen === 'artifacts' ? route.params.cardId : undefined;
  // An open artifact that is gone (deleted since this step was in history): the grid, without an error.
  const routeOpenMissing = route.screen === 'artifacts' && route.params.open === true && loaded && Boolean(list) && !(list ?? []).some((a) => a.id === routeId);
  useEffect(() => {
    if (routeOpenMissing) useRouter.getState().replace('artifacts', routeFolder ? { folderId: routeFolder } : {});
  }, [routeOpenMissing, routeFolder]);
  const shown = detail?.meta.id === selectedId ? detail : null;
  // Remember which Viewer is open so leaving the screen mid-edit can bring it back. Derived from what is
  // actually rendered (not the route), so a selection change while open never records an artifact
  // whose Viewer the user did not see; any close (grid, another selection, deletion) forgets it.
  // Unmounting does not re-run the effect, so leaving the screen keeps the value.
  const openId = opened && shown ? shown.meta.id : undefined;
  useEffect(() => {
    // Not before the list loaded: the resume above still needs the value from the last visit.
    if (!loaded) return;
    useArtifactDrafts.getState().setLastOpen(openId ?? null);
  }, [openId, loaded]);
  const closeViewer = () => {
    useArtifactDrafts.getState().setLastOpen(null);
    closeArtifactViewer();
  };

  // A dialog opened from a card's menu or key acts on the card just selected: its meta from the list until its detail loads.
  const actionMeta = shown?.meta ?? (list ?? []).find((a) => a.id === selectedId);
  const actionDialogs = actionMeta && (
    <>
      <RenameDialog
        open={dialog === 'rename'}
        meta={actionMeta}
        onClose={() => setDialog(null)}
        onRenamed={(meta) => {
          setDialog(null);
          setDetail((d) => (d && d.meta.id === meta.id ? { ...d, meta } : d));
          toast(`Renamed to ${meta.title}`, 'success');
        }}
      />
      <MoveArtifactDialog
        open={dialog === 'move'}
        meta={actionMeta}
        projects={projects}
        onClose={() => setDialog(null)}
        onMoved={(meta, to) => {
          setDialog(null);
          // The `moved` event reloads it too; until then the header, Agent panel and design rules follow this.
          setDetail((d) => (d && d.meta.id === meta.id ? { ...d, meta } : d));
          const folder = `.oide/artifacts/${meta.slug}/`;
          if (to === 'repo') {
            toast(`Moved ${meta.title} to ${folder} in ${projectName(meta.projectId)}. Commit it to share it with your team.`, 'success', {
              action: { label: 'Commit', run: () => void commitArtifact(meta.id, meta.title) },
              duration: 15000,
            });
          } else {
            toast(`Moved ${meta.title} to Personal. The removal of ${folder} waits in Source Control until you commit it.`, 'success');
          }
        }}
      />
      <DeleteDialog
        open={dialog === 'delete'}
        meta={actionMeta}
        onClose={() => setDialog(null)}
        onDeleted={() => {
          setDialog(null);
          closeViewer();
          setDetail(null);
          useArtifactDrafts.getState().clear(actionMeta.id);
          useArtifactDrafts.getState().setDesign(actionMeta.id, null);
          toast(`Deleted ${actionMeta.title}`, 'success');
          const next = visible.find((a) => a.id !== actionMeta.id);
          useRouter.getState().replace('artifacts', artifactGrid(next?.id, folderId).params);
        }}
      />
    </>
  );

  /** A new artifact made while inside a folder lands in it. */
  const placeNew = (meta: ArtifactMeta) => {
    if (!folderId) return;
    const to = folderId;
    setFolders((f) => ({ ...f, placement: { ...f.placement, [meta.id]: to } }));
    oide.invoke('artifacts.place', { ids: [meta.id], folderId: to }).catch((err: unknown) => {
      toast(`Couldn't put ${meta.title} in the folder: ${ipcErrorMessage(err)}`, 'error');
      setFolders((f) => {
        const { [meta.id]: _undo, ...placement } = f.placement;
        return { ...f, placement };
      });
    });
  };
  /** New folder: "New folder" (main makes it "New folder 2", … when taken) in the current folder, in inline rename. */
  const createFolder = async (name: string, parentId: string | undefined): Promise<ArtifactFolder> => {
    const made = await oide.invoke('artifacts.folderCreate', { name, ...(parentId ? { parentId } : {}) });
    setFolders((f) => (f.folders.some((x) => x.id === made.id) ? f : { ...f, folders: [...f.folders, made] }));
    return made;
  };
  /** New folder in `parent` (the current folder by default); another folder (New folder inside) is stepped into first. */
  const newFolder = async (parent = folderId) => {
    try {
      const made = await createFolder('New folder', parent);
      setQuery('');
      if (parent !== folderId) {
        pendingRename.current = made.id;
        goToFolder(parent);
        return;
      }
      setSelecting(false);
      pick((s) => selectOnly(s, folderKey(made.id)));
      setRenamingFolder(made.id);
    } catch (err) {
      toast(`Couldn't create the folder: ${ipcErrorMessage(err)}`, 'error');
    }
  };
  const folderName = (id: string | null | undefined) => (id ? (folders.find((f) => f.id === id)?.name ?? 'Artifacts') : 'Artifacts');
  /** The folder an artifact sits in (undefined: the root, or a folder that is gone). */
  const folderOfArtifact = (id: string) => {
    const at = placement[id];
    return at && folders.some((f) => f.id === at) ? at : undefined;
  };
  /** File an artifact into a folder (`null`: the root), shown at once; a refusal puts it back and rejects. */
  const placeArtifact = async (a: ArtifactMeta, to: string | null) => {
    const was = placement[a.id];
    const put = (at: string | undefined) =>
      setFolders((f) => {
        const { [a.id]: _old, ...rest } = f.placement;
        return { ...f, placement: at ? { ...rest, [a.id]: at } : rest };
      });
    put(to ?? undefined);
    try {
      await oide.invoke('artifacts.place', { ids: [a.id], folderId: to, via: 'menu' });
      // The selected card left the folder shown: the grid stays here (a route without a folder follows its artifact).
      if (a.id === selectedId && (to ?? undefined) !== folderId) useRouter.getState().replace('artifacts', artifactGrid(undefined, folderId).params);
      toast(`Moved ${a.title} to ${folderName(to)}`, 'success');
    } catch (err) {
      put(was);
      throw err;
    }
  };
  const moveFolder = async (f: ArtifactFolder, parentId: string | null) => {
    const next = await oide.invoke('artifacts.folderMove', { id: f.id, parentId });
    setFolders((l) => ({ ...l, folders: l.folders.map((x) => (x.id === f.id ? next : x)) }));
    toast(`Moved ${f.name} to ${folderName(parentId)}`, 'success');
  };
  const failed = (what: string) => (err: unknown) => toast(`Couldn't move ${what}: ${ipcErrorMessage(err)}`, 'error');
  const renameFolder = async (id: string, name: string): Promise<string | null> => {
    const was = folders.find((f) => f.id === id);
    if (was && was.name === name) {
      setRenamingFolder(null);
      return null;
    }
    try {
      const next = await oide.invoke('artifacts.folderRename', { id, name });
      setFolders((f) => ({ ...f, folders: f.folders.map((x) => (x.id === id ? next : x)) }));
      setRenamingFolder(null);
      return null;
    } catch (err) {
      return ipcErrorMessage(err);
    }
  };

  /**
   * A drop (useGridDrag.ts), or Move to folder… for a selection (`via: 'menu'`): shown at once, then one
   * `artifacts.place` for the artifacts and `artifacts.folderMove` for each folder. The toast's Undo puts everything
   * back where it was; a refusal reads the folders again and says why (a menu's move rejects, for its dialog to show).
   */
  const moveTo = async (items: DragItems, target: string | undefined, via: 'drag' | 'menu' = 'drag') => {
    const moves = movesOnto(items, target, lib);
    if (!moves) return;
    const origin = originOf(moves, lib);
    const first = moves.artifacts.length ? list?.find((a) => a.id === moves.artifacts[0])?.title : folders.find((f) => f.id === moves.folders[0])?.name;
    const what = dragLabel(moves.artifacts.length + moves.folders.length, first);
    const where = target === undefined ? 'Artifacts' : (folders.find((f) => f.id === target)?.name ?? 'the folder');
    setFolders((f) => applyMove(f, moves, target));
    try {
      // One call for every artifact (main takes up to ARTIFACT_FOLDER_LIMITS.place at once; Ctrl+A may pick more).
      for (let i = 0; i < moves.artifacts.length; i += ARTIFACT_FOLDER_LIMITS.place) {
        await oide.invoke('artifacts.place', { ids: moves.artifacts.slice(i, i + ARTIFACT_FOLDER_LIMITS.place), folderId: target ?? null, via });
      }
      for (const id of moves.folders) await oide.invoke('artifacts.folderMove', { id, parentId: target ?? null, via });
    } catch (err) {
      void reloadFolders();
      if (via === 'menu') throw err;
      toast(`Couldn't move ${what} to ${where}: ${ipcErrorMessage(err)}`, 'error');
      return;
    }
    if (via === 'menu') {
      endSelecting();
      // The primary card left the folder shown: the grid stays here, as for one artifact.
      if (selectedId && moves.artifacts.includes(selectedId) && target !== folderId) useRouter.getState().replace('artifacts', artifactGrid(undefined, folderId).params);
    }
    toast(`Moved ${what} to ${where}`, 'success', { action: { label: 'Undo', run: () => void undoMove(origin, what) } });
  };
  const undoMove = async (origin: MoveOrigin, what: string) => {
    setFolders((f) => applyOrigin(f, origin));
    try {
      for (const g of placeGroups(origin)) await oide.invoke('artifacts.place', g);
      for (const f of origin.folders) await oide.invoke('artifacts.folderMove', { id: f.id, parentId: f.parentId ?? null });
    } catch (err) {
      toast(`Couldn't put ${what} back: ${ipcErrorMessage(err)}`, 'error');
      void reloadFolders();
    }
  };
  const drag = useGridDrag({ lib, onMove: (items, target) => void moveTo(items, target), onOpen: goToFolder });

  const created = (meta: ArtifactMeta) => {
    setDialog(null);
    setKind('all');
    setQuery('');
    if (meta.projectId && scope !== 'all' && scope !== meta.projectId) void setScope(meta.projectId);
    select(meta.id);
  };
  /**
   * A design whose agent started with it (New artifact › Start from, a whiteboard's Turn into a design…):
   * opened on the Agent panel, with that conversation selected. The list is reloaded first, since the
   * open request is only honoured for an artifact the list has.
   */
  const startedWithAgent = async (meta: ArtifactMeta, agent: AgentSummary | null) => {
    setDialog(null);
    setKind('all');
    setQuery('');
    if (meta.projectId && scope !== 'all' && scope !== meta.projectId) void setScope(meta.projectId);
    await reloadList();
    openArtifactAgent(meta.id, agent?.id);
  };
  /**
   * Research with an agent… (research.md) from the header or the Command bar, hosted here while the screen
   * is on (researchStore.ts): the record opens with its Agent panel on the research conversation.
   */
  const researchRequest = useResearchDialog((s) => s.request);
  const researchDialog = researchRequest && (
    <ResearchDialog {...researchRequest} onClose={() => useResearchDialog.getState().close()} onStarted={(meta, agent) => startedWithAgent(meta, agent)} />
  );

  /** What New board… or Create a board… made (newArtifactStore.ts): opened, once the list has it (as startedWithAgent). */
  const openCreated = async (meta: ArtifactMeta) => {
    setDialog(null);
    setKind('all');
    setQuery('');
    if (meta.projectId && scope !== 'all' && scope !== meta.projectId) void setScope(meta.projectId);
    await reloadList();
    openViewer(meta.id);
  };
  /** New artifact: this screen's own (button, menu, a drop), or asked for by the Command bar with a kind (over an open Viewer too). */
  const newRequest = useNewArtifact((s) => s.request);
  const newArtifactDialog = (
    <NewArtifactDialog
      open={dialog === 'new' || newRequest !== null}
      onClose={() => {
        setDialog(null);
        setDropped(null);
        useNewArtifact.getState().close();
      }}
      projects={projects}
      defaultProjectId={newRequest ? newRequest.projectId : scope === 'all' ? undefined : scope}
      defaultKind={newRequest?.kind}
      defaultTitle={newRequest?.title}
      onCreated={(meta, agent) => {
        setDropped(null);
        useNewArtifact.getState().close();
        placeNew(meta);
        if (agent !== undefined) void startedWithAgent(meta, agent);
        else if (newRequest) void openCreated(meta);
        else created(meta);
      }}
      initialDrop={dropped}
    />
  );

  // Right-click menus (screen-artifacts.md › Folders › Context menus). Opening a card's selects it first.
  const cardMenu = useContextMenu<ArtifactMeta>({
    onOpen: (via, a) => {
      if (a) select(a.id);
      trackContextMenuOpened('artifacts_card', via);
    },
  });
  const folderMenu = useContextMenu<ArtifactFolder>({ onOpen: (via) => trackContextMenuOpened('artifacts_folder', via) });
  const gridMenu = useContextMenu({ onOpen: (via) => trackContextMenuOpened('artifacts_grid', via) });
  const askRename = (a: ArtifactMeta) => {
    select(a.id);
    setDialog('rename');
  };
  const askDelete = (a: ArtifactMeta) => {
    select(a.id);
    setDialog('delete');
  };
  /** Selecting several: the parent of the folder shown, when everything picked sits in it (not while searching). */
  const upFrom = !searching && folderId ? (folders.find((f) => f.id === folderId)?.parentId ?? null) : undefined;
  const [bulk, setBulk] = useState<{ kind: 'move' | 'delete'; keys: ItemKey[] } | null>(null);
  const moveSelectionUp = (keys: ItemKey[]) => {
    if (upFrom === undefined) return;
    moveTo(itemsOf(keys), upFrom ?? undefined, 'menu').catch((err: unknown) => toast(`Couldn't move ${keys.length} items: ${ipcErrorMessage(err)}`, 'error'));
  };
  /** A selected card's or tile's menu while several are selected: only what acts on them all. */
  const selectionItems = (): ContextMenuEntry[] => {
    const keys = chosen;
    return [
      { id: 'move-folder', label: 'Move to folder…', onSelect: () => setBulk({ kind: 'move', keys }) },
      ...(upFrom !== undefined ? [{ id: 'move-up', label: 'Move to parent folder', onSelect: () => moveSelectionUp(keys) }] : []),
      { id: 'sep-delete', separator: true },
      { id: 'delete', label: 'Delete…', danger: true, hint: touch ? undefined : 'Del', onSelect: () => setBulk({ kind: 'delete', keys }) },
    ];
  };
  /** True when `key` is one of several selected: its menu, its Delete key and its drag act on them all. */
  const inMulti = (key: ItemKey) => multi && chosenSet.has(key);
  const cardItems = (a: ArtifactMeta | undefined): ContextMenuEntry[] => {
    if (!a) return [];
    if (inMulti(artifactKey(a.id))) return selectionItems();
    const at = folderOfArtifact(a.id);
    return [
      { id: 'open', label: 'Open', onSelect: () => openViewer(a.id) },
      ...(handheld
        ? [
            {
              id: 'details',
              label: 'Details',
              onSelect: () => {
                select(a.id);
                setDetailsFor(a.id);
              },
            },
          ]
        : []),
      { id: 'give', label: 'Give to an agent…', onSelect: () => giveToAgent(a) },
      { id: 'sep-edit', separator: true },
      { id: 'rename', label: 'Rename…', hint: touch ? undefined : 'F2', onSelect: () => askRename(a) },
      { id: 'move-folder', label: 'Move to folder…', onSelect: () => setFolderDialog({ kind: 'move-artifact', id: a.id }) },
      ...(at
        ? [{ id: 'move-up', label: 'Move to parent folder', onSelect: () => void placeArtifact(a, folders.find((f) => f.id === at)?.parentId ?? null).catch(failed(a.title)) }]
        : []),
      ...moveMenuItems(a, Object.values(agents), () => {
        select(a.id);
        setDialog('move');
      }),
      { id: 'sep-copy', separator: true },
      { id: 'copy-id', label: 'Copy artifact id', onSelect: () => void copyText(a.id, 'the artifact id') },
      ...(searching
        ? [
            {
              id: 'show',
              label: 'Show in folder',
              onSelect: () => {
                setQuery('');
                navigate('artifacts', artifactGrid(a.id, at).params);
              },
            },
          ]
        : []),
      { id: 'sep-delete', separator: true },
      { id: 'delete', label: 'Delete…', danger: true, hint: touch ? undefined : 'Del', onSelect: () => askDelete(a) },
    ];
  };
  const folderItems = (f: ArtifactFolder | undefined): ContextMenuEntry[] =>
    f && inMulti(folderKey(f.id))
      ? selectionItems()
      : f
        ? [
            { id: 'open', label: 'Open', onSelect: () => goToFolder(f.id) },
            { id: 'new-inside', label: 'New folder inside', onSelect: () => void newFolder(f.id) },
            { id: 'rename', label: 'Rename', hint: touch ? undefined : 'F2', onSelect: () => setRenamingFolder(f.id) },
            { id: 'move-folder', label: 'Move to folder…', onSelect: () => setFolderDialog({ kind: 'move-folder', id: f.id }) },
            ...(f.parentId
              ? [{ id: 'move-up', label: 'Move to parent folder', onSelect: () => void moveFolder(f, folders.find((x) => x.id === f.parentId)?.parentId ?? null).catch(failed(f.name)) }]
              : []),
            { id: 'sep-delete', separator: true },
            { id: 'delete', label: 'Delete folder…', danger: true, hint: touch ? undefined : 'Del', onSelect: () => setFolderDialog({ kind: 'delete-folder', id: f.id }) },
          ]
        : [];
  const gridItems: ContextMenuEntry[] = [
    { id: 'new-artifact', label: 'New artifact…', onSelect: () => setDialog('new') },
    { id: 'new-folder', label: 'New folder', icon: 'folder-plus', onSelect: () => void newFolder() },
  ];
  /** A card's keys: F2 renames, Delete asks to delete, the Menu key and Shift+F10 open its menu. */
  const cardKey = (e: KeyboardEvent<HTMLButtonElement>, a: ArtifactMeta) => {
    if (e.key === 'F2' || e.key === 'Delete') {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Delete' && inMulti(artifactKey(a.id))) return setBulk({ kind: 'delete', keys: chosen });
      return e.key === 'F2' ? askRename(a) : askDelete(a);
    }
    if (isContextMenuKey(e)) {
      e.stopPropagation();
      cardMenu.bind(a).onKeyDown(e);
    }
  };
  /** Empty grid space only: a card, a tile or a control has its own menu (or the system's). */
  const onEmptySpace = (e: { target: EventTarget }) => !(e.target as Element).closest('button, input, select, textarea, a, [role="tab"]');
  const movingArtifact = folderDialog?.kind === 'move-artifact' ? (list ?? []).find((a) => a.id === folderDialog.id) : undefined;
  const dialogFolder = folderDialog && folderDialog.kind !== 'move-artifact' ? folders.find((f) => f.id === folderDialog.id) : undefined;

  /**
   * After a folder went with what is in it (ADR 0053 amendment 2026-12-15): the drafts and design edits of each deleted
   * artifact go (as Delete… does), a Viewer open on one closes, and the folder shown, when it was inside the deleted
   * tree, gives way to the deleted folder's parent. The ids deleted (from the placement shown, less what failed).
   */
  const afterFolderDelete = (f: ArtifactFolder, r: FolderDeleteResult): Set<string> => {
    const tree = subtreeOf(folders, f.id);
    const failed = new Set(r.failed.map((x) => x.id));
    const gone = new Set(Object.entries(placement).flatMap(([id, at]) => (tree.has(at) && !failed.has(id) ? [id] : [])));
    const drafts = useArtifactDrafts.getState();
    for (const id of gone) {
      drafts.clear(id);
      drafts.setDesign(id, null);
    }
    if (drafts.lastOpenId && gone.has(drafts.lastOpenId)) drafts.setLastOpen(null);
    const r0 = useRouter.getState().route;
    const at = r0.screen === 'artifacts' ? r0.params : {};
    // Only a folder that is gone: one that kept an artifact that failed stays where it is.
    const leaveFolder = r.failed.length === 0 && folderId !== undefined && tree.has(folderId);
    const closeIt = Boolean(at.artifactId && gone.has(at.artifactId));
    if (closeIt) setDetail(null);
    if (leaveFolder || closeIt) useRouter.getState().replace('artifacts', artifactGrid(closeIt ? undefined : at.artifactId, leaveFolder ? f.parentId : folderId).params);
    return gone;
  };
  /** "Deleted Clients and 3 artifacts", or an error toast naming each artifact that failed and why. */
  const folderDeleteToast = (f: ArtifactFolder, r: FolderDeleteResult) => {
    if (!r.failed.length) return toast(r.deletedArtifacts ? `Deleted ${f.name} and ${artifactCount(r.deletedArtifacts)}` : `Deleted ${f.name}`, 'success');
    const names = r.failed.map((x) => `${x.title} (${x.reason})`).join(', ');
    toast(`Deleted ${artifactCount(r.deletedArtifacts)} from ${f.name}, but couldn't delete ${names}. ${f.name} keeps ${r.failed.length === 1 ? 'it' : 'them'}.`, 'error', { duration: 15000 });
  };

  /**
   * Delete… for several (BulkDeleteDialog): artifacts one by one through `artifacts.delete`, skipping any an agent works
   * on (`moveBlocked`, as main refuses those), then each folder as its own menu does (with everything in it).
   */
  const deleteSelection = async (keys: ItemKey[]) => {
    const items = itemsOf(keys);
    const plan = deletePlan(items, (id) => (list ?? []).find((a) => a.id === id), (a) => moveBlocked(a, Object.values(agents)) !== undefined);
    const deleted: string[] = [];
    const gone = new Set<string>();
    const failures: string[] = [];
    for (const a of plan.artifacts) {
      try {
        await oide.invoke('artifacts.delete', { id: a.id });
        deleted.push(a.title);
        gone.add(a.id);
        useArtifactDrafts.getState().clear(a.id);
        useArtifactDrafts.getState().setDesign(a.id, null);
      } catch (err) {
        failures.push(`${a.title} (${ipcErrorMessage(err)})`);
      }
    }
    for (const id of plan.folders) {
      const f = folders.find((x) => x.id === id);
      if (!f) continue;
      try {
        const r = await oide.invoke('artifacts.folderDelete', { id });
        for (const x of afterFolderDelete(f, r)) gone.add(x);
        if (r.failed.length) failures.push(...r.failed.map((x) => `${x.title} in ${f.name} (${x.reason})`));
        else deleted.push(f.name);
      } catch (err) {
        failures.push(`${f.name} (${ipcErrorMessage(err)})`);
      }
    }
    if (plan.folders.length) {
      void reloadFolders();
      void reloadList();
    }
    setBulk(null);
    endSelecting();
    if (deleted.length || plan.skipped.length) toast(deleteResult(deleted, plan.skipped.map((a) => a.title)), plan.skipped.length ? 'warning' : 'success', plan.skipped.length ? { duration: 10000 } : undefined);
    if (failures.length) toast(`Couldn't delete ${failures.join(', ')}`, 'error');
    if (selectedId && gone.has(selectedId)) {
      setDetail(null);
      const next = visible.find((a) => !gone.has(a.id));
      useRouter.getState().replace('artifacts', artifactGrid(next?.id, folderId).params);
    }
  };
  /** Where all of `items` sit now (undefined: the root), or null when they sit in different folders (a search). */
  const commonParent = (items: DragItems): string | null | undefined => {
    const at = new Set([...items.artifacts.map(folderOfArtifact), ...items.folders.map((id) => folders.find((f) => f.id === id)?.parentId ?? undefined)]);
    return at.size === 1 ? [...at][0] : null;
  };
  const metaOf = (key: ItemKey) => (key.startsWith('a:') ? (list ?? []).find((a) => a.id === key.slice(2)) : undefined);
  const bulkItems = bulk ? itemsOf(bulk.keys) : null;
  const bulkDialogs =
    bulk &&
    bulkItems &&
    (bulk.kind === 'move' ? (
      <MoveToFolderDialog
        open
        name={`${bulk.keys.length} items`}
        folders={folders}
        current={commonParent(bulkItems)}
        moving={bulkItems.folders}
        onClose={() => setBulk(null)}
        onMove={async (to) => {
          await moveTo(bulkItems, to ?? undefined, 'menu');
          setBulk(null);
        }}
        onCreateFolder={createFolder}
      />
    ) : (
      <BulkDeleteDialog
        open
        items={bulk.keys.map((key) => {
          const meta = metaOf(key);
          const name = meta?.title ?? folders.find((f) => `f:${f.id}` === key)?.name ?? '';
          return { key, name, folder: key.startsWith('f:'), busy: Boolean(meta && moveBlocked(meta, Object.values(agents))), repo: meta?.location === 'repo' };
        })}
        onClose={() => setBulk(null)}
        onDelete={() => deleteSelection(bulk.keys)}
      />
    ));
  /** Ctrl/Cmd+A selects everything shown and Esc clears, while the keyboard is in the grid (not in a field). */
  const gridKey = (e: KeyboardEvent<HTMLElement>) => {
    if (isContextMenuKey(e)) return onEmptySpace(e) && gridMenu.bind().onKeyDown(e);
    if ((e.target as Element).closest('input, textarea, select, [contenteditable="true"]')) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      pick((s) => selectAll(s, order));
    } else if (e.key === 'Escape' && (selecting || selection.keys.length)) {
      e.preventDefault();
      e.stopPropagation();
      endSelecting();
    }
  };

  const { dragging, dropProps } = useFileDrop((r) => {
    if ('error' in r) return toast(r.error, 'error');
    setDropped(r);
    setDialog('new');
  }, dialog !== null || newRequest !== null);
  /** A card's or tile's drag: the whole selection when it is one of several selected. A finger's long press is the menu. */
  const dragOf = (key: ItemKey, title: string) => (inMulti(key) ? drag.source(itemsOf(chosen), `${chosen.length} items`) : drag.source(itemsOf([key]), title));
  /** A long press while selecting opens no menu: the bar has what can be done. */
  const noMenu = (e: MouseEvent<Element>) => {
    e.preventDefault();
    e.stopPropagation();
  };
  /** What lies over the right end of a card or tile: "…", or while selecting whether it is picked. */
  const corner = (key: ItemKey, name: string, open: (button: Element) => void, className: string) =>
    selecting ? (
      <PickMark on={chosenSet.has(key)} className={className} />
    ) : (
      handheld && <IconButton icon="more" iconSize={20} aria-label={`Actions for ${name}`} aria-haspopup="menu" className={cn('absolute min-w-11 min-h-11 text-ink-2', className)} onClick={(e) => open(e.currentTarget)} />
    );
  /** The bar under the grid: while selecting, and for several picked on a phone, where no pane is beside the grid. */
  const bar = selecting || (phone && multi);
  // The folder shown takes a drop too (a drag that opened it by hovering lands here); not while searching.
  const here = searching ? null : drag.target('here', folderId);
  const mainDrop = {
    onDragEnter: (e: DragEvent<HTMLElement>) => {
      here?.props.onDragEnter(e);
      dropProps.onDragEnter(e);
    },
    onDragOver: (e: DragEvent<HTMLElement>) => {
      here?.props.onDragOver(e);
      dropProps.onDragOver(e);
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      here?.props.onDragLeave(e);
      dropProps.onDragLeave();
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      here?.props.onDrop(e);
      dropProps.onDrop(e);
    },
  };
  const path = pathOf(folders, folderId);
  /** "Up to <parent>": only while dragging inside a folder. */
  const parent = folderId && drag.dragging && !searching ? (path.length > 1 ? path[path.length - 2]! : null) : undefined;
  const up = parent === undefined ? null : drag.target('up', parent?.id);

  if (opened && shown && shown.meta.kind === 'board' && shown.meta.version > 0) {
    return (
      <>
        <BoardViewer
          key={`${shown.meta.id}:${openOnCard ?? ''}`}
          detail={shown}
          initialCardId={openOnCard}
          projectName={shown.meta.projectId ? projectName(shown.meta.projectId) : ''}
          onClose={closeViewer}
          onSaved={(meta, content) => setDetail((d) => (d && d.meta.id === meta.id ? withSaved(d, meta, content) : d))}
          onRename={() => setDialog('rename')}
          onMove={() => setDialog('move')}
          onDelete={() => setDialog('delete')}
          onResearchStarted={(meta, agent) => startedWithAgent(meta, agent)}
        />
        {actionDialogs}
        {researchDialog}
        {newRequest && newArtifactDialog}
      </>
    );
  }

  if (opened && shown) {
    return (
      <>
        <Viewer
          key={shown.meta.id}
          detail={shown}
          projectName={shown.meta.projectId ? projectName(shown.meta.projectId) : ''}
          initialMode={opened.mode}
          compare={opened.compare}
          onClose={closeViewer}
          onSaved={(meta, content) => setDetail((d) => (d && d.meta.id === meta.id ? withSaved(d, meta, content) : d))}
          onMeta={applyMeta}
          onReplaced={(meta) => {
            closeViewer();
            created(meta);
          }}
          onDesignStarted={(meta, agent) => void startedWithAgent(meta, agent)}
          onRename={() => setDialog('rename')}
          onMove={() => setDialog('move')}
          onDelete={() => setDialog('delete')}
        />
        {actionDialogs}
        {researchDialog}
        {newRequest && newArtifactDialog}
      </>
    );
  }

  // In the header; a phone's has no room for it.
  const search = (
    <label className="flex items-center gap-1.5 h-7 phone:w-full touch:h-11 box-border px-2.5 rounded-md border border-line-3 bg-card text-ink-3 focus-within:border-accent">
      <Icon name="search" size={14} />
      <span className="sr-only">Search artifacts</span>
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={phone ? 'Search' : 'Search artifacts'} className="w-[180px] phone:w-full touch:h-11 touch:-my-px min-w-0 bg-transparent border-0 outline-none text-ink text-[12.5px] placeholder:text-ink-3" />
    </label>
  );

  const newButton = (
    <Button size={32} variant="primary" className="rounded-md px-3.5 phone:px-3 phone:shrink-0" onClick={() => setDialog('new')}>
      + New {phone ? <span className="sr-only">artifact</span> : 'artifact'}
    </Button>
  );

  // Beside the kinds; on a phone behind the Filter button.
  const filters = (
    <>
      <label htmlFor="aproj" className="phone:sr-only text-[12px] text-ink-3">
        Project
      </label>
      <select
        id="aproj"
        value={scope}
        onChange={(e) => void setScope(e.target.value)}
        className="h-[30px] touch:h-11 phone:grow phone:basis-0 phone:min-w-0 px-2 rounded-md border border-line-3 bg-card text-ink text-[12.5px] outline-none focus:border-accent"
      >
        <option value="all">All projects</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <label htmlFor="asort" className="phone:sr-only text-[12px] text-ink-3">
        Sort
      </label>
      <select
        id="asort"
        value={sort}
        onChange={(e) => isArtifactSort(e.target.value) && useArtifactsView.getState().setSort(e.target.value)}
        className="h-[30px] touch:h-11 phone:grow phone:basis-0 phone:min-w-0 px-2 rounded-md border border-line-3 bg-card text-ink text-[12.5px] outline-none focus:border-accent"
      >
        {ARTIFACT_SORTS.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </>
  );
  const research = () => openResearch({ source: 'artifacts', projectId: scope === 'all' ? undefined : scope, folderId: searching ? undefined : folderId });
  const toggleSelecting = () => {
    pick(clear);
    setSelecting(!selecting);
  };
  const canSelect = selecting || order.length > 0;
  /** A phone's row over the kinds: search, Filter, New and "…". It keeps what a wide window has in its toolbar. */
  const phoneRow = (
    <>
      <div className="w-full flex items-center gap-2">
        <div className="flex-1 min-w-0">{search}</div>
        <IconButton
          icon="filter"
          size={32}
          variant="outline"
          iconSize={18}
          // Closed, it still says that artifacts of other projects are left out.
          aria-label={scope === 'all' ? 'Filter' : `Filter, on: ${projectName(scope)}`}
          aria-expanded={filtering}
          aria-controls="artifact-filters"
          className={cn(filtering && 'bg-selected!', scope !== 'all' && 'border-accent! text-accent!')}
          onClick={() => setFiltering(!filtering)}
        />
        {newButton}
        <Menu
          label="More actions"
          align="end"
          trigger={<Icon name="more" size={18} />}
          triggerClassName="rounded-md px-0 justify-center text-ink-2"
          items={[
            { id: 'new-folder', label: 'New folder', icon: 'folder-plus', onSelect: () => void newFolder() },
            { id: 'research', label: 'Research…', icon: 'research', onSelect: research },
            ...(canSelect ? [{ id: 'select', label: selecting ? 'Stop selecting' : 'Select', icon: 'check' as const, onSelect: toggleSelecting }] : []),
          ]}
        />
      </div>
      {filtering && (
        <div id="artifact-filters" role="group" aria-label="Filter" className="w-full flex items-center gap-2">
          {filters}
        </div>
      )}
    </>
  );

  return (
    <>
      {!phone && <HeaderSlot name="actions">{search}</HeaderSlot>}
      <main
        {...mainDrop}
        onContextMenu={(e) => onEmptySpace(e) && gridMenu.bind().onContextMenu(e)}
        onKeyDown={gridKey}
        onClick={(e) => onEmptySpace(e) && !selecting && !e.ctrlKey && !e.metaKey && !e.shiftKey && pick(clear)}
        data-drop-over={here?.over ? 'true' : undefined}
        className={cn('relative flex-1 overflow-auto flex flex-col gap-4 phone:gap-3 px-5 phone:px-3 pt-[18px] phone:pt-3 box-border', bar ? 'pb-0' : 'pb-[18px]', MAIN_MIN_CLASS, dragging && 'outline-2 outline-dashed outline-accent -outline-offset-4', here?.over && 'outline-2 outline-accent -outline-offset-4')}
      >
        {dragging && (
          <div aria-hidden="true" className="absolute inset-4 z-10 rounded-xl bg-ground/80 flex items-center justify-center text-[13px] text-ink pointer-events-none">
            Drop files to make an artifact of them, or screenshots to start a design
          </div>
        )}
        <div className="flex items-center gap-3 phone:gap-2 flex-wrap">
          {/* A phone's top bar already says Artifacts. */}
          <h1 className="m-0 phone:sr-only text-[18px] font-semibold">Artifacts</h1>
          {touch && !phone && canSelect && (
            <Button size={32} icon="check" className={cn('rounded-md', selecting && 'bg-selected')} aria-pressed={selecting} onClick={toggleSelecting}>
              Select
            </Button>
          )}
          {phone && phoneRow}
          <KindTabs value={kind} counts={tabCounts} onChange={setKind} />
          {!phone && (
            <>
              <div className="flex-1" />
              {filters}
              <Button size={32} icon="folder-plus" className="rounded-md px-3" onClick={() => void newFolder()}>
                New folder
              </Button>
              <Button size={32} icon="research" className="rounded-md px-3" onClick={research}>
                Research…
              </Button>
              {newButton}
            </>
          )}
        </div>
        {(folderId || searching || folders.length > 0) && (
          <FolderBreadcrumb path={path} searching={searching} onGo={goToFolder} dropFor={(id) => drag.target(`crumb:${id ?? ''}`, id, true)} menuFor={(f) => folderMenu.bind(f)} />
        )}
        {up && (
          <div
            {...up.props}
            data-drop="up"
            className={cn('flex items-center gap-2 h-10 px-3 rounded-xl border border-dashed text-[12.5px] box-border', up.over ? cn(DROP_OVER, 'border-accent text-ink bg-selected') : 'border-line-3 text-ink-2')}
          >
            <Icon name="arrow-up" size={14} />
            Up to {parent ? parent.name : 'Artifacts'}
          </div>
        )}

        {list === null ? (
          <div className="flex-1 flex items-center justify-center">
            <Spinner />
          </div>
        ) : listError && !loaded ? (
          // A failed first load is not an empty library: say so, and offer a retry.
          <EmptyState
            icon="artifacts"
            role="alert"
            title="Couldn't load your artifacts"
            description={listError}
            action={
              <Button size={32} onClick={() => void reloadList()}>
                Try again
              </Button>
            }
            className="flex-1"
          />
        ) : visible.length === 0 && subfolders.length === 0 ? (
          folderId && !searching && artifactsIn(folderId, list, placement, folders).length === 0 ? (
            <EmptyState icon="folder" title="This folder is empty." description={touch ? 'Move artifacts here from their menu, or create one.' : 'Drag artifacts here or create one.'} className="flex-1" />
          ) : (
            <EmptyState
              icon="artifacts"
              title={list.length ? 'No artifacts match' : 'No artifacts yet'}
              description={list.length ? 'Try another type, project or search.' : 'Start a design, doc, whiteboard or kanban board from a claude.ai or Figma link, from files, or blank. Agents read and write them through oIDE.'}
              className="flex-1"
            />
          )
        ) : (
          <div id="artifact-grid" role="tabpanel" aria-label="Artifacts" aria-multiselectable="true" className="flex flex-col gap-3">
            {subfolders.length > 0 && (
              <div role="group" aria-label="Folders" className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
                {subfolders.map((f) => (
                  <div key={f.id} className="relative grid grid-cols-[minmax(0,1fr)]">
                    <FolderTile
                      folder={f}
                      count={countIn(f.id, placement, matching, folders)}
                      selected={chosenSet.has(folderKey(f.id))}
                      renaming={renamingFolder === f.id}
                      // A right-click or the Menu key on one of several selected keeps them; on another, it alone.
                      onSelect={(e) => (e ? clickItem(folderKey(f.id), e) : inMulti(folderKey(f.id)) || selecting || pick((s) => selectOnly(s, folderKey(f.id))))}
                      onOpen={() => goToFolder(f.id)}
                      onRename={(name) => renameFolder(f.id, name)}
                      onCancelRename={() => setRenamingFolder(null)}
                      menu={selecting ? { ...folderMenu.bind(f), onContextMenu: noMenu } : folderMenu.bind(f)}
                      onRenameKey={() => setRenamingFolder(f.id)}
                      onDeleteKey={() => (inMulti(folderKey(f.id)) ? setBulk({ kind: 'delete', keys: chosen }) : setFolderDialog({ kind: 'delete-folder', id: f.id }))}
                      drag={touch || selecting ? undefined : dragOf(folderKey(f.id), f.name)}
                      roomRight={handheld}
                      selecting={selecting}
                      drop={drag.target(`folder:${f.id}`, f.id, true)}
                    />
                    {renamingFolder !== f.id && corner(folderKey(f.id), `the folder ${f.name}`, (b) => folderMenu.openFrom(b, f), 'right-0.5 inset-y-0 my-auto')}
                  </div>
                ))}
              </div>
            )}
            {visible.length > 0 && (
              <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(220px,1fr))]">
                {visible.map((a) => {
                  const line = usageLine(uses[a.id], agents);
                  const sel = chosenSet.has(artifactKey(a.id));
                  // A search result says which folder it is in.
                  const where = searching ? folderLabel(folders, placement[a.id]) : '';
                  return (
                    <div key={a.id} className="relative grid grid-cols-[minmax(0,1fr)]">
                      <button
                        type="button"
                        aria-pressed={sel}
                        aria-selected={sel}
                        onClick={(e) => clickItem(artifactKey(a.id), e)}
                        onDoubleClick={() => selecting || openCard(a.id)}
                        onContextMenu={(e) => {
                          if (selecting) return noMenu(e);
                          e.stopPropagation();
                          cardMenu.bind(a).onContextMenu(e);
                        }}
                        onKeyDown={(e) => cardKey(e, a)}
                        {...(searching || touch || selecting ? {} : dragOf(artifactKey(a.id), a.title))}
                        className={cn('flex flex-col p-0 rounded-xl border overflow-hidden text-left text-ink', sel ? 'border-accent bg-selected' : 'border-line-2 bg-card hover:border-line-hover')}
                      >
                        <ArtifactThumbnail meta={a} placeholder={<KindThumb kind={a.kind} />} className="h-[120px] w-full bg-raised box-border" />
                        <div className={cn('flex flex-col gap-[3px] px-3 py-2.5 w-full box-border', handheld && 'pr-12')}>
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold truncate" title={a.title}>{a.title}</span>
                            {marks.has(a.id) && <AgentMark mark={marks.get(a.id)!} />}
                            {hasDraft.has(a.id) && <Badge tone="warn">Unsaved</Badge>}
                          </span>
                          <span className="text-[12px] text-ink-3">
                            <ArtifactKindBadge meta={a} /> · {placeLabel(a, a.projectId ? projectName(a.projectId) : '')}
                            {where && (
                              <>
                                {' · '}
                                <span className="text-ink-2" title={`In ${where}`}>
                                  {where}
                                </span>
                              </>
                            )}
                          </span>
                          {retrievalLine(a) ? (
                            <RetrievalCardLine meta={a} />
                          ) : a.brokenImport ? (
                            <BrokenImportBadge />
                          ) : (
                            <span className={cn('text-[11.5px]', line.live ? 'text-ok' : 'text-ink-3')}>{line.text}</span>
                          )}
                        </div>
                      </button>
                      {corner(artifactKey(a.id), a.title, (b) => cardMenu.openFrom(b, a), 'right-0.5 top-[122px]')}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {bar && (
          <SelectionBar
            summary={selectionSummary(itemsOf(chosen))}
            none={chosen.length === 0}
            canMoveUp={upFrom !== undefined}
            onMove={() => setBulk({ kind: 'move', keys: chosen })}
            onMoveUp={() => moveSelectionUp(chosen)}
            onDelete={() => setBulk({ kind: 'delete', keys: chosen })}
            onDone={endSelecting}
          />
        )}
      </main>

      {multi && !bar ? (
        <SelectionPane
          summary={selectionSummary(itemsOf(chosen))}
          canMoveUp={upFrom !== undefined}
          onMove={() => setBulk({ kind: 'move', keys: chosen })}
          onMoveUp={() => moveSelectionUp(chosen)}
          onDelete={() => setBulk({ kind: 'delete', keys: chosen })}
          onClear={() => pick(clear)}
        />
      ) : selecting ? null : (
        <DetailPane
          key={selectedId ?? 'none'}
          detail={shown}
          selected={Boolean(selectedId)}
          sheet={{ open: detailsFor !== null && detailsFor === selectedId, onClose: () => setDetailsFor(null), title: 'Details' }}
          projectName={projectName}
          agentTitle={(id) => agents[id]?.title}
          agentStatus={(id) => agents[id]?.status}
          onOpen={(o) => selectedId && openViewer(selectedId, o)}
          onRestored={(d) => setDetail(d)}
          onMeta={applyMeta}
          onReplaced={created}
          onRename={() => setDialog('rename')}
          onDelete={() => setDialog('delete')}
          artifactTitle={(id) => list?.find((x) => x.id === id)?.title}
          onOpenArtifact={(id) => {
            // Opened in its own folder, as Show in folder would.
            setOpenAs(null);
            navigate('artifacts', { artifactId: id, open: true, ...(placement[id] ? { folderId: placement[id] } : {}) });
          }}
        />
      )}
      {actionDialogs}
      {researchDialog}
      {cardMenu.menu(cardItems, (a) => (a && inMulti(artifactKey(a.id)) ? `Actions for ${chosen.length} items` : `Actions for ${a?.title ?? 'artifact'}`))}
      {folderMenu.menu(folderItems, (f) => (f && inMulti(folderKey(f.id)) ? `Actions for ${chosen.length} items` : `Actions for the folder ${f?.name ?? ''}`))}
      {bulkDialogs}
      {gridMenu.menu(gridItems, 'Artifacts')}
      {movingArtifact && (
        <MoveToFolderDialog
          open
          name={movingArtifact.title}
          folders={folders}
          current={folderOfArtifact(movingArtifact.id)}
          onClose={() => setFolderDialog(null)}
          onMove={async (to) => {
            await placeArtifact(movingArtifact, to);
            setFolderDialog(null);
          }}
          onCreateFolder={createFolder}
        />
      )}
      {folderDialog?.kind === 'move-folder' && dialogFolder && (
        <MoveToFolderDialog
          open
          name={dialogFolder.name}
          folders={folders}
          current={dialogFolder.parentId}
          moving={dialogFolder.id}
          onClose={() => setFolderDialog(null)}
          onMove={async (to) => {
            await moveFolder(dialogFolder, to);
            setFolderDialog(null);
          }}
          onCreateFolder={createFolder}
        />
      )}
      {folderDialog?.kind === 'delete-folder' && dialogFolder && (
        <DeleteFolderDialog
          open
          folder={dialogFolder}
          onClose={() => setFolderDialog(null)}
          onDeleted={(r) => {
            setFolderDialog(null);
            pick(clear);
            afterFolderDelete(dialogFolder, r);
            void reloadFolders();
            void reloadList();
            folderDeleteToast(dialogFolder, r);
          }}
        />
      )}
      {newArtifactDialog}
    </>
  );
}

/** Give to an agent: Spawn with the artifact attached as context (the detail pane's button and a card's menu). */
function giveToAgent(meta: ArtifactMeta) {
  navigate('spawn', { projectId: meta.projectId, context: [{ kind: 'artifact', id: meta.id, title: meta.title }] });
}

/** Detail after one of our own saves (until the artifacts.changed reload brings the real versions list). */
function withSaved(d: Detail, meta: ArtifactMeta, content: string): Detail {
  const versions = d.versions.some((v) => v.version === meta.version) ? d.versions : [{ version: meta.version, ts: meta.updatedAt, author: 'user', note: 'Edited by you' }, ...d.versions];
  return { ...d, meta, content, versions };
}

const AGENT_MARK: Record<ArtifactAgentMark, { label: string; color: string }> = {
  'needs-you': { label: 'Agent needs you', color: 'var(--color-warn)' },
  working: { label: 'Agent working', color: 'var(--color-ok)' },
};

/** The dot on a card whose agent works or waits for a permission or an answer. */
function AgentMark({ mark }: { mark: ArtifactAgentMark }) {
  const { label, color } = AGENT_MARK[mark];
  return (
    <span role="img" aria-label={label} title={label} data-mark={mark} className="inline-flex items-center shrink-0 h-3">
      <StatusDot color={color} size={7} />
    </span>
  );
}

function KindTabs({ value, counts, onChange }: { value: KindTab; counts: Record<KindTab, number>; onChange: (k: KindTab) => void }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const i = KIND_TABS.findIndex((t) => t.id === value);
    const n = (i + (e.key === 'ArrowRight' ? 1 : KIND_TABS.length - 1)) % KIND_TABS.length;
    onChange(KIND_TABS[n]!.id);
    refs.current[n]?.focus();
  };
  return (
    <div role="tablist" aria-label="Type" className="flex gap-1.5 flex-wrap phone:flex-nowrap phone:w-full phone:overflow-x-auto phone:[scrollbar-width:none]" onKeyDown={onKeyDown}>
      {KIND_TABS.map((t, i) => {
        const on = t.id === value;
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls="artifact-grid"
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={cn('h-7 touch:h-11 phone:shrink-0 px-3 rounded-[14px] touch:rounded-[22px] border text-[12px]', on ? 'border-line-3 bg-selected text-ink' : 'border-line-2 bg-transparent text-ink-2 hover:bg-raised')}
          >
            {t.label} <span className={on ? 'text-ink-2' : 'text-ink-3'}>{counts[t.id]}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Whether a card or tile is picked while Select is on. Its button says so with `aria-pressed`. */
function PickMark({ on, className }: { on: boolean; className: string }) {
  return (
    <span aria-hidden="true" className={cn('absolute w-11 h-11 flex items-center justify-center pointer-events-none', className)}>
      <span className={cn('w-[22px] h-[22px] rounded-full border box-border flex items-center justify-center', on ? 'bg-accent border-accent text-on-accent' : 'border-line-hover bg-card')}>{on && <Icon name="check" size={14} />}</span>
    </span>
  );
}

/** Select on touch and on a phone: how much is picked, what can be done with it, and Done. It stays at the bottom of the screen. */
function SelectionBar({ summary, none, canMoveUp, onMove, onMoveUp, onDelete, onDone }: { summary: string; none: boolean; canMoveUp: boolean; onMove: () => void; onMoveUp: () => void; onDelete: () => void; onDone: () => void }) {
  const bar = useRef<HTMLDivElement>(null);
  // Toasts sit at the lower left (components/frame/Toasts.tsx): above the bar, not on its buttons.
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement.style;
    const stop = onResize([el], () => root.setProperty('--toast-lift', `${el.offsetHeight}px`));
    return () => {
      stop();
      root.removeProperty('--toast-lift');
    };
  }, []);
  return (
    <div ref={bar} role="group" aria-label="Selection" className="sticky bottom-0 z-10 mt-auto -mx-5 phone:-mx-3 px-5 phone:px-3 py-2 flex flex-col gap-2 border-t border-line-3 bg-panel">
      <div className="flex items-center gap-2">
        <span role="status" className="flex-1 min-w-0 text-[13px] font-semibold">
          {none ? 'Tap what you want to select.' : summary}
        </span>
        <Button size={32} variant="primary" className="rounded-md" onClick={onDone}>
          Done
        </Button>
      </div>
      <div className="flex gap-2 flex-wrap">
        <Button size={32} icon="folder" className="rounded-md phone:grow" disabled={none} onClick={onMove}>
          Move to folder…
        </Button>
        {canMoveUp && (
          <Button size={32} icon="arrow-up" className="rounded-md phone:grow" disabled={none} onClick={onMoveUp}>
            Move to parent folder
          </Button>
        )}
        <Button size={32} variant="danger" icon="trash" className="rounded-md phone:grow" disabled={none} onClick={onDelete}>
          Delete…
        </Button>
      </div>
    </div>
  );
}

/** The detail pane while several are selected: what is selected, and what can be done to them all. */
function SelectionPane({ summary, canMoveUp, onMove, onMoveUp, onDelete, onClear }: { summary: string; canMoveUp: boolean; onMove: () => void; onMoveUp: () => void; onDelete: () => void; onClear: () => void }) {
  return (
    <ResizableAside panel={PANELS.artifactsDetails} aria-label="Selection" className="flex flex-col gap-3.5 px-4 py-[18px] bg-panel border-l border-line box-border">
      <h2 className="m-0 text-[16px] font-semibold" aria-live="polite">
        {summary}
      </h2>
      <div className="flex flex-col items-start gap-2">
        <Button size={32} icon="folder" className="rounded-md" onClick={onMove}>
          Move to folder…
        </Button>
        {canMoveUp && (
          <Button size={32} icon="arrow-up" className="rounded-md" onClick={onMoveUp}>
            Move to parent folder
          </Button>
        )}
        <Button size={32} variant="danger" icon="trash" className="rounded-md" onClick={onDelete}>
          Delete…
        </Button>
        <Button size={32} variant="ghost" className="rounded-md" onClick={onClear}>
          Clear selection
        </Button>
      </div>
      <span className="text-[12px] text-ink-3">Ctrl-click or Shift-click to change the selection, Esc to clear it.</span>
    </ResizableAside>
  );
}

interface DetailPaneProps {
  detail: Detail | null;
  selected: boolean;
  projectName: (id: string | undefined) => string;
  agentTitle: (id: string) => string | undefined;
  agentStatus: (id: string) => Parameters<typeof agentStatusMeta>[0] | undefined;
  onOpen: (o?: OpenAs) => void;
  onRestored: (d: Detail) => void;
  onMeta: (meta: ArtifactMeta) => void;
  onReplaced: (meta: ArtifactMeta) => void;
  onRename: () => void;
  onDelete: () => void;
  /** Another artifact's title, while it exists (a research record's Started from). */
  artifactTitle: (id: string) => string | undefined;
  /** Open another artifact (a research record's Started from). */
  onOpenArtifact: (id: string) => void;
}

/** The detail pane, on a phone a sheet. One aside while loading and after, so the sheet stays open when the detail arrives. */
function DetailPane({ detail, selected, sheet, ...rest }: DetailPaneProps & { sheet: PanelSheet }) {
  const base = 'px-4 py-[18px] bg-panel border-l border-line box-border';
  return (
    <ResizableAside
      panel={PANELS.artifactsDetails}
      aria-label="Artifact details"
      sheet={sheet}
      className={cn('flex flex-col', base, detail ? 'min-h-0 overflow-auto gap-3.5' : 'items-center justify-center gap-3 text-[12.5px] text-ink-3')}
    >
      {detail ? <DetailContent detail={detail} {...rest} /> : selected ? <Spinner /> : 'Select an artifact to see it here.'}
    </ResizableAside>
  );
}

function DetailContent({ detail, projectName, agentTitle, agentStatus, onOpen, onRestored, onMeta, onReplaced, onRename, onDelete, artifactTitle, onOpenArtifact }: Omit<DetailPaneProps, 'detail' | 'selected'> & { detail: Detail }) {
  const [viewing, setViewing] = useState<{ version: number; content: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const giveRef = useRef<HTMLAnchorElement>(null);
  const historyRef = useRef<HTMLUListElement>(null);
  const { meta, versions } = detail;
  const retrieval = useRetrieval(meta, onMeta);
  const planBuild = usePlanBuild(meta);
  const handoff = useResearchHandoff(meta);
  // The artifact the research was started on, while it exists.
  const fromId = meta.research?.from;
  const fromTitle = fromId ? artifactTitle(fromId) : undefined;
  const researchFrom = fromId && fromTitle !== undefined ? { id: fromId, title: fromTitle } : undefined;

  const users = agentsUsing(detail.uses);
  // Open in claude.ai or Open in Figma (ADR 0047), for a link main lets the system browser open.
  const opener = openLinkOf(meta.importedFrom);
  const origin = meta.importedFrom ? (opener ? `from ${opener.label}` : 'imported') : meta.location === 'repo' ? 'in the repo' : 'personal';
  const state = activeRetrieval(meta);
  const noFiles = meta.version === 0;
  // Update: a linked artifact with files, when no retrieval is running or waiting for a Retry.
  const canUpdate = canUpdateFromLink(meta) && !meta.brokenImport && !noFiles && !state;
  const retrievedAt = meta.retrieval?.retrievedAt;

  const viewVersion = async (v: ArtifactVersion) => {
    if (v.version === meta.version) return setViewing(null);
    try {
      const { content } = await oide.invoke('artifacts.readVersion', { id: meta.id, version: v.version });
      setViewing({ version: v.version, content });
    } catch (err) {
      toast(`Couldn't open v${v.version}: ${ipcErrorMessage(err)}`, 'error');
    }
  };

  const restore = async () => {
    if (!viewing) return;
    setBusy(true);
    try {
      // The whole snapshot comes back (every file, and its entry), not only the entry's text.
      const next = await oide.invoke('artifacts.restore', { id: meta.id, version: viewing.version, baseVersion: meta.version });
      toast(`Restored v${viewing.version} as v${next.version}`, 'success');
      trackArtifactVersionRestored('grid', meta.kind);
      onRestored({ ...detail, meta: next, content: viewing.content });
      setViewing(null);
    } catch (err) {
      toast(`Couldn't restore: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {meta.brokenImport ? (
        <FixImportPanel meta={meta} actions={retrieval} onReplaced={onReplaced} onDelete={onDelete} />
      ) : noFiles ? (
        meta.retrieval ? (
          <RetrievalStatus meta={meta} actions={retrieval} onDelete={onDelete} />
        ) : (
          <div className="h-[120px] shrink-0 rounded-xl bg-raised border border-line-2 flex items-center justify-center text-[12.5px] text-ink-3">No files yet.</div>
        )
      ) : (
        <div className="h-[190px] shrink-0 rounded-xl bg-raised border border-line-2 overflow-hidden box-border">
          <ArtifactPreview
            artifactId={meta.id}
            title={viewing ? `${meta.title} v${viewing.version}` : meta.title}
            kind={meta.kind}
            content={viewing?.content ?? detail.content}
            {...(viewing ? { pastVersion: viewing.version } : {})}
            compact
            version={meta.version}
          />
        </div>
      )}
      {viewing && (
        <div role="status" className="flex items-center gap-2 flex-wrap px-2.5 py-2 rounded-md border border-review-line bg-review-bg text-[12px] text-ink-2">
          <span className="flex-1">Viewing v{viewing.version} (current is v{meta.version})</span>
          <Button size={28} onClick={() => onOpen({ mode: 'compare', compare: { from: viewing.version, to: meta.version } })}>
            Compare
          </Button>
          <Button size={28} onClick={() => void restore()} disabled={busy}>
            Restore
          </Button>
          <Button size={28} variant="ghost" onClick={() => setViewing(null)}>
            Back to latest
          </Button>
        </div>
      )}
      <div className="flex items-start gap-1">
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          <h2 className="m-0 text-[16px] font-semibold break-words">{meta.title}</h2>
          <span className="text-[12px] text-ink-3">
            {kindLabelOf(meta)} · {projectName(meta.projectId)} · {origin}
          </span>
        </div>
        <Button size={28} variant="ghost" aria-label={`Rename ${meta.title}`} onClick={onRename}>
          Rename
        </Button>
        <IconButton icon="trash" aria-label={`Delete ${meta.title}`} title="Delete" onClick={onDelete} />
      </div>
      {isResearch(meta) && <ResearchQuestion research={meta.research} from={researchFrom} onOpenFrom={onOpenArtifact} />}
      <div className="flex gap-2 flex-wrap">
        <Button size={32} variant="primary" className="rounded-md" onClick={() => onOpen()}>
          Open
        </Button>
        <LinkButton
          ref={giveRef}
          href="#spawn"
          size={32}
          className="rounded-md"
          onClick={(e) => {
            e.preventDefault();
            giveToAgent(meta);
          }}
        >
          Give to an agent
        </LinkButton>
        <OnceTip id="artifacts.give-to-agent" anchorRef={giveRef} when={!meta.brokenImport && !noFiles} placement="bottom" title="Put it to work">
          Give to an agent opens Spawn with this artifact attached as context: build the design, follow the doc, work
          through the board.
        </OnceTip>
        {canUpdate && (
          <Button
            size={32}
            className="rounded-md"
            icon="refresh"
            aria-label={`Update from ${opener?.label ?? 'claude.ai'}`}
            title={`Update from ${opener?.label ?? 'claude.ai'}: an agent retrieves the latest version`}
            onClick={() => void retrieval.refresh()}
            disabled={retrieval.busy !== null}
          >
            {retrieval.busy === 'refresh' ? 'Starting…' : 'Update'}
          </Button>
        )}
        {opener && (
          <Button size={32} className="rounded-md" icon="external-link" onClick={() => void oide.invoke('shell.openExternal', { url: opener.url }).catch((err) => toast(ipcErrorMessage(err), 'error'))}>
            Open in {opener.label}
          </Button>
        )}
      </div>
      {!noFiles && !meta.brokenImport && <PlanBuildSection plan={planBuild} />}
      {!noFiles && !meta.brokenImport && <ResearchHandoffSection handoff={handoff} />}
      {meta.importedFrom && !noFiles && !meta.brokenImport && (
        <span className="text-[11.5px] text-ink-3 -mt-1.5">
          {retrievedAt ? `Retrieved ${relativeTime(retrievedAt)}. ` : ''}
          {canUpdateFromLink(meta) ? 'Not synced: Update gets the latest version.' : `A copy, not synced. Changes on ${opener?.label ?? 'claude.ai'} don't show up here.`}
        </span>
      )}
      {!noFiles && !meta.brokenImport && <RetrievalStatus meta={meta} actions={retrieval} onDelete={onDelete} />}
      {!state && !meta.brokenImport && retrieval.askProject && <ProjectPrompt actions={retrieval} label="Update" />}
      {!state && !meta.brokenImport && retrieval.error && (
        <span role="alert" className="text-[12px] text-bad -mt-1.5">
          {retrieval.error}
        </span>
      )}

      <DesignCardsSection meta={meta} />

      <section aria-labelledby="art-users" className="flex flex-col gap-2">
        <h3 id="art-users" className="m-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
          Agents using it
        </h3>
        {users.length === 0 ? (
          <span className="text-[12.5px] text-ink-3">No agent has read or written it yet.</span>
        ) : (
          users.map((u) => {
            const status = agentStatus(u.agentId);
            const color = status ? agentStatusMeta(status).color : '#6B7584';
            return (
              <a
                key={u.agentId}
                href={`#focus/${u.agentId}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate('focus', { agentId: u.agentId });
                }}
                className="flex items-center gap-2 touch:min-h-11 px-2.5 py-2 rounded-md bg-card border border-line-2 text-ink no-underline hover:border-line-hover hover:text-ink"
              >
                <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: color }} aria-hidden="true" />
                <span className="flex-1 truncate">{agentTitle(u.agentId) ?? u.agentId}</span>
                <span className="text-[11.5px] text-ink-3">{u.op}</span>
              </a>
            );
          })
        )}
      </section>

      <section aria-labelledby="art-history" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 id="art-history" className="m-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
            History
          </h3>
          {versions.length > 1 && (
            <button
              type="button"
              onClick={() => onOpen({ mode: 'compare', compare: { from: viewing?.version ?? meta.version - 1, to: meta.version } })}
              className="touch:min-h-11 bg-transparent border-0 p-0 text-[12px] text-link hover:text-link-hover"
            >
              Compare versions
            </button>
          )}
        </div>
        {versions.length === 0 && <span className="text-[12.5px] text-ink-3">No versions yet.</span>}
        <ul ref={historyRef} className="m-0 p-0 list-none flex flex-col gap-1">
          {versions.map((v) => {
            const current = v.version === meta.version;
            const on = viewing ? viewing.version === v.version : current;
            return (
              <li key={v.version}>
                <button
                  type="button"
                  onClick={() => void viewVersion(v)}
                  aria-current={on ? 'true' : undefined}
                  title={current ? 'Current version' : `View v${v.version}`}
                  className={cn('w-full touch:min-h-11 text-left bg-transparent border-0 px-0 py-0.5 text-[12.5px] hover:text-ink', on ? 'text-ink font-medium' : 'text-ink-2')}
                >
                  {versionLabel(v, agentTitle)}
                </button>
              </li>
            );
          })}
        </ul>
        <OnceTip id="artifacts.history" byTouch="Every save, yours or an agent's, is a new version. Tap one to view it, then compare it with the latest or restore it." anchorRef={historyRef} when={versions.length > 1} placement="left" closeOnAnchorClick={false} title="Nothing is lost">
          Every save, yours or an agent's, is a new version. Click one to view it, then compare it with the latest or
          restore it.
        </OnceTip>
      </section>
    </>
  );
}
