import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon, IconButton, Menu, SectionLabel, Spinner, isContextMenuKey, isPhone, useContextMenu, type MenuItem } from '@oide/ui';
import type { Project, ProjectScript, WorktreeInfo } from '@oide/protocol';
import { shortBranch } from '../SourceControl/model';
import { DRAFT_KEY, ancestorDirs, tabId, useFiles, visibleRows, type TreeRow } from './filesStore';
import { DeleteDialog, DiscardDialog, NameInput, useTreeActions } from './TreeActions';
import { STATUS_LABEL, STATUS_LETTER, STATUS_TEXT, useChanges, useCheckoutChanges, type CheckoutChanges } from './changesStore';
import { isUnder } from './treeOps';
import { problemSummary, problemsOf, useLsp } from './lspStore';
import { FileIcon } from './fileIcons';
import { ResizableAside } from '../../components/ResizableAside';
import { PANELS } from '../../lib/panels';
import { trackContextMenuOpened } from '../../lib/telemetry';
import { useTerminals } from '../../stores/terminals';
import { useScripts } from './scriptsStore';
import { liveCheckout } from './liveCheckout';
import { useSetting, useSettings } from '../../stores/settings';
import { toast } from '../../stores/ui';
import { ipcErrorMessage } from '../../lib/bridge';
import { OnceTip } from '../../components/OnceTip';
import { usePhone, useTouch, useTurned } from '../../lib/phone';

/** Row pitch: 22px, flush rows as in the VS Code explorer. */
export const ROW_H = 22;
const HEADER_H = 26;
/** Rows and project headers for a finger, and on a phone. */
const FINGER_H = 44;
/** By touch a deep row's name field starts at this level at most: Save and Cancel stand beside it. */
const DRAFT_MAX_DEPTH = 5;
const SECTION_GAP = 4;
const OVERSCAN = 12;
/** Left padding of a depth-0 row, and the extra indent per level. */
const PAD = 8;
const INDENT = 10;
/** Width of the twistie / file-icon column. */
const GLYPH = 16;

export interface Marker {
  agentId: string;
  color: string;
  title: string;
}

export interface ProjectTreeInfo {
  project: Project;
  worktrees: WorktreeInfo[];
  /** relative path → agents touching it */
  markers: Map<string, Marker[]>;
  /** Worktrees (and so markers) have loaded at least once. */
  gitLoaded: boolean;
}

const DEPTHS = [1, 2, 3] as const;

/** Where the tree was scrolled to on a phone, for coming back to it: from the editor, the search or another screen. */
let phonePlace = 0;

/** The checkout the tree shows for a project: the one picked, unless its worktree is gone (liveCheckout.ts). */
const checkoutOf = (t: ProjectTreeInfo, checkout: Record<string, string>): string =>
  liveCheckout(t.project, checkout[t.project.id], t.gitLoaded ? t.worktrees : undefined);

/**
 * Left column: one tree per project in scope, each with its own branch / worktree menu. The toolbar
 * acts on every open tree (Search, Reveal active file, Expand loaded folders / to a depth, Collapse
 * all); with All projects each project also has its own folder menu. By touch and on a phone every project has that menu,
 * the rows are finger-sized and the chosen one has "…"; on a phone the branch menu stands under the project's name, and the tree
 * is a part of the screen, hidden while not `shown`.
 */
