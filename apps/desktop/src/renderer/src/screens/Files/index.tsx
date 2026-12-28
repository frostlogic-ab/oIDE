/**
 * Files (docs/wiki/raw/design/Files.dc.html): with All projects, one lazy tree per project, each
 * with its own branch / agent-worktree menu; one Monaco editor (lazy, at most one live); a banner
 * when an agent is changing the open file; file history with agent attribution; Mentioned in.
 * On a phone one part shows at a time: the tree or the search, or the editor, with the activity panel as a sheet.
 * Wiki: screen-files.md.
 */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, EmptyState, Icon, IconButton, Spinner, useContextMenu } from '@oide/ui';
import { NEEDS_YOU, type AgentSummary, type ArtifactMeta, type CommitInfo, type ContentMatch, type LspDiagnostic, type Project } from '@oide/protocol';
import { HeaderSlot } from '../../components/frame/HeaderSlot';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { trackContextMenuOpened, trackDependencyUpgrade, trackDiffView, trackMarkdownView, trackProblemFix } from '../../lib/telemetry';
import { useKeymapScope } from '../../lib/useKeymap';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { navigate, useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { toast } from '../../stores/ui';
import { useGit, useGitData } from '../SourceControl/gitStore';
import { C, commitAuthor, shortBranch, timeAgo } from '../SourceControl/model';
import { useChanges, useCheckoutChanges } from './changesStore';
import { upgradeGoal, type UpgradeRequest } from './dependencies';
import { effectiveDiffView, shownDiffView, tabDiffView, type DiffView } from './diffView';
import type { EditorActions, EditorPaneProps, EditorStatus, SelectionInfo } from './EditorPane';
import { autoSaveOn, flushPendingSaves, joinPath, openFileDialog, saveTabs, tabId, useFiles, type FileTab } from './filesStore';
import { useSetting } from '../../stores/settings';
import { ensureInstallPrompts, installLanguageServer } from './lspInstall';
import { LspStatusControl } from './LspStatus';
import { docKey, ensureLspEvents, useLsp } from './lspStore';
import { isRasterImagePath } from './imageFiles';
import { problemsGoal, sortProblems, worstSeverity } from './problems';
import { previewKindOf, type MarkdownView } from './markdownLinks';
import { SearchPanel, type SearchCheckout } from './SearchPanel';
import { useSearch } from './searchStore';
import { TreePanel, type Marker, type ProjectTreeInfo } from './TreePanel';
import { ResizableAside } from '../../components/ResizableAside';
import { MAIN_MIN_CLASS, PANELS } from '../../lib/panels';
import { usePhone, useTouch, useTurned } from '../../lib/phone';
import { useBackStep } from '../../lib/backStep';
import { onResize } from '../../lib/roomAbove';
import { useTerminals } from '../../stores/terminals';
import { FILES_TERMINALS, TerminalDock, toggleFilesTerminal } from './TerminalDock';
import { tabLabels } from './tabLabels';
import { liveCheckout } from './liveCheckout';
import { UnsavedChangesDialog, type UnsavedChoice, type UnsavedFile } from './UnsavedChangesDialog';

const EditorPane = lazy(() => import('./EditorPane'));
/** The changes view buttons of a changed file's tab. */
const DIFF_VIEWS = [
  { view: 'off', label: 'File', icon: 'file', title: 'Show the file without its changes' },
  { view: 'unified', label: 'Unified', icon: 'diff-unified', title: 'Show the changes in one column, removed lines above added ones' },
  { view: 'split', label: 'Split', icon: 'diff-split', title: 'Show the changes side by side: before on the left, now on the right' },
] as const;
const SECTION_LABEL ='text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

export default function FilesScreen() {
  const allProjects = useProjects((s) => s.list);
  const scope = useScope((s) => s.scope);
  const agents = useAgents((s) => s.byId);
  const git = useGit((s) => s.byProject);
  const route = useRouter((s) => s.route);
  const files = useFiles();
  const projects = useMemo(() => allProjects.filter((p) => scope === 'all' || p.id === scope), [allProjects, scope]);
  useGitData(projects.map((p) => p.id));

  const trees: ProjectTreeInfo[] = useMemo(
    () =>
      projects.map((project) => {
        const worktrees = git[project.id]?.worktrees ?? [];
        const markers = new Map<string, Marker[]>();
        for (const w of worktrees) {
          const a = w.agentId ? agents[w.agentId] : undefined;
          if (!a || a.status === 'done' || a.status === 'stopped') continue;
          const m = markerFor(a);
          for (const f of w.changedFiles) markers.set(f, [...(markers.get(f) ?? []), m]);
        }
        return { project, worktrees, markers, gitLoaded: git[project.id]?.loadedAt !== undefined };
      }),
    [projects, git, agents],
  );

  // Open a file from route params ({ root, path, line }) once.
  const params = useMemo<{ root?: string; path?: string; line?: number }>(() => (route.screen === 'files' ? route.params : {}), [route]);
  const applied = useRef<string>('');
  const [reveal, setRevealState] = useState<EditorPaneProps['reveal']>();
  // Jumping to a line of a Markdown or SVG file shows its source (beside the preview).
  const setReveal = useCallback((r: EditorPaneProps['reveal']) => {
    setRevealState(r);
    if (r && previewKindOf(r.tabId.slice(r.tabId.indexOf('::') + 2))) useFiles.getState().setMdView(r.tabId, 'edit');
  }, []);
  useEffect(() => {
    const key = JSON.stringify(params);
    if (!params.root || applied.current === key) return;
    const projectId = projectForRoot(params.root, allProjects, agents, git);
    if (!projectId) return; // wait for projects / worktrees to load
    applied.current = key;
    files.setProjectOpen(projectId, true);
    files.setCheckout(projectId, params.root);
    if (params.path) {
      files.openFile(projectId, params.root, params.path);
      if (params.line) setReveal({ tabId: tabId(params.root, params.path), line: params.line, nonce: Date.now() });
    }
  }, [params, allProjects, agents, git, files, setReveal]);

  // Quick open (Ctrl/Cmd+K): open the file in its project and checkout, reveal it in the tree.
  const pending = files.pending;
  useEffect(() => {
    if (!pending) return;
    const projectId = projectForRoot(pending.root, allProjects, agents, git);
    if (!projectId) return;
    files.clearPending(pending.nonce);
    files.setProjectOpen(projectId, true);
    files.setCheckout(projectId, pending.root);
    files.openFile(projectId, pending.root, pending.path);
    const tab = tabId(pending.root, pending.path);
    setReveal(pending.line ? { tabId: tab, line: pending.line, ...(pending.column !== undefined ? { column: pending.column } : {}), nonce: pending.nonce, focus: true } : undefined);
    useSearch.getState().setOpen(false);
    files.revealPath(pending.root, pending.path);
  }, [pending, allProjects, agents, git, files, setReveal]);

  // Files opened from outside the app (file manager, command line, Dock) or Open file…: a file in no
  // project opens alone; a project file opens in its checkout once this window knows the project.
  // Main placed a project file in a checkout this window cannot find once its projects and agents
  // have loaded (an agent this window does not list): it is said so and dropped, never kept waiting.
  const outside = files.outside;
  const projectsLoaded = useProjects((s) => s.loaded);
  const agentsLoaded = useAgents((s) => s.loaded);
  useEffect(() => {
    if (!outside.length) return;
    const done: typeof outside = [];
    let last: { root: string; path: string; external: boolean } | undefined;
    for (const r of outside) {
      if (r.external) {
        files.openExternal(r.root, r.path);
        done.push(r);
        last = r;
        continue;
      }
      const projectId = projectForRoot(r.root, allProjects, agents, git);
      if (!projectId) {
        if (projectsLoaded && agentsLoaded) {
          toast(`Couldn't open ${r.path.split('/').pop() ?? r.path}: its checkout is not shown in this window.`, 'error');
          done.push(r);
        }
        continue;
      }
      files.setProjectOpen(projectId, true);
      files.setCheckout(projectId, r.root);
      files.openFile(projectId, r.root, r.path);
      done.push(r);
      last = r;
    }
    if (!done.length) return;
    files.doneOutside(done);
    if (!last) return;
    files.setActive(tabId(last.root, last.path));
    useSearch.getState().setOpen(false);
    if (!last.external) files.revealPath(last.root, last.path);
  }, [outside, allProjects, agents, git, files, projectsLoaded, agentsLoaded]);

  // Files › Search (header button, Ctrl/Cmd+Shift+F).
  const searchOpen = useSearch((st) => st.open);
  const showSearch = useSearch((st) => st.show);
  const setSearchOpen = useSearch((st) => st.setOpen);
  // Files › Terminal: new shells open in the active file's checkout, else the first project's; a
  // checkout whose worktree is gone (its agent merged or discarded) falls back to the project folder.
  const termHome = useMemo(() => {
    const t = files.tabs.find((x) => x.id === files.active);
    const project = (t && allProjects.find((p) => p.id === t.projectId)) ?? projects[0];
    if (!project) return undefined;
    const g = git[project.id];
    const worktrees = g?.loadedAt !== undefined ? g.worktrees : undefined;
    const root = liveCheckout(project, t?.projectId === project.id ? t.root : files.checkout[project.id], worktrees);
    const w = (worktrees ?? []).find((x) => x.path === root);
    return { cwd: root, context: `${project.name}${w ? `·${shortBranch(w.branch)}` : ''}` };
  }, [files.tabs, files.active, files.checkout, allProjects, projects, git]);
  const terminalOpen = useTerminals((st) => st.groups[FILES_TERMINALS]?.open ?? false);
  const shownTerminal = useTerminals((st) => (st.groups[FILES_TERMINALS]?.open ? st.groups[FILES_TERMINALS].active : undefined));

  // On a phone: the tree or the search ("browse"), or the editor with the terminal under it. An opened file or terminal shows
  // the editor, asking for the search shows the search, whichever part of the app did it.
  const phone = usePhone();
  const handheld = useTouch() || phone;
  const searchAsked = useSearch((st) => st.focusNonce);
  const [part, setPart] = useState<'browse' | 'editor'>('browse');
  const [activityOpen, setActivityOpen] = useState(false);
  // Turned, there is room for one of the two: the one opened, touched or focused last is in front.
  const turned = useTurned();
  const [front, setFront] = useState<'editor' | 'terminal'>('terminal');
  const editorInFront = () => setFront('editor');
  const terminalInFront = () => setFront('terminal');
  const browse = () => {
    setPart('browse');
    setActivityOpen(false);
  };
  const [seen, setSeen] = useState({ opened: files.opened, searchAsked, shownTerminal });
  if (seen.opened !== files.opened || seen.searchAsked !== searchAsked || seen.shownTerminal !== shownTerminal) {
    setSeen({ opened: files.opened, searchAsked, shownTerminal });
    const newTerminal = shownTerminal && seen.shownTerminal !== shownTerminal;
    if (newTerminal) setFront('terminal');
    else if (seen.opened !== files.opened) setFront('editor');
    if (seen.opened !== files.opened || newTerminal) setPart('editor');
    else if (seen.searchAsked !== searchAsked) browse();
  }
  // With the last tab and the terminal closed there is nothing to show but the tree.
  const browsing = part === 'browse' || (!files.tabs.length && !terminalOpen);
  useBackStep(phone && searchOpen, () => setSearchOpen(false));
  useBackStep(phone && !browsing, browse);

  const terminalBehind = turned && front === 'editor' && files.tabs.length > 0;
  const terminalShown = terminalOpen && !(phone && browsing) && !terminalBehind;
  const toggleTerminal = () => {
    // Behind the tree of a phone, or the editor of a turned one: show it, do not close it.
    if (terminalOpen && !terminalShown) {
      setPart('editor');
      setFront('terminal');
    } else toggleFilesTerminal(termHome?.cwd, termHome?.context);
  };
  const searchKey = keymap.label('files.search');
  const terminalKey = keymap.label('files.terminal');
  const checkouts: SearchCheckout[] = useMemo(
    () =>
      projects.map((project) => {
        const g = git[project.id];
        const root = liveCheckout(project, files.checkout[project.id], g?.loadedAt !== undefined ? g.worktrees : undefined);
        const w = (g?.worktrees ?? []).find((x) => x.path === root);
        return { project, root, label: w ? shortBranch(w.branch) : 'main' };
      }),
    [projects, files.checkout, git],
  );
  const openMatch = useCallback(
    (root: string, path: string, m?: ContentMatch, keep?: boolean) => {
      const projectId = projectForRoot(root, allProjects, agents, git);
      if (!projectId) return;
      // A search result opens in the preview tab, like a click in the tree; a double click (whose
      // two clicks already showed the match) keeps it open.
      if (keep) {
        files.pinTab(tabId(root, path));
        return;
      }
      files.openFile(projectId, root, path, { preview: true });
      if (m) setReveal({ tabId: tabId(root, path), line: m.line, column: m.column, length: m.length, nonce: Date.now() + Math.random() });
    },
    [allProjects, agents, git, files, setReveal],
  );

  // The active tab in view: only the tab strip's own box scrolls (`scrollIntoView` could move the page too).
  const tabStrip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = tabStrip.current;
    const tab = box?.querySelector('[aria-selected="true"]')?.parentElement;
    if (!handheld || !box || !tab) return;
    const b = box.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    if (t.left < b.left || t.width > b.width) box.scrollLeft -= b.left - t.left;
    else if (t.right > b.right) box.scrollLeft += t.right - b.right;
  }, [handheld, files.active, files.tabs]);

  const active = files.tabs.find((t) => t.id === files.active);
  const activeProject = allProjects.find((p) => p.id === active?.projectId);
  const [status, setStatus] = useState<EditorStatus>();
  // In the store, not local state: the screen unmounts when you leave Files, the editor models don't.
  const dirty = files.dirty;
  // Settings › Editor › Auto save (on by default): no Save button while it keeps the file written.
  const autoSave = useSetting((s) => s.editor.autoSave, true);
  const saveRef = useRef<(() => Promise<void>) | null>(null);
  const actionsRef = useRef<EditorActions | null>(null);
  const info = useFileInfo(active);
  // Language servers (ADR 0019): the open file's server state and problems.
  useEffect(() => {
    ensureLspEvents();
    ensureInstallPrompts();
  }, []);
  const activeDoc = active ? docKey(active.root, active.path) : '';
  const lspStatus = useLsp((st) => (activeDoc ? st.status[activeDoc] : undefined));
  const problems = useLsp((st) => (activeDoc ? st.problems[activeDoc] : undefined));
  // Go to definition into another file: open it in its checkout at that place.
  const openLocation = useCallback(
    (root: string, path: string, line: number, column: number) => {
      const projectId = projectForRoot(root, allProjects, agents, git);
      if (!projectId) return;
      // The file you jump from stays open too (VS Code keeps a preview on code navigation).
      if (files.active) files.pinTab(files.active);
      files.openFile(projectId, root, path);
      setReveal({ tabId: tabId(root, path), line, column, nonce: Date.now() + Math.random(), focus: true });
      files.revealPath(root, path);
    },
    [allProjects, agents, git, files, setReveal],
  );
  const restartLsp = () => {
    if (!active) return;
    void import('./monaco/lsp').then((m) => m.lspRestart(active.root, active.path));
  };
  const installLsp = () => {
    if (active && lspStatus) installLanguageServer(active.root, active.path, lspStatus, 'menu');
  };
  // Markdown files open on their rendered page; Edit shows the source beside it.
  // A changed file (git colours of the tree) opens on its changes, unified or side by side; the
  // active tab's checkout is kept loaded even when the tree shows another one.
  useCheckoutChanges(active && !active.external ? [{ projectId: active.projectId, root: active.root }] : []);
  const activeChanges = useChanges((st) => (active ? st.byRoot[active.root] : undefined));
  const change = active ? activeChanges?.byPath.get(active.path) : undefined;
  // A raster image has no text to compare: it always opens in the image viewer.
  const raster = Boolean(active && isRasterImagePath(active.path));
  const pickedDiffView: DiffView = active && !raster ? effectiveDiffView(files.diffView[active.id], files.diffLayout, change) : 'off';
  const diffView = shownDiffView(pickedDiffView, phone);
  const canDiff = Boolean(active && !raster && effectiveDiffView(undefined, files.diffLayout, change) !== 'off');
  // Editing keeps the tab on the view it shows: the save (auto save, a second after the first edit)
  // makes a clean file "changed", which must not swap the editor you type in for its diff.
  const activeDirty = Boolean(active && dirty[active.id]);
  const changesKnown = Boolean(active?.external || activeChanges);
  useEffect(() => {
    if (!active || !activeDirty || !changesKnown || raster) return;
    if (useFiles.getState().diffView[active.id] === undefined) files.setDiffView(active.id, pickedDiffView);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, activeDirty, changesKnown]);
  const pickDiffView = (view: DiffView) => {
    if (!active || view === diffView) return;
    files.setDiffView(active.id, tabDiffView(view, files.diffLayout, phone));
    trackDiffView(view);
  };
  // Markdown and SVG open on their rendered view ("markdown" names the view state of both).
  const previewKind = active ? previewKindOf(active.path) : undefined;
  const markdown = active && previewKind ? (files.mdView[active.id] ?? 'preview') : undefined;
  // While the changes show, the Markdown view buttons are not pressed; picking one leaves the changes.
  const mdView: MarkdownView | undefined = diffView === 'off' ? markdown : undefined;
  const toggleMdView = (target: EventTarget | null) => {
    // Ctrl+Shift+V is paste in a terminal: leave it alone there.
    if (!active || !markdown || (target instanceof Element && target.closest('.xterm'))) return false;
    // From the changes: back to the file's own view; else flip it.
    const next = diffView !== 'off' ? markdown : markdown === 'preview' ? 'edit' : 'preview';
    if (diffView !== 'off') pickDiffView('off');
    files.setMdView(active.id, next);
    trackMarkdownView(next, 'shortcut', previewKind);
  };
  useKeymapScope('files', { 'files.search': () => showSearch(), 'files.terminal': toggleTerminal, 'files.togglePreview': (e) => toggleMdView(e.target) });
  const previewKey = keymap.label('files.togglePreview');

  const checkoutLabel = (t: FileTab | undefined) => {
    if (!t) return 'main';
    const w = (git[t.projectId]?.worktrees ?? []).find((x) => x.path === t.root);
    return w ? shortBranch(w.branch) : 'main';
  };

  const editingAgents = info.editing.map((id) => agents[id]).filter((a): a is AgentSummary => Boolean(a));
  const editor = editingAgents[0];
  const editorWorktree = editor ? (git[editor.projectId]?.worktrees ?? []).find((w) => w.agentId === editor.id) : undefined;
  const viewingAgentCopy = Boolean(active && editorWorktree && editorWorktree.path === active.root);

  const ask = (sel: SelectionInfo) => {
    if (!active) return;
    if (active.external) {
      toast('This file is in none of your projects. Open its folder as a project to ask an agent about it.');
      return;
    }
    const base = active.path.split('/').pop() ?? active.path;
    const range = sel.endLine > sel.startLine ? `${sel.startLine}-${sel.endLine}` : `${sel.startLine}`;
    navigate('spawn', {
      projectId: active.projectId,
      context: [{ kind: 'file', path: active.path, title: sel.text ? `${base}:${range}` : base }],
    });
  };

  // package.json › a newer version's hint: Spawn opens with the upgrade goal, to start or edit first.
  const upgradeDependency = (u: UpgradeRequest, via: 'click' | 'menu') => {
    if (!active || active.external) return;
    trackDependencyUpgrade(u.bump, via);
    navigate('spawn', {
      projectId: active.projectId,
      goal: upgradeGoal(u),
      context: [{ kind: 'file', path: u.path, title: `${u.path.split('/').pop() ?? u.path} · ${u.name}` }],
    });
  };

  // A language-server problem (or all of the file's): Spawn opens with a goal to fix it, to start or edit first.
  const fixProblems = (root: string, path: string, list: LspDiagnostic[], via: 'row' | 'all' | 'editor' | 'editor_all') => {
    const projectId = projectForRoot(root, allProjects, agents, git);
    if (!list.length) return;
    if (!projectId) return toast('Fixing with an agent works inside a project. Open this folder as a project first.');
    trackProblemFix(via, worstSeverity(list), list.length);
    const base = path.split('/').pop() ?? path;
    const first = sortProblems(list)[0]!;
    navigate('spawn', {
      projectId,
      goal: problemsGoal(path, list),
      context: [{ kind: 'file', path, title: list.length === 1 ? `${base}:${first.range.start.line + 1}` : base }],
    });
  };

  const sendTo = editor
    ? {
        label: `Send to ${editor.title}`,
        run: async (sel: SelectionInfo) => {
          const lines = sel.endLine > sel.startLine ? `lines ${sel.startLine}-${sel.endLine}` : `line ${sel.startLine}`;
          const text = `Look at ${sel.path} ${lines}:\n\n\`\`\`\n${sel.text}\n\`\`\``;
          try {
            await oide.invoke('agents.send', { agentId: editor.id, message: { kind: 'text', text } });
            toast(`Sent the selection to ${editor.title}`, 'success');
          } catch (err) {
            toast(`Couldn't send: ${ipcErrorMessage(err)}`, 'error');
          }
        },
      }
    : undefined;

  const switchCheckout = (root: string) => {
    if (!active) return;
    files.setCheckout(active.projectId, root);
    files.openFile(active.projectId, root, active.path);
  };

  /** Where a tab's file lives: project·checkout (just the project on main), or the folder of a loose file. */
  const tabContext = (t: FileTab) => {
    if (t.external) return t.root;
    const co = checkoutLabel(t);
    const pName = allProjects.find((p) => p.id === t.projectId)?.name ?? t.projectId;
    return `${pName}${co !== 'main' ? `·${co}` : ''}`;
  };

  // Closing tabs with unsaved changes asks in the in-app dialog; `closeTabs` awaits the answer.
  const [unsavedAsk, setUnsavedAsk] = useState<{ files: UnsavedFile[]; answer: (choice: UnsavedChoice) => void }>();
  const unsavedAskRef = useRef(unsavedAsk);
  const askUnsaved = (tabs: FileTab[]) =>
    new Promise<UnsavedChoice>((resolve) => {
      // A second close while the dialog is up (not reachable by hand: it is modal) cancels the first.
      unsavedAskRef.current?.answer('cancel');
      const roots = new Set(tabs.map((t) => t.root));
      const ask = {
        files: tabs.map((t) => ({ id: t.id, path: t.path, context: roots.size > 1 ? tabContext(t) : undefined })),
        answer: (choice: UnsavedChoice) => {
          if (unsavedAskRef.current !== ask) return;
          unsavedAskRef.current = undefined;
          setUnsavedAsk(undefined);
          resolve(choice);
        },
      };
      unsavedAskRef.current = ask;
      setUnsavedAsk(ask);
    });

  // Close one or more tabs. With Auto save on, their pending saves are written first; asks once when
  // any of them still has unsaved changes (Auto save off, or the write failed): Save, Don't save or Cancel.
  const closeTabs = async (list: FileTab[]) => {
    const ids = list.map((t) => t.id);
    if (autoSaveOn() && list.some((t) => dirty[t.id])) await flushPendingSaves(ids).catch(() => {});
    const now = useFiles.getState().dirty;
    const unsaved = list.filter((t) => now[t.id]);
    if (unsaved.length && (await askUnsaved(unsaved)) === 'cancel') return;
    useFiles.getState().closeTabs(ids);
  };
  const closeTab = (t: FileTab) => void closeTabs([t]);

  // Tabs show the file name only; a dim hint (project·checkout, folder) only when names clash.
  const labels = tabLabels(files.tabs.map((t) => ({ id: t.id, path: t.path, context: tabContext(t) })));

  // Right-click (or the Menu key / Shift+F10) on a tab: Close, Close all to the right, Close all.
  const tabMenu = useContextMenu<FileTab>({ onOpen: (via) => trackContextMenuOpened('files_tab', via) });
  const tabMenuItems = (t: FileTab) => {
    const right = files.tabs.slice(files.tabs.findIndex((x) => x.id === t.id) + 1);
    return [
      ...(t.preview ? [{ id: 'keep-open', label: 'Keep open', onSelect: () => files.pinTab(t.id) }] : []),
      { id: 'close', label: 'Close', onSelect: () => closeTab(t) },
      { id: 'close-right', label: 'Close all to the right', disabled: right.length === 0, onSelect: () => void closeTabs(right) },
      { id: 'close-all', label: 'Close all', onSelect: () => void closeTabs(files.tabs) },
    ];
  };

  /** About the open file, not needed to edit it: at the right of the file bar, on a phone in the File activity sheet. */
  const statusDetails = active && status && (
    <>
      <LspStatusControl
        status={lspStatus}
        problems={problems}
        onNextProblem={() => {
          setActivityOpen(false);
          actionsRef.current?.nextProblem();
        }}
        onRestart={restartLsp}
        onInstall={installLsp}
      />
      {status.readOnly && <span>Read only</span>}
      <span className="font-mono">
        {mdView !== 'preview' && !status.image && `Ln ${status.line}, Col ${status.column}`}
        {status.language ? `${mdView !== 'preview' && !status.image ? ' · ' : ''}${active.path.endsWith('.json') ? 'JSON' : status.language}` : ''}
      </span>
      {diffView !== 'off' && status.against && (
        <span title={status.against === 'head' ? 'Uncommitted changes, against the last commit' : 'Everything this branch changed, against where it left its base branch'}>
          {status.against === 'head' ? 'vs last commit' : 'vs base branch'}
        </span>
      )}
    </>
  );
  /** A finger has no Ctrl+Z, Ctrl+F or Ctrl+S: the file bar has them while there is text to edit. */
  const editButtons = handheld && active && !raster && status && mdView !== 'preview';

  // A phone's toasts stand above the file bar, not on Save: a "Saved" would hide it.
  const fileBar = useRef<HTMLElement>(null);
  const barShown = phone && !browsing && Boolean(active) && !raster;
  useLayoutEffect(() => {
    if (!barShown) return;
    const root = document.documentElement.style;
    const stop = onResize([fileBar.current], () => root.setProperty('--toast-lift', `${fileBar.current?.offsetHeight ?? 0}px`));
    return () => {
      stop();
      root.removeProperty('--toast-lift');
    };
  }, [barShown]);

  return (
    <>
      <HeaderSlot name="actions">
        {/* A phone's top bar has no room for a second magnifier: Search in files is in the tree's header there. */}
        <Button variant="secondary" size={28} icon="search" className="phone:hidden touch:[&>kbd]:hidden" aria-pressed={searchOpen} aria-keyshortcuts="Control+Shift+F Meta+Shift+F" onClick={() => showSearch({ toggle: true })} kbd={searchKey || undefined}>
          Search
        </Button>
        <Button variant="secondary" size={28} icon="terminal" aria-pressed={terminalShown} aria-keyshortcuts="Control+`" disabled={!termHome && !terminalOpen} title={!termHome && !terminalOpen ? 'Add or open a project to start a terminal in it' : undefined} onClick={toggleTerminal} aria-label="Terminal" className="phone:[&>kbd]:hidden touch:[&>kbd]:hidden phone:min-w-10" kbd={terminalKey || undefined}>
          <span className="phone:hidden">Terminal</span>
        </Button>
      </HeaderSlot>
      {searchOpen && <SearchPanel checkouts={checkouts} currentProjectId={active?.projectId} onOpen={openMatch} onClose={() => setSearchOpen(false)} shown={browsing} />}
      {/* A phone keeps the tree behind the search, with a name that is being typed in it. */}
      {(!searchOpen || phone) && <TreePanel trees={trees} scoped={scope !== 'all'} onSearch={() => showSearch()} searchHint={searchKey} shown={browsing && !searchOpen} />}

      {/* Hidden behind the tree of a phone, not removed: the editor keeps its place. Parts of Monaco (the minimap) stay visible
          inside a hidden box, so it is see-through and `inert` too. */}
      <main
        className={`relative flex-1 ${MAIN_MIN_CLASS} min-h-0 flex flex-col`}
        inert={phone && browsing}
        style={phone && browsing ? { visibility: 'hidden', opacity: 0 } : undefined}
        // The terminal inside says the same of itself, after this.
        onPointerDownCapture={phone ? editorInFront : undefined}
        onFocusCapture={phone ? editorInFront : undefined}
      >
        <div className="flex items-stretch bg-chrome border-b border-line min-h-9">
          {phone && (
            <button
              type="button"
              aria-label={searchOpen ? 'Back to the search results' : 'Back to the file tree'}
              onClick={browse}
              className="shrink-0 min-w-11 min-h-11 inline-flex items-center gap-0.5 pl-1.5 pr-2.5 border-0 border-r border-line bg-transparent text-ink-2 text-[13px] cursor-pointer"
            >
              <Icon name="chevron-left" size={18} />
              {searchOpen ? 'Search' : 'Files'}
            </button>
          )}
          <div ref={tabStrip} role="tablist" aria-label="Open files" className={`flex min-w-0 overflow-x-auto ${phone ? 'flex-1 [scrollbar-width:none]' : ''}`}>
            {files.tabs.map((t) => {
              const selected = t.id === files.active;
              const { name: base, hint } = labels.get(t.id) ?? { name: t.path.split('/').pop() ?? t.path };
              const sep = t.root.includes('\\') ? '\\' : '/';
              const fullPath = `${t.root.replace(/[\\/]+$/, '')}${sep}${t.path.split('/').join(sep)}`;
              return (
                <div
                  key={t.id}
                  className={`group flex items-center shrink-0 border-t-2 ${selected ? 'border-accent bg-ground' : 'border-transparent'}`}
                  onContextMenu={tabMenu.bind(t).onContextMenu}
                  // Middle click closes the tab (mousedown is cancelled so it does not start autoscroll).
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  onAuxClick={(e) => {
                    if (e.button !== 1) return;
                    e.preventDefault();
                    closeTab(t);
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    id={`tab-${t.id}`}
                    aria-selected={selected}
                    aria-controls="files-editor"
                    title={t.preview ? `${fullPath}\nPreview: double-click to keep it open` : fullPath}
                    onClick={() => files.setActive(t.id)}
                    // A preview tab (italic) is kept open by a double click, like VS Code.
                    onDoubleClick={() => files.pinTab(t.id)}
                    onKeyDown={tabMenu.bind(t).onKeyDown}
                    className={`h-[34px] touch:h-11 phone:flex phone:items-center phone:max-w-40 phone:pl-3 pl-3.5 pr-1.5 border-0 bg-transparent font-mono text-[12px] whitespace-nowrap cursor-pointer ${selected ? 'text-ink' : 'text-ink-3 hover:text-ink-2'}`}
                  >
                    <span className={t.preview ? 'italic phone:truncate' : 'phone:truncate'}>{base}</span>
                    {t.preview && <span className="sr-only">, preview</span>}
                    {hint && <span className="ml-1.5 phone:truncate font-sans text-[11px] text-ink-3">{hint}</span>}
                    {dirty[t.id] && (
                      <span className="ml-1.5 text-warn" aria-label="unsaved changes">
                        ●
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={`Close ${base}`}
                    onClick={() => closeTab(t)}
                    className={`w-5 h-5 mr-2 touch:w-11 touch:h-11 touch:mr-0 touch:text-[18px] rounded-xs border-0 bg-transparent text-ink-3 text-[13px] leading-none cursor-pointer hover:bg-raised hover:text-ink ${selected ? 'opacity-100' : 'opacity-0 touch:opacity-100 group-hover:opacity-100 focus:opacity-100'}`}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
          {handheld && active && (
            <IconButton
              icon="more"
              iconSize={20}
              aria-label="Tab actions"
              aria-haspopup="menu"
              aria-expanded={tabMenu.open}
              className="self-center text-ink-2!"
              onClick={(e) => tabMenu.openFrom(e.currentTarget, active)}
            />
          )}
          {phone && (
            <button
              type="button"
              aria-label={`File activity${problems?.list.length ? `, ${problems.list.length} ${problems.list.length === 1 ? 'problem' : 'problems'}` : ''}`}
              aria-haspopup="dialog"
              onClick={() => setActivityOpen(true)}
              className="ml-auto shrink-0 min-w-11 min-h-11 px-2 inline-flex items-center justify-center gap-1 border-0 border-l border-line bg-transparent text-ink-2 cursor-pointer"
            >
              <Icon name="history" size={16} />
              {problems && problems.list.length > 0 && (
                <span aria-hidden="true" className={`font-mono text-[11px] font-semibold ${worstSeverity(problems.list) === 'error' ? 'text-bad' : 'text-warn'}`}>
                  {problems.list.length > 99 ? '99+' : problems.list.length}
                </span>
              )}
            </button>
          )}
          {tabMenu.target && tabMenu.menu(tabMenuItems(tabMenu.target), `Actions for ${tabMenu.target.path.split('/').pop()}`)}
        </div>

        {active && editor && (
          <Banner
            agent={editor}
            viewingAgentCopy={viewingAgentCopy}
            checkout={checkoutLabel(active)}
            onSwitch={() => switchCheckout(viewingAgentCopy ? (activeProject?.path ?? active.root) : (editorWorktree?.path ?? active.root))}
            canSwitch={Boolean(viewingAgentCopy ? activeProject : editorWorktree)}
          />
        )}

        <div id="files-editor" role="tabpanel" aria-labelledby={active ? `tab-${active.id}` : undefined} className="flex-1 min-h-0 flex flex-col">
          {active ? (
            <Suspense
              fallback={
                <div className="flex-1 flex items-center justify-center">
                  <Spinner label="Loading the editor" />
                </div>
              }
            >
              <EditorPane
                tabs={files.tabs}
                active={active}
                reveal={reveal}
                onStatus={setStatus}
                onDirty={files.setDirty}
                onAsk={ask}
                sendTo={sendTo}
                saveRef={saveRef}
                mdView={mdView}
                diff={diffView === 'off' ? undefined : { layout: diffView, ...(change?.oldPath ? { oldPath: change.oldPath } : {}), refresh: activeChanges }}
                onOpenFile={(path) =>
                  active.external
                    ? toast('Links between files work inside a project. Open this folder as a project to follow them.')
                    : files.openFile(active.projectId, active.root, path)
                }
                onOpenLocation={openLocation}
                actionsRef={actionsRef}
                onUpgradeDependency={upgradeDependency}
                onFixProblems={(root, path, list, all) => fixProblems(root, path, list, all ? 'editor_all' : 'editor')}
              />
            </Suspense>
          ) : (
            <EmptyState
              icon="file"
              title="Pick a file"
              description="Choose a file in the tree. A dot marks files an agent is changing."
              action={
                <Button variant="secondary" size={28} icon="file" onClick={() => void openFileDialog()}>
                  Open a file…
                </Button>
              }
              className="flex-1"
            />
          )}
        </div>
        {active && !(phone && raster) && (
          // The tab bar holds only the open files; everything else about the open file sits in this bar below it.
          <footer ref={fileBar} aria-label="File status" className="flex items-center gap-2 min-h-8 pl-2 phone:relative phone:px-1 phone:gap-1 phone:flex-wrap bg-chrome border-t border-line shrink-0 overflow-x-auto">
            {canDiff && (
              <div role="group" aria-label="Changes view" className="flex items-center gap-0.5 p-[2px] touch:py-0 rounded-md border border-line-2 bg-card shrink-0">
                {DIFF_VIEWS.filter((o) => (o.view !== 'off' || !markdown) /* Markdown leaves its changes through Preview / Edit */ && (o.view !== 'split' || !phone)).map((o) => (
                  <button
                    key={o.view}
                    type="button"
                    aria-pressed={diffView === o.view}
                    title={o.title}
                    onClick={() => pickDiffView(o.view)}
                    className={`inline-flex items-center justify-center gap-1.5 h-6 touch:h-11 touch:min-w-11 px-2 rounded-sm border-0 text-[11.5px] cursor-pointer ${diffView === o.view ? 'bg-selected text-ink' : 'bg-transparent text-ink-3 hover:text-ink-2'}`}
                  >
                    <Icon name={o.icon} size={13} />
                    {o.label}
                  </button>
                ))}
              </div>
            )}
            {markdown && (
              <div role="group" aria-label={previewKind === 'svg' ? 'SVG view' : 'Markdown view'} className="flex items-center gap-0.5 p-[2px] touch:py-0 rounded-md border border-line-2 bg-card shrink-0">
                {(
                  [
                    { view: 'preview', label: 'Preview', icon: 'eye', title: previewKind === 'svg' ? 'Show the image' : 'Show the rendered page' },
                    { view: 'edit', label: 'Edit', icon: 'pencil', title: previewKind === 'svg' ? 'Edit the source beside the image' : 'Edit the source beside the rendered page' },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.view}
                    type="button"
                    aria-pressed={mdView === o.view}
                    aria-keyshortcuts="Control+Shift+V Meta+Shift+V"
                    title={`${o.title}${previewKey ? ` (${previewKey})` : ''}`}
                    onClick={() => {
                      if (mdView === o.view) return;
                      if (diffView !== 'off') pickDiffView('off');
                      files.setMdView(active.id, o.view);
                      trackMarkdownView(o.view, 'button', previewKind);
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 h-6 touch:h-11 touch:min-w-11 px-2 rounded-sm border-0 text-[11.5px] cursor-pointer ${mdView === o.view ? 'bg-selected text-ink' : 'bg-transparent text-ink-3 hover:text-ink-2'}`}
                  >
                    <Icon name={o.icon} size={13} />
                    {o.label}
                  </button>
                ))}
              </div>
            )}
            {status && (
              <div className="flex items-center gap-2.5 phone:gap-0 ml-auto pr-3 phone:pr-0 text-[11.5px] text-ink-3 shrink-0">
                {!phone && statusDetails}
                {phone && status.readOnly && <span className="px-2">Read only</span>}
                {/* On a phone it would push the buttons about under the finger with every save. */}
                {autoSave && !status.autoSaveFailed && status.saving && (
                  <span role="status" className="phone:sr-only">
                    Saving…
                  </span>
                )}
                {editButtons && (
                  // The keyboard stays as it is: a press on a button does not take the focus.
                  <div role="group" aria-label="Edit" className="flex items-center" onMouseDown={(e) => e.preventDefault()}>
                    {diffView !== 'off' && <IconButton icon="agents" aria-label="Ask an agent about this" className="text-ink-2!" onClick={() => actionsRef.current?.ask()} />}
                    <IconButton icon="undo" aria-label="Undo" className="text-ink-2!" disabled={!status.canUndo} onClick={() => actionsRef.current?.undo()} />
                    <IconButton icon="search" aria-label="Find in this file" className="text-ink-2!" onClick={() => actionsRef.current?.find()} />
                  </div>
                )}
                {(editButtons || (dirty[active.id] && (!autoSave || status.autoSaveFailed))) && !(handheld && status.readOnly) && (
                  <button
                    type="button"
                    className="h-6 touch:h-11 px-2 touch:px-3 rounded-sm border border-line-3 bg-transparent text-ink text-[11.5px] touch:text-[13px] cursor-pointer hover:bg-raised disabled:opacity-50"
                    disabled={status.saving || !dirty[active.id]}
                    onMouseDown={(e) => handheld && e.preventDefault()}
                    onClick={() => void saveRef.current?.()}
                    aria-keyshortcuts="Control+S Meta+S"
                  >
                    {status.saving && !handheld ? 'Saving…' : 'Save'}
                  </button>
                )}
              </div>
            )}
          </footer>
        )}
        <TerminalDock newCwd={termHome?.cwd} newContext={termHome?.context} inFront={!phone || front === 'terminal'} behind={terminalBehind} onUse={phone ? terminalInFront : undefined} />
      </main>

      <ResizableAside
        panel={PANELS.filesActivity}
        aria-label="File activity"
        sheet={{ open: activityOpen && !browsing, onClose: () => setActivityOpen(false), title: 'File activity' }}
        className="flex flex-col gap-3 p-4 bg-panel border-l border-line box-border overflow-auto"
      >
        {phone && statusDetails && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-h-11 text-[12.5px] text-ink-3">{statusDetails}</div>}
        {active && problems && problems.list.length > 0 && (
          <ProblemsList
            list={problems.list}
            onOpen={(d) => {
              // On a phone the focus would open the keyboard over the line.
              setReveal({ tabId: active.id, line: d.range.start.line + 1, column: d.range.start.character, nonce: Date.now() + Math.random(), focus: !phone });
              setActivityOpen(false);
            }}
            onFix={active.external ? undefined : (list, all) => fixProblems(active.root, active.path, list, all ? 'all' : 'row')}
          />
        )}
        <h2 className={`m-0 ${SECTION_LABEL}`}>This file's history</h2>
        {!active && <span className="text-[12.5px] text-ink-3">Open a file to see who changed it.</span>}
        {active?.external && (
          <span className="text-[12.5px] text-ink-3 leading-normal">
            This file is in none of your projects, so it has no history, agents or mentions here. Open its folder as a project for those.
          </span>
        )}
        {active && !active.external && (
          <ul className="list-none m-0 p-0 flex flex-col gap-2.5 text-[12.5px] text-ink-2">
            {editingAgents.map((a) => {
              const w = (git[a.projectId]?.worktrees ?? []).find((x) => x.agentId === a.id);
              return (
                <li key={a.id} className="flex flex-col gap-0.5">
                  <a
                    href={`#focus/${a.id}`}
                    className="text-ink-2 no-underline hover:text-ink touch:min-h-11 touch:inline-flex touch:items-center"
                    onClick={(e) => {
                      e.preventDefault();
                      navigate('focus', { agentId: a.id });
                    }}
                  >
                    {a.title}
                  </a>
                  <span className="text-[11.5px] text-ink-3">
                    {NEEDS_YOU.has(a.status) ? 'waiting on you' : a.status === 'turn-ended' ? 'turn ended' : a.status === 'waiting-on-job' ? 'waiting on a job' : 'editing now'}
                    {w ? ` · worktree ${shortBranch(w.branch)}` : ''}
                  </span>
                </li>
              );
            })}
            {info.loading && <Spinner size={12} label="Loading history" />}
            {info.history.map((c, i) => (
              <li key={c.sha} className="flex flex-col gap-0.5" title={`${c.sha.slice(0, 7)} ${c.message}`}>
                <span>{commitAuthor(c)}</span>
                <span className="text-[11.5px] text-ink-3">
                  {i === info.history.length - 1 && info.history.length > 1 ? 'created' : `committed on ${checkoutLabel(active)}`} · {timeAgo(c.ts)}
                </span>
              </li>
            ))}
            {!info.loading && !info.history.length && !editingAgents.length && <li className="text-ink-3">No commits touch this file yet.</li>}
          </ul>
        )}
        {active && !active.external && (
          <>
            <h2 className={`m-0 mt-2 ${SECTION_LABEL}`}>Mentioned in</h2>
            {info.mentions.length === 0 ? (
              <span className="text-[12.5px] text-ink-3">No artifacts mention this file.</span>
            ) : (
              <ul className="list-none m-0 p-0 flex flex-col gap-1.5">
                {info.mentions.map((m) => (
                  <li key={m.id}>
                    <a
                      href={`#artifacts/${m.id}`}
                      className="text-[12.5px] text-ink-2 no-underline hover:text-ink touch:min-h-11 touch:inline-flex touch:items-center"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('artifacts', { artifactId: m.id });
                      }}
                    >
                      {m.title} · {m.kind}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <div className="flex-1" />
        <span className="text-[12px] text-ink-3 leading-normal">
          A full editor is here when you need it. Language servers come from extensions (the built-in Languages extension uses the servers installed on your PATH) and run for trusted projects.
        </span>
      </ResizableAside>
      <UnsavedChangesDialog files={unsavedAsk?.files} onSave={saveTabs} onChoice={(c) => unsavedAsk?.answer(c)} />
    </>
  );
}

function Banner({
  agent,
  viewingAgentCopy,
  checkout,
  onSwitch,
  canSwitch,
}: {
  agent: AgentSummary;
  viewingAgentCopy: boolean;
  checkout: string;
  onSwitch(): void;
  canSwitch: boolean;
}) {
  const waiting = NEEDS_YOU.has(agent.status);
  const ended = agent.status === 'turn-ended' || agent.status === 'waiting-on-job';
  const tone = waiting
    ? { bg: 'bg-warn-bg', border: 'border-warn-line', text: 'text-[#EBDDBF]', link: 'text-warn', dot: C.warn }
    : ended
      ? { bg: 'bg-card', border: 'border-line-2', text: 'text-ink-2', link: 'text-link', dot: C.ink3 }
      : { bg: 'bg-ok-bg-2', border: 'border-ok-line', text: 'text-[#C9E9DA]', link: 'text-ok-bright', dot: C.ok };
  return (
    <div role="status" className={`flex items-center gap-2.5 mt-3 mx-4 px-3 py-2.5 rounded-lg border flex-wrap ${tone.bg} ${tone.border}`}>
      <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0" style={{ background: tone.dot }} />
      <span className={`flex-1 min-w-[240px] ${tone.text}`}>
        {viewingAgentCopy ? (
          <>
            You're viewing the worktree of <b>{agent.title}</b>, which {ended ? 'changed' : 'is changing'} this file. Your edits go straight into its work.
          </>
        ) : (
          <>
            <b>{agent.title}</b> {ended ? 'changed this file in its worktree and its turn ended' : `is changing this file in its worktree${waiting ? ' and is waiting on you' : ''}`}. You're
            viewing{' '}
            <span className="font-mono text-[12px]">{checkout}</span>, so your edits won't clash.
          </>
        )}
      </span>
      {canSwitch && (
        <button type="button" onClick={onSwitch} className={`h-7 touch:h-11 px-2.5 rounded-sm border bg-transparent text-[12px] cursor-pointer hover:bg-raised ${tone.border} ${tone.text}`}>
          {viewingAgentCopy ? 'See main version' : "See agent's version"}
        </button>
      )}
      <a
        href={`#focus/${agent.id}`}
        className={`text-[12px] underline underline-offset-2 touch:min-h-11 touch:inline-flex touch:items-center ${tone.link}`}
        onClick={(e) => {
          e.preventDefault();
          navigate('focus', { agentId: agent.id });
        }}
      >
        Open agent
      </a>
    </div>
  );
}

/**
 * The open file's diagnostics, errors first; a click puts the cursor on the problem. "Fix with an
 * agent" (a row's agents icon, or the header's button for all of them) opens Spawn with a goal to fix it.
 */
function ProblemsList({ list, onOpen, onFix }: { list: LspDiagnostic[]; onOpen(d: LspDiagnostic): void; onFix?: ((list: LspDiagnostic[], all: boolean) => void) | undefined }) {
  const MAX = 100;
  const sorted = sortProblems(list);
  const SEV: Record<number, { icon: 'alert-circle' | 'warning' | 'info'; color: string; label: string }> = {
    1: { icon: 'alert-circle', color: C.bad, label: 'Error' },
    2: { icon: 'warning', color: C.warn, label: 'Warning' },
    3: { icon: 'info', color: C.review, label: 'Info' },
    4: { icon: 'info', color: C.ink3, label: 'Hint' },
  };
  return (
    <section aria-label="Problems" className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <h2 className={`m-0 flex-1 ${SECTION_LABEL}`}>
          Problems <span className="font-normal normal-case tracking-normal">({list.length})</span>
        </h2>
        {onFix && (
          <button
            type="button"
            onClick={() => onFix(list, true)}
            title={list.length > 1 ? `Start an agent to fix all ${list.length} problems of this file. You can edit its goal first.` : 'Start an agent to fix this problem. You can edit its goal first.'}
            className="inline-flex items-center gap-1 h-6 touch:h-11 px-1.5 -mr-1.5 rounded-sm border-0 bg-transparent text-[11.5px] text-link cursor-pointer hover:bg-raised hover:text-ink"
          >
            <Icon name="agents" size={13} />
            {list.length > 1 ? 'Fix all with an agent' : 'Fix with an agent'}
          </button>
        )}
      </div>
      <ul className="list-none m-0 p-0 flex flex-col">
        {sorted.slice(0, MAX).map((d, i) => {
          const sev = SEV[d.severity] ?? SEV[1]!;
          return (
            <li key={i} className="group relative flex items-start -mx-1.5">
              <button
                type="button"
                onClick={() => onOpen(d)}
                title={`${sev.label}: ${d.message}${d.source ? ` (${d.source}${d.code ? ` ${d.code}` : ''})` : ''}`}
                className={`w-full flex items-start touch:items-center gap-1.5 px-1.5 py-1 touch:min-h-11 rounded-sm border-0 bg-transparent text-left text-[12px] text-ink-2 cursor-pointer hover:bg-raised hover:text-ink ${onFix ? 'pr-8 touch:pr-12' : ''}`}
              >
                <span aria-hidden="true" className="mt-[2px] shrink-0" style={{ color: sev.color }}>
                  <Icon name={sev.icon} size={12} />
                </span>
                <span className="sr-only">{sev.label}: </span>
                <span className="flex-1 min-w-0 line-clamp-2 break-words">{d.message}</span>
                <span className="shrink-0 font-mono text-[11px] text-ink-3">Ln {d.range.start.line + 1}</span>
              </button>
              {onFix && list.length > 1 && (
                <button
                  type="button"
                  onClick={() => onFix([d], false)}
                  aria-label={`Fix with an agent: ${sev.label.toLowerCase()} on line ${d.range.start.line + 1}`}
                  title="Fix this problem with an agent"
                  className="absolute right-0.5 top-0.5 w-6 h-6 touch:right-0 touch:top-0 touch:w-11 touch:h-11 touch:opacity-100 touch:bg-transparent inline-flex items-center justify-center rounded-sm border-0 bg-raised text-ink-3 cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-ink"
                >
                  <Icon name="agents" size={13} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {list.length > MAX && <span className="text-[11.5px] text-ink-3">Showing the first {MAX}.</span>}
    </section>
  );
}

function markerFor(a: AgentSummary): Marker {
  if (NEEDS_YOU.has(a.status)) return { agentId: a.id, color: C.warn, title: `Being edited by ${a.title} (waiting on you)` };
  if (a.status === 'ready-for-review') return { agentId: a.id, color: C.review, title: `Ready for review: ${a.title}` };
  if (a.status === 'turn-ended') return { agentId: a.id, color: C.ink3, title: `Changed by ${a.title} (turn ended)` };
  if (a.status === 'waiting-on-job') return { agentId: a.id, color: C.ink3, title: `Changed by ${a.title} (waiting on a job)` };
  return { agentId: a.id, color: C.ok, title: `Being edited by ${a.title}` };
}

function projectForRoot(
  root: string,
  projects: Project[],
  agents: Record<string, AgentSummary>,
  git: ReturnType<typeof useGit.getState>['byProject'],
): string | undefined {
  const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
  const r = norm(root);
  return (
    projects.find((p) => norm(p.path) === r)?.id ??
    Object.values(agents).find((a) => a.worktreePath && norm(a.worktreePath) === r)?.projectId ??
    Object.entries(git).find(([, g]) => g.worktrees.some((w) => norm(w.path) === r))?.[0]
  );
}

/** History, editing agents and mentions for the open file. */
function useFileInfo(tab: FileTab | undefined) {
  const [state, setState] = useState<{ history: CommitInfo[]; editing: string[]; mentions: ArtifactMeta[]; loading: boolean }>({
    history: [],
    editing: [],
    mentions: [],
    loading: false,
  });
  useEffect(() => {
    if (!tab) return;
    if (tab.external) {
      setState({ history: [], editing: [], mentions: [], loading: false });
      return;
    }
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, history: [], editing: [], mentions: [] }));
    void Promise.all([
      invokeOr('files.history', { root: tab.root, path: tab.path }, [] as CommitInfo[]).catch(() => [] as CommitInfo[]),
      invokeOr('files.editingAgents', { path: joinPath(tab.root, tab.path) }, [] as string[]).catch(() => [] as string[]),
      invokeOr('files.mentionedIn', { root: tab.root, path: tab.path }, [] as ArtifactMeta[]).catch(() => [] as ArtifactMeta[]),
    ]).then(([history, editing, mentions]) => {
      if (!cancelled) setState({ history, editing, mentions, loading: false });
    });
    const off = oide.on('agents.summary', () => {
      void invokeOr('files.editingAgents', { path: joinPath(tab.root, tab.path) }, [] as string[])
        .then((editing) => !cancelled && setState((s) => (s.editing.join() === editing.join() ? s : { ...s, editing })))
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [tab]);
  return state;
}