export function TreePanel({
  trees,
  scoped,
  onSearch,
  searchHint,
  shown = true,
}: {
  trees: ProjectTreeInfo[];
  scoped: boolean;
  onSearch?: () => void;
  searchHint?: string;
  /** On a phone: the tree is what shows now. */
  shown?: boolean;
}) {
  const s = useFiles();
  const phone = usePhone();
  const handheld = useTouch() || phone;
  const turned = useTurned();
  const rowH = handheld ? FINGER_H : ROW_H;
  /** On a phone an open project has its branch menu in a second row: the name gets the first one. */
  const headerOf = (open: boolean) => (phone && open ? 2 * FINGER_H : handheld ? FINGER_H : HEADER_H);
  const visible = shown || !phone;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  /** The checkout whose row was chosen last: only one tree has a chosen row. */
  const [chosenRoot, setChosenRoot] = useState<string>();
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => {
      // Hidden it has no size and no place.
      if (!visibleRef.current) return;
      setView({ top: el.scrollTop, height: el.clientHeight });
      if (isPhone()) phonePlace = el.scrollTop;
    };
    if (visible && isPhone()) el.scrollTop = phonePlace;
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : undefined;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, [visible]);

  // Make sure each shown checkout has its root listed, and reveal folders agents are changing.
  useEffect(() => {
    for (const [i, t] of trees.entries()) {
      const root = checkoutOf(t, s.checkout);
      const open = scoped || (s.openProjects[t.project.id] ?? i === 0);
      if (!open) continue;
      if (!s.errors[root]?.['']) void s.loadDir(root, '');
      const key = `${t.project.id}:${root}`;
      if (t.gitLoaded && !s.revealed[key]) {
        s.markRevealed(key);
        const files = [...t.markers.keys()];
        if (files.length) s.expandMany(root, ancestorDirs(files).slice(0, 24));
      }
    }
  }, [trees, scoped, s]);

  let offset = 0;
  const viewport = view.height || 1000; // unmeasured (tests, first paint): render a screenful
  const openRoots = trees.filter((t, i) => scoped || (s.openProjects[t.project.id] ?? i === 0)).map((t) => checkoutOf(t, s.checkout));
  const activeTab = s.tabs.find((t) => t.id === s.active);
  const all = (fn: (root: string) => void) => () => openRoots.forEach(fn);

  // Files › Run: like the other toolbar buttons it acts on the open trees, listing the scripts of
  // each one's checkout (package.json, Makefile, Cargo…).
  const shownRoots = trees.filter((t, i) => scoped || (s.openProjects[t.project.id] ?? i === 0)).map((t) => ({ project: t.project, root: checkoutOf(t, s.checkout), label: checkoutLabel(t, checkoutOf(t, s.checkout)) }));
  const rootsKey = JSON.stringify(shownRoots.map((r) => r.root));
  const scriptsByRoot = useScripts((st) => st.byRoot);
  useEffect(() => {
    const load = () => (JSON.parse(rootsKey) as string[]).forEach((r) => void useScripts.getState().load(r));
    load();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [rootsKey]);
  // Git colours (VS Code explorer): changed files green, deleted ones red and struck through.
  useCheckoutChanges(shownRoots.map((r) => ({ projectId: r.project.id, root: r.root })));
  const changesByRoot = useChanges((st) => st.byRoot);
  const prefix = shownRoots.filter((r) => scriptsByRoot[r.root]?.length).length > 1;
  const runItems: MenuItem[] = shownRoots.flatMap(({ project, root, label }) =>
    (scriptsByRoot[root] ?? []).map((sc) => ({
      id: `${root}::${sc.id}`,
      label: (
        <span className="font-mono text-[12px] whitespace-nowrap">
          {prefix && <span className="text-ink-3">{project.name} › </span>}
          {sc.name}
        </span>
      ),
      hint: sc.file === 'package.json' ? sc.runner : sc.file,
      title: `${sc.command}${label !== 'main' ? ` (in ${label})` : ''}`,
      icon: 'play' as const,
      onSelect: () => runScript(project, root, label, sc),
    })),
  );

  const expandMenu: MenuItem[] = DEPTHS.map((d) => ({ id: `depth-${d}`, label: `Expand to depth ${d}`, onSelect: all((r) => void s.expandToDepth(r, d)) }));

  // A phone keeps the room above the keyboard for the name field. Turned, the key is the end of what scrolls: under it no tree would be left.
  const legend = !(phone && s.edit) && <TreeLegend />;
  return (
    <ResizableAside part={{ shown }} panel={PANELS.filesTree} aria-label="File tree" className="flex flex-col px-2 pt-1.5 pb-3 bg-panel border-r border-line box-border min-h-0">
      <div role="toolbar" aria-label="File tree actions" className="flex items-center gap-0.5 h-8 touch:h-11 pl-1.5 mb-1 shrink-0">
        <SectionLabel as="h2" className="flex-1">
          Files
        </SectionLabel>
        {onSearch && <IconButton icon="search" aria-label="Search in files" title={`Search in files${searchHint ? ` (${searchHint})` : ''}`} onClick={onSearch} />}
        {runItems.length > 0 && (
          <span className="inline-flex" onPointerEnter={() => shownRoots.forEach((r) => void useScripts.getState().load(r.root))}>
            <Menu
              label="Run a script"
              triggerTitle={`Run a script (${runItems.length} found)`}
              align="start"
              portal
              triggerClassName="w-7 h-7 px-0 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-raised hover:text-ok"
              trigger={<Icon name="play" size={15} />}
              items={runItems}
            />
          </span>
        )}
        <IconButton icon="locate" aria-label="Reveal active file" title="Reveal active file" disabled={!activeTab} onClick={() => activeTab && revealTab(activeTab)} />
        {handheld ? (
          // Finger-sized buttons for all of them do not fit the panel.
          <Menu
            label="Expand and collapse folders"
            align="end"
            portal
            triggerClassName="w-7 h-7 px-0 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-raised hover:text-ink"
            trigger={<Icon name="more" size={20} className="text-ink-2" />}
            items={[
              { id: 'expand', label: 'Expand loaded folders', disabled: !openRoots.length, onSelect: all((r) => s.expandLoaded(r)) },
              ...expandMenu,
              { id: 'collapse', label: 'Collapse all folders', disabled: !openRoots.length, onSelect: all((r) => s.collapseAll(r)) },
            ]}
          />
        ) : (
          <>
            <IconButton icon="expand-all" aria-label="Expand loaded folders" title="Expand loaded folders" disabled={!openRoots.length} onClick={all((r) => s.expandLoaded(r))} />
            <Menu
              label="Expand to depth"
              align="end"
              triggerClassName="w-5 h-7 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-raised hover:text-ink"
              trigger={<Icon name="chevron-down" size={12} />}
              items={expandMenu}
            />
            <IconButton icon="collapse-all" aria-label="Collapse all folders" title="Collapse all folders" disabled={!openRoots.length} onClick={all((r) => s.collapseAll(r))} />
          </>
        )}
      </div>
      <div ref={scroller} className="flex-1 min-h-0 overflow-auto -mx-2">
        {trees.map((t, i) => {
          const p = t.project;
          const root = checkoutOf(t, s.checkout);
          // The first project starts open (canvas: oide open, the others closed).
          const open = scoped || (s.openProjects[p.id] ?? i === 0);
          const changes = changesByRoot[root];
          const rows = open ? visibleRows(root, s, changes?.ghosts) : [];
          const headerH = headerOf(open);
          const top = offset;
          offset += headerH + rows.length * rowH + SECTION_GAP;
          return (
            <ProjectTree
              key={p.id}
              info={t}
              root={root}
              open={open}
              scoped={scoped}
              rows={rows}
              changes={changes}
              windowStart={view.top - top - headerH}
              windowEnd={view.top + viewport - top - headerH}
              rowH={rowH}
              headerH={headerH}
              handheld={handheld}
              phone={phone}
              visible={visible}
              chosenHere={chosenRoot === root}
              onChoose={() => setChosenRoot(root)}
              scrollTo={(y) => {
                const el = scroller.current;
                if (!el) return;
                const abs = top + headerH + y;
                if (abs < el.scrollTop) el.scrollTop = abs;
                else if (abs + rowH > el.scrollTop + el.clientHeight) el.scrollTop = abs + rowH - el.clientHeight;
              }}
            />
          );
        })}
        {trees.length === 0 && <p className="m-0 px-4 py-1 text-[12px] text-ink-3">No projects in this scope.</p>}
        {turned && legend}
      </div>
      {!turned && legend}
    </ResizableAside>
  );
}

/**
 * The key under the tree (agent dots, M and D). Its × hides it for good (`settings.ui.filesLegendHidden`)
 * and the tree takes the room. It hides at once; if saving fails it stays hidden for this session.
 */
function TreeLegend() {
  const phone = usePhone();
  const saved = useSetting((st) => st.ui.filesLegendHidden, false);
  const [closed, setClosed] = useState(false);
  if (saved || closed) return null;
  const close = () => {
    setClosed(true);
    useSettings
      .getState()
      .update({ ui: { filesLegendHidden: true } })
      .catch((err: unknown) => toast(`Could not save that the legend is closed: ${ipcErrorMessage(err)}`, 'error'));
  };
  return (
    <div role="note" aria-label="File tree legend" className="relative mt-2 turned:mx-2 flex flex-col gap-1.5 p-2.5 pr-7 rounded-lg border border-line-2 text-[11.5px] text-ink-3 shrink-0">
      <button
        type="button"
        aria-label="Close the legend"
        title="Close the legend (it won't show again)"
        onClick={close}
        className="absolute top-1.5 right-1.5 w-5 h-5 touch:top-0 touch:right-0 touch:w-11 touch:h-11 p-0 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-raised hover:text-ink focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
      >
        <Icon name="close" size={12} />
      </button>
      <span className="flex items-center gap-1.5">
        <span aria-hidden="true" className="w-[7px] h-[7px] rounded-full bg-ok" />
        An agent is changing this file
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden="true" className="w-[7px] h-[7px] rounded-full bg-warn" />
        That agent is waiting on you
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden="true" className="w-[7px] text-center text-[11px] font-semibold text-ok">
          M
        </span>
        Changed in this checkout
        <span aria-hidden="true" className="ml-1.5 text-[11px] font-semibold text-bad line-through">
          D
        </span>
        Deleted
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden="true" className="w-[7px] h-[2px] rounded-full bg-ink-4" />
        Greyed out: ignored by .gitignore
      </span>
      <span className="leading-[1.45] mt-0.5">Each project shows its own branch or agent worktree. The menu {phone ? 'under an open project' : 'next to a project'} switches it.</span>
    </div>
  );
}

/** "main", or the agent worktree's branch, for the checkout a project's tree shows. */
function checkoutLabel(t: ProjectTreeInfo, root: string): string {
  const w = t.worktrees.find((x) => x.path === root);
  return w ? shortBranch(w.branch) : 'main';
}

const terminalContext = (p: Project, label: string) => `${p.name}${label !== 'main' ? `·${label}` : ''}`;

/** Files › Run › a script: a new terminal in the Files panel that runs it (VS Code's Run Script). */
export function runScript(p: Project, root: string, label: string, sc: ProjectScript): void {
  useTerminals.getState().runScript('files', root, sc, { context: terminalContext(p, label) });
}

/** A new shell in the Files terminal panel, in this project's shown checkout. */
export function openTerminalIn(p: Project, root: string, label: string): void {
  useTerminals.getState().openShell('files', root, { context: terminalContext(p, label) });
}

/** Open the tab's project and checkout in the tree, expand down to the file and scroll to it. */
export function revealTab(t: { projectId: string; root: string; path: string }): void {
  const s = useFiles.getState();
  s.setProjectOpen(t.projectId, true);
  if ((s.checkout[t.projectId] ?? t.root) !== t.root) s.setCheckout(t.projectId, t.root);
  s.revealPath(t.root, t.path);
}

function ProjectTree({
  info,
  root,
  open,
  scoped,
  rows,
  changes,
  windowStart,
  windowEnd,
  scrollTo,
  rowH,
  headerH,
  handheld,
  phone,
  visible,
  chosenHere,
  onChoose,
}: {
  info: ProjectTreeInfo;
  root: string;
  open: boolean;
  scoped: boolean;
  rows: TreeRow[];
  changes?: CheckoutChanges;
  windowStart: number;
  windowEnd: number;
  scrollTo: (y: number) => void;
  rowH: number;
  headerH: number;
  /** A finger or a phone's window: no hover, no room for small things. */
  handheld: boolean;
  phone: boolean;
  visible: boolean;
  /** The row chosen last is in this tree. */
  chosenHere: boolean;
  onChoose: () => void;
}) {
  const s = useFiles();
  const p = info.project;
  // Language-server problems (VS Code explorer): files with errors red, warnings amber, a count at the end.
  const allProblems = useLsp((st) => st.problems);
  const problems = useMemo(() => problemsOf(allProblems, root), [allProblems, root]);
  const [focusKey, setFocusKey] = useState<string>();
  const wantFocus = useRef(false);
  const treeRef = useRef<HTMLDivElement>(null);
  const activeTab = s.tabs.find((t) => t.id === s.active);
  const selectedKey = activeTab && activeTab.root === root ? activeTab.path : undefined;
  const focusIndex = Math.max(0, rows.findIndex((r) => r.key === (focusKey ?? selectedKey)));
  const treeId = `files-tree-${p.id}`;
  const actions = useTreeActions(p.id, root);
  // One right-click menu for the tree: a row's actions, or (no row) the project header's folder actions.
  const menu = useContextMenu<TreeRow>({
    keyOffset: 24,
    onOpen: (via, row) => {
      if (!row) s.setProjectOpen(p.id, true);
      trackContextMenuOpened('files_tree', via);
    },
  });
  const clip = s.clipboard?.cut && s.clipboard.root === root ? s.clipboard : undefined;
  // The name field closed from the keyboard: the tree gets focus back (the new or renamed row once
  // it shows, else the row that had it).
  const afterEdit = () => {
    if (focusKey === DRAFT_KEY) setFocusKey(undefined);
    wantFocus.current = true;
  };
  const agentCount = info.worktrees.filter((w) => w.agentId).length;
  // VS Code highlights the indent guide of the folder holding the focused row (or of the focused
  // folder itself when it is open).
  const focusRow = focusKey || selectedKey ? rows[focusIndex] : undefined;
  const guideRow = focusRow?.kind === 'dir' && focusRow.expanded ? focusRow : rows.find((x) => x.key === focusRow?.parent);
  const guide = guideRow ? { key: guideRow.contentPath, depth: guideRow.depth } : undefined;

  const chosenKey = handheld && chosenHere ? focusRow?.key : undefined;

  const first = Math.max(0, Math.floor(windowStart / rowH) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil(windowEnd / rowH) + OVERSCAN);
  // The name field stays in the DOM however far the tree is scrolled: by touch it keeps what was typed.
  const draftIndex = rows.findIndex((r) => r.draft);
  const shown = useMemo(() => {
    const idx = new Set<number>();
    for (let i = first; i < last; i++) idx.add(i);
    if (rows.length) idx.add(Math.min(focusIndex, rows.length - 1)); // keep the roving tab stop in the DOM
    if (draftIndex >= 0) idx.add(draftIndex);
    return [...idx].sort((a, b) => a - b);
  }, [first, last, focusIndex, draftIndex, rows.length]);

  // Scroll to (and make the tab stop) a revealed file once its folders have loaded.
  const target = s.revealTarget;
  useEffect(() => {
    // Behind the editor of a phone it waits: a hidden tree cannot scroll.
    if (!target || target.root !== root || !open || !visible) return;
    const i = rows.findIndex((r) => r.key === target.path);
    if (i < 0) return;
    setFocusKey(target.path);
    if (document.activeElement === document.body) wantFocus.current = true;
    scrollTo(i * rowH);
    s.clearRevealTarget(target.nonce);
  }, [target, root, open, visible, rows, scrollTo, s, rowH]);

  useEffect(() => {
    if (!wantFocus.current) return;
    wantFocus.current = false;
    const key = rows[focusIndex]?.key;
    const el = [...(treeRef.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].find((n) => n.dataset.key === key);
    el?.focus();
  });

  const moveTo = (i: number) => {
    const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!r) return;
    setFocusKey(r.key);
    wantFocus.current = true;
    scrollTo(rows.indexOf(r) * rowH);
  };

  // A deleted folder (git colours) opens from the changes, never from the disk.
  const expand = (r: TreeRow, open: boolean) => void s.setExpanded(root, r.path, open, !r.ghost);
  // A file opens in the preview tab (VS Code): the next file clicked replaces it. A double click,
  // or Enter, keeps it open.
  const activate = (r: TreeRow, preview: boolean) => {
    if (r.kind === 'dir') expand(r, !r.expanded);
    else if (!r.ghost) s.openFile(p.id, root, r.path, { preview });
  };

  const onKey = (e: KeyboardEvent, r: TreeRow, i: number) => {
    if (r.draft) return;
    if (actions.onKey(e, r)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (isContextMenuKey(e)) {
      e.stopPropagation();
      menu.bind(r).onKeyDown(e);
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        moveTo(i + 1);
        break;
      case 'ArrowUp':
        moveTo(i - 1);
        break;
      case 'Home':
        moveTo(0);
        break;
      case 'End':
        moveTo(rows.length - 1);
        break;
      case 'ArrowRight':
        if (r.kind === 'dir' && !r.expanded) expand(r, true);
        else if (r.kind === 'dir') moveTo(i + 1);
        break;
      case 'ArrowLeft':
        if (r.kind === 'dir' && r.expanded) expand(r, false);
        else if (r.parent) moveTo(rows.findIndex((x) => x.key === r.parent));
        break;
      case '*':
        // Tree convention: expand every sibling folder of the focused row.
        for (const x of rows) if (x.parent === r.parent && x.depth === r.depth && x.kind === 'dir' && !x.expanded) expand(x, true);
        break;
      case '-':
        if (r.kind === 'dir' && r.expanded) expand(r, false);
        else if (r.parent) {
          void s.setExpanded(root, r.parent, false);
          moveTo(rows.findIndex((x) => x.key === r.parent));
        }
        break;
      case 'Enter':
      case ' ':
        // A folder that failed to load retries (the row's Retry button is for the mouse). Space
        // previews a file, Enter keeps it open.
        if (r.kind === 'dir' && r.error) void s.loadDir(root, r.path, true);
        else activate(r, e.key === ' ');
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const options = [
    { root: p.path, label: 'main' },
    ...info.worktrees.filter((w) => !w.orphaned).map((w) => ({ root: w.path, label: shortBranch(w.branch) })),
  ];
  const tabHere = activeTab && activeTab.projectId === p.id ? activeTab : undefined;
  const checkoutRef = useRef<HTMLSelectElement>(null);
  const newAtRoot = (kind: 'file' | 'dir') => {
    s.setProjectOpen(p.id, true);
    s.startCreate(p.id, root, '', kind);
  };
  const folderActions: MenuItem[] = [
    { id: 'new-file', label: 'New file…', icon: 'file-plus', onSelect: () => newAtRoot('file') },
    { id: 'new-folder', label: 'New folder…', icon: 'folder-plus', onSelect: () => newAtRoot('dir') },
    { id: 'collapse', label: 'Collapse all', onSelect: () => s.collapseAll(root) },
    { id: 'expand', label: 'Expand loaded folders', onSelect: () => (open ? s.expandLoaded(root) : s.setProjectOpen(p.id, true)) },
    ...DEPTHS.map((d) => ({
      id: `depth-${d}`,
      label: `Expand to depth ${d}`,
      onSelect: () => {
        s.setProjectOpen(p.id, true);
        void s.expandToDepth(root, d);
      },
    })),
    { id: 'reveal', label: 'Reveal active file', disabled: !tabHere, onSelect: () => tabHere && revealTab(tabHere) },
    { id: 'terminal', label: 'Open terminal here', icon: 'terminal', onSelect: () => openTerminalIn(p, root, checkoutLabel(info, root)) },
  ];

  const checkoutSelect = (
    <>
      <select
        ref={checkoutRef}
        aria-label={`Branch or worktree shown for ${p.name}`}
        // 96px wide (a phone's has its own row): a long branch name is cut off; the tooltip has it whole.
        title={options.find((o) => o.root === root)?.label}
        value={root}
        onChange={(e) => s.setCheckout(p.id, e.target.value)}
        className="font-mono h-5 touch:h-11 w-24 flex-[0_0_96px] phone:flex-1 phone:min-w-0 px-1 rounded-sm border border-line-3 bg-card text-ink-2 text-[10.5px]"
      >
        {options.map((o) => (
          <option key={o.root} value={o.root}>
            {o.label}
          </option>
        ))}
      </select>
      {/* Once an agent has a worktree here: the tree can show its files instead of main's. */}
      <OnceTip id="files.checkout" anchorRef={checkoutRef} when={options.length > 1} placement="bottom" title="See an agent's files">
        Pick an agent's branch here to browse and edit the files in its worktree, as the agent sees them. Pick main to
        come back to your own checkout.
      </OnceTip>
    </>
  );

  return (
    <section aria-label={`${p.name} files`} className="flex flex-col mb-1">
      <div
        className="flex items-center gap-1 pr-2 pl-1"
        style={{ height: phone ? FINGER_H : headerH, boxSizing: 'border-box' }}
        onContextMenu={menu.bind().onContextMenu}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-controls={treeId}
          disabled={scoped}
          onClick={() => s.setProjectOpen(p.id, !open)}
          className="flex-1 min-w-0 h-full flex items-center gap-0.5 border-0 bg-transparent text-ink text-[11px] phone:text-[12px] font-bold uppercase tracking-[0.04em] px-0.5 text-left whitespace-nowrap cursor-pointer disabled:cursor-default"
        >
          <Icon name="chevron-right" size={14} className={`shrink-0 text-ink-3 transition-transform duration-100 ${open ? 'rotate-90' : ''}`} />
          <span className={phone ? 'line-clamp-2 whitespace-normal break-words leading-[1.3]' : 'truncate'} title={p.name}>
            {p.name}
          </span>
          {agentCount > 0 && (
            <span className="font-normal text-ink-3 text-[11px]" title={`${agentCount} agent ${agentCount === 1 ? 'worktree' : 'worktrees'}`}>
              {agentCount}
              <span className="sr-only"> agent {agentCount === 1 ? 'worktree' : 'worktrees'}</span>
            </span>
          )}
        </button>
        {!phone && checkoutSelect}
        {(!scoped || handheld) && (
          <Menu
            label={`Folder actions for ${p.name}`}
            align="end"
            portal={handheld}
            className="-ml-1 -mr-1"
            triggerClassName="w-5 h-5 px-0 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-raised hover:text-ink"
            trigger={<Icon name="more" size={handheld ? 20 : 14} className={handheld ? 'text-ink-2' : undefined} />}
            items={folderActions}
          />
        )}
      </div>
      {phone && open && (
        <div className="flex items-center pl-[19px] pr-2" style={{ height: FINGER_H }}>
          {checkoutSelect}
        </div>
      )}
      {open && (
        <div
          id={treeId}
          ref={treeRef}
          role="tree"
          aria-label={`${p.name} (${options.find((o) => o.root === root)?.label ?? 'main'})`}
          className="group/tree relative"
          style={{ height: Math.max(rows.length * rowH, s.loading[root]?.[''] || s.errors[root]?.[''] ? rowH : 0) }}
        >
          {rows.length === 0 && s.loading[root]?.[''] && (
            <div className="px-2 py-1">
              <Spinner size={12} label={`Loading ${p.name}`} />
            </div>
          )}
          {rows.length === 0 && s.errors[root]?.[''] && (
            <div role="alert" className="flex items-center gap-2 px-2 py-1 touch:py-0 text-[12px] text-bad">
              <span className="flex-1 min-w-0 truncate" title={s.errors[root]['']}>
                {s.errors[root]['']}
              </span>
              <button
                type="button"
                onClick={() => void s.loadDir(root, '', true)}
                className="shrink-0 h-5 touch:h-11 touch:px-3 px-2 rounded-sm border border-line-3 bg-card text-ink-2 text-[11px] cursor-pointer hover:bg-raised hover:text-ink"
              >
                Retry
              </button>
            </div>
          )}
          {shown.map((i) => {
            const r = rows[i]!;
            const markers = r.kind === 'file' ? info.markers.get(r.path) : undefined;
            const selected = r.key === selectedKey;
            const chosen = !r.draft && handheld && (selected || r.key === chosenKey);
            const depth = r.draft && handheld ? Math.min(r.depth, DRAFT_MAX_DEPTH) : r.depth;
            const isCut = !!clip && !r.draft && isUnder(r.contentPath, clip.path);
            // Files: their own status; folders: the strongest status under them (VS Code tints both).
            const change = r.draft ? undefined : r.kind === 'file' ? changes?.byPath.get(r.path)?.status : changes?.dirs.get(r.path);
            const struck = change === 'deleted' && (r.kind === 'file' || r.ghost);
            const fileProblems = !r.draft && r.kind === 'file' && !r.ghost ? problems.files.get(r.path) : undefined;
            const problem = fileProblems ? (fileProblems.errors ? 'error' : 'warning') : !r.draft && r.kind === 'dir' && !r.ghost ? problems.dirs.get(r.path) : undefined;
            const problemText = problem === 'error' ? 'text-bad' : problem === 'warning' ? 'text-warn' : '';
            const baseTitle = r.error ?? (change && (r.kind === 'file' || r.ghost) ? `${r.path} • ${STATUS_LABEL[change]}` : r.path);
            return (
              <div
                key={r.key}
                data-key={r.key}
                role="treeitem"
                aria-level={r.depth + 1}
                aria-expanded={r.kind === 'dir' ? r.expanded : undefined}
                aria-selected={selected}
                aria-busy={r.loading || undefined}
                tabIndex={i === focusIndex ? 0 : -1}
                onClick={() => {
                  if (r.draft) return;
                  setFocusKey(r.key);
                  onChoose();
                  activate(r, true);
                }}
                onDoubleClick={() => {
                  // The two clicks opened the file as a preview; the double click keeps it open.
                  if (!r.draft && r.kind === 'file' && !r.ghost) s.pinTab(tabId(root, r.path));
                }}
                onContextMenu={(e) => {
                  if (r.draft) return e.preventDefault();
                  setFocusKey(r.key);
                  onChoose();
                  menu.bind(r).onContextMenu(e);
                }}
                onKeyDown={(e) => onKey(e, r, i)}
                onFocus={() => setFocusKey(r.key)}
                className={`group/row absolute left-0 right-0 flex items-center text-[13px] phone:text-[14px] cursor-pointer outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--color-accent)] ${isCut ? 'opacity-60' : ''} ${chosen ? 'pr-0' : 'pr-2'} ${
                  selected || chosen || r.draft ? 'bg-selected text-ink' : 'text-ink-2 hover:bg-raised hover:text-ink'
                }`}
                style={{ top: i * rowH, height: rowH, paddingLeft: PAD + depth * INDENT }}
                title={r.draft ? undefined : fileProblems && !r.error ? `${baseTitle} • ${problemSummary(fileProblems)}` : baseTitle}
              >
                {/* Indent guides: one line per ancestor level, the focused folder's brighter. */}
                {Array.from({ length: depth }, (_, d) => (
                  <span
                    key={d}
                    aria-hidden="true"
                    className={`absolute top-0 bottom-0 w-px ${guide && d === guide.depth && r.key.startsWith(`${guide.key}/`) ? 'bg-ink-4' : 'bg-line-2 group-hover/tree:bg-line-3'}`}
                    style={{ left: PAD + d * INDENT + GLYPH / 2 - 1 }}
                  />
                ))}
                {r.draft === 'create' && r.kind === 'dir' ? (
                  <span aria-hidden="true" className="w-4 h-4 shrink-0 flex items-center justify-center text-ink-3">
                    <Icon name="chevron-right" size={14} />
                  </span>
                ) : r.draft === 'create' ? (
                  <span aria-hidden="true" className="w-4 h-4 shrink-0" />
                ) : r.kind === 'dir' ? (
                  <span aria-hidden="true" className="w-4 h-4 shrink-0 flex items-center justify-center text-ink-3">
                    {r.loading ? (
                      <Spinner size={10} />
                    ) : (
                      <Icon name="chevron-right" size={14} className={`transition-transform duration-100 ${r.expanded ? 'rotate-90' : ''}`} />
                    )}
                  </span>
                ) : (
                  <FileIcon name={r.label} dim={r.ignored} />
                )}
                {r.draft ? (
                  <>
                    {r.draft === 'rename' && r.label.includes('/') && <span className="ml-1.5 shrink-0 text-ink-3 whitespace-pre">{r.label.slice(0, r.label.lastIndexOf('/') + 1)}</span>}
                    <NameInput key={`${s.edit?.mode} ${s.edit?.kind} ${r.path}`} row={r} root={root} onDone={afterEdit} />
                  </>
                ) : (
                  <span
                    className={`flex-1 min-w-0 ml-1.5 truncate whitespace-pre ${r.error ? 'text-bad' : problemText || (change ? STATUS_TEXT[change] : r.ignored ? 'text-ink-3' : '')} ${struck ? 'line-through' : ''}`}
                  >
                    {r.label}
                  </span>
                )}
                {change && !r.draft && (r.kind === 'file' || r.ghost) && <span className="sr-only">, {STATUS_LABEL[change].toLowerCase()}</span>}
                {change && !r.draft && r.kind === 'dir' && !r.ghost && <span className="sr-only">, contains changes</span>}
                {r.ignored && !r.draft && <span className="sr-only">, ignored by git</span>}
                {fileProblems && <span className="sr-only">, {problemSummary(fileProblems)}</span>}
                {!fileProblems && problem && <span className="sr-only">, contains {problem === 'error' ? 'errors' : 'warnings'}</span>}
                {r.kind === 'dir' && r.error && <span className="sr-only">, failed to load. Press Enter to retry.</span>}
                {r.kind === 'dir' && r.error && (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-hidden="true"
                    title={`Retry loading ${r.label} (Enter)`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void s.loadDir(root, r.path, true);
                    }}
                    className="shrink-0 ml-1 h-4 touch:h-11 touch:px-3 px-1.5 rounded-sm border border-line-3 bg-card text-ink-2 text-[10.5px] cursor-pointer hover:bg-raised hover:text-ink"
                  >
                    Retry
                  </button>
                )}
                {markers?.slice(0, 3).map((m) => (
                  <span key={m.agentId} title={m.title} className="w-[7px] h-[7px] ml-1 rounded-full shrink-0" style={{ background: m.color }} role="img" aria-label={m.title} />
                ))}
                {fileProblems && (
                  <span aria-hidden="true" data-testid="problem-count" className={`shrink-0 ml-1.5 font-mono text-[11px] font-semibold ${problemText}`}>
                    {Math.min(99, fileProblems.errors + fileProblems.warnings)}
                    {fileProblems.errors + fileProblems.warnings > 99 ? '+' : ''}
                  </span>
                )}
                {change && !r.draft && r.kind === 'file' && (
                  <span aria-hidden="true" className={`shrink-0 w-3 ml-1.5 text-center font-mono text-[11px] font-semibold ${STATUS_TEXT[change]}`}>
                    {STATUS_LETTER[change]}
                  </span>
                )}
                {/* The right-click menu for a finger: a long press opens it on any row, but nothing shows that. */}
                {chosen && (
                  <IconButton
                    icon="more"
                    iconSize={20}
                    className="text-ink!"
                    tabIndex={-1}
                    aria-label={`Actions for ${r.label}`}
                    aria-haspopup="menu"
                    aria-expanded={menu.open && menu.target?.key === r.key}
                    onClick={(e) => {
                      e.stopPropagation();
                      setFocusKey(r.key);
                      onChoose();
                      menu.openFrom(e.currentTarget, r);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      {menu.menu(actions.menu, (row) => (row ? `Actions for ${row.label}` : `Actions for ${p.name}`))}
      <DiscardDialog root={root} pending={actions.discarding} onClose={() => actions.setDiscarding(undefined)} />
      <DeleteDialog
        root={root}
        row={actions.confirming}
        onClose={() => actions.setConfirming(undefined)}
        onDeleted={(r) => {
          // Focus moves to the row that takes the deleted one's place.
          const i = rows.findIndex((x) => x.key === r.key);
          const next = rows.slice(i + 1).find((x) => !isUnder(x.contentPath, r.contentPath)) ?? rows[i - 1];
          setFocusKey(next?.key);
          wantFocus.current = true;
        }}
      />
    </section>
  );
}

