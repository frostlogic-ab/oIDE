/**
 * The Wall: Mission Control main screen (docs/wiki/raw/design/Main.dc.html).
 * Page: docs/wiki/pages/screen-wall.md.
 *
 * Line / Tiles / Archived (N) switch the view; it opens on the Line, or on Tiles when that was picked last. The Projects
 * sidebar (scope switcher, New project) is beside every view. Tiles: filter chips · one tile per agent ·
 * (work that lands in a repository: artifact agents live in their artifact's Agent panel, `onWall`) ·
 * search box · Artifacts / Marketplace teasers. Archived shows finished, merged and discarded agents as a list.
 * Line (./line/LineView.tsx, ADR 0067): one row per agent in five columns, with a project picker in the bar as well.
 * On a phone the sidebar is a sheet: the Projects button in the bar opens it, in place of the title and the Line's picker.
 * Keys, on tiles and rows alike: J / K move between agents, N jumps to the next one that needs you, / searches, Enter
 * opens Focus, Y / D answer the focused agent's permission prompt (Y first shows all of one that is cut off), Esc unpins a status chip of the line, then clears the selection.
 *
 * Re-render budget: this component subscribes to the visible id list and the counts (both
 * shallow-compared), so an activity line on one agent re-renders only that agent's tile.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AgentSummary, Scope } from '@oide/protocol';
import { Button, EmptyState, FilterChip, Icon, Menu, SegmentedControl, TextField, cn, isTouch } from '@oide/ui';
import { lineOrder, lineStepOf } from '../../lib/line';
import { trackWallSearch } from '../../lib/telemetry';
import { MAIN_MIN_CLASS } from '../../lib/panels';
import { usePhone } from '../../lib/phone';
import { useKeymapScope } from '../../lib/useKeymap';
import { nextNeedsYou, onWall, stepAgent, useAgents } from '../../stores/agents';
import { useArchive } from '../../stores/archive';
import { projectName, useProjects } from '../../stores/projects';
import { navigate, useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { toast } from '../../stores/ui';
import { answerPermission } from './actions';
import { AgentTile, focusTile, tileDomId } from './components/AgentTile';
import { ArchivedList } from './components/ArchivedList';
import { ArtifactsAside } from './components/ArtifactsAside';
import { CompactDialog } from './components/CompactDialog';
import { openOnTile, WholeRequestDialog } from './components/WholeRequest';
import { ChecksListHeldBanners } from './components/ChecksListHeld';
import { LineAlarmBanners } from './components/LineAlarms';
import { ProjectSidebar, openProject } from './components/ProjectSidebar';
import { openNewProject } from '../../stores/newProject';
import { tipShowsAll } from '../../components/LineRow';
import { NoCliNotice } from '../../components/CliNotReady';
import { OnceTip } from '../../components/OnceTip';
import { useShortcutLabel } from '../../lib/useKeymap';
import { LineSentence } from './line/LineSentence';
import { LineView } from './line/LineView';
import { useLineHistory } from './line/useLineHistory';
import { allowedFromTile, filterCounts, inWallView, matchesFilter, queryWords } from './logic';
import { pickView } from './startView';
import { seenOf, useWall, type WallFilter, type WallView } from './wallState';

/** Wait this long after the last keystroke before counting a search as used. */
const SEARCH_TRACK_MS = 1500;

/** Goes to a new agent; by touch to the middle of the page, because at the lower edge a toast lies over it. */
const showNew = (id: string) => requestAnimationFrame(() => focusTile(id, isTouch() ? 'center' : 'nearest'));

const FILTERS: Array<{ id: WallFilter; label: string; tone?: 'warn' }> = [
  { id: 'all', label: 'All' },
  { id: 'needs', label: 'Needs you', tone: 'warn' },
  { id: 'running', label: 'Running' },
  { id: 'review', label: 'Review' },
];

/** The agents a view shows, in the order J and K walk them. The line has no filter chips: its columns sort by step. */
function shownAgents(agents: Pick<ReturnType<typeof useAgents.getState>, 'byId' | 'order'>, what: { line: boolean; filter: WallFilter } & Parameters<typeof inWallView>[1]): AgentSummary[] {
  const all = agents.order.map((id) => agents.byId[id]).filter((a) => inWallView(a, what));
  return what.line ? lineOrder(all) : all.filter((a) => matchesFilter(a, what.filter));
}

/** Visible agents in display order (scope + filter + search), read at call time for key handlers. Artifact agents are never on the Wall. */
function visibleAgents(): AgentSummary[] {
  const { filter, query, view } = useWall.getState();
  return shownAgents(useAgents.getState(), { line: view === 'line', filter, scope: useScope.getState().scope, words: queryWords(query), projects: useProjects.getState().list });
}

/** N: the next agent that needs you, after the focused one. Widens the filter if it hides them. */
export function jumpToNextNeedsYou(): boolean {
  const focused = useWall.getState().focusedId ?? undefined;
  let next = nextNeedsYou(visibleAgents(), focused);
  if (!next && useWall.getState().view !== 'line' && useWall.getState().filter !== 'all') {
    useWall.getState().setFilter('all');
    next = nextNeedsYou(visibleAgents(), focused);
  }
  if (!next) {
    toast(queryWords(useWall.getState().query).length ? 'No matching agent needs you right now' : 'No agent needs you right now');
    return false;
  }
  const id = next.id;
  requestAnimationFrame(() => focusTile(id));
  useWall.getState().setFocused(id);
  return true;
}

export default function WallScreen() {
  const scope = useScope((s) => s.scope);
  const filter = useWall((s) => s.filter);
  const query = useWall((s) => s.query);
  const view = useWall((s) => s.view);
  const archiveQuery = useWall((s) => s.archiveQuery);
  const archivedCount = useArchive((s) => (s.countScope === scope ? s.count : undefined));
  const loadError = useAgents((s) => s.loadError);
  const agentsLoading = useAgents((s) => s.loading);
  const projects = useProjects((s) => s.list);
  const projectsLoaded = useProjects((s) => s.loaded);
  const words = queryWords(query);
  const line = view === 'line';
  const archived = view === 'archived';
  const ids = useAgents(useShallow((s) => shownAgents(s, { line, filter, scope, words, projects }).map((a) => a.id)));
  // Landed work is archived, so `ids` never has it; the Line shows it all the same.
  const landed = useLineHistory(useShallow((s) => (line ? (s.landed ?? []) : [])));
  const hasLanded = landed.some((a) => scope === 'all' || a.projectId === scope);
  const landedShown = landed.some((a) => inWallView(a, { scope, words, projects }));
  const searchRef = useRef<HTMLInputElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const keys = {
    next: useShortcutLabel('agent.next'),
    prev: useShortcutLabel('agent.prev'),
    needs: useShortcutLabel('agent.nextNeedsYou'),
    allow: useShortcutLabel('permission.allow'),
    deny: useShortcutLabel('permission.deny'),
    help: useShortcutLabel('shortcuts.show'),
  };
  const archiveSearchRef = useRef<HTMLInputElement>(null);
  const counts = useAgents(
    useShallow((s) => filterCounts(s.order.map((id) => s.byId[id]!).filter((a) => a && onWall(a) && (scope === 'all' || a.projectId === scope)))),
  );
  const firstHighlighted = useWall((s) => (s.highlightTakesFocus ? Object.keys(s.highlighted)[0] : undefined));

  useEffect(() => {
    if (firstHighlighted) showNew(firstHighlighted);
  }, [firstHighlighted]);

  // A new agent soon leaves Queued, and its row is then a new one further down the page. By touch the page goes there too,
  // until the person touches it.
  useEffect(() => {
    if (!firstHighlighted || !isTouch()) return;
    const stepIn = (s: ReturnType<typeof useAgents.getState>) => {
      const a = s.byId[firstHighlighted];
      return a && lineStepOf(a);
    };
    let step = stepIn(useAgents.getState());
    const stop = useAgents.subscribe((s) => {
      const next = stepIn(s);
      if (next === step) return;
      step = next;
      showNew(firstHighlighted);
    });
    window.addEventListener('pointerdown', stop, { capture: true, once: true });
    return () => {
      stop();
      window.removeEventListener('pointerdown', stop, { capture: true });
    };
  }, [firstHighlighted]);

  // The "Archived (N)" count for this scope.
  useEffect(() => {
    void useArchive.getState().refreshCount(scope);
  }, [scope]);

  // Push the scope after the first commit: child effects run before App's, and the newest scope
  // wins, so pushing on mount would let App's global N (open Focus) shadow the Wall's N.
  const [keysReady, setKeysReady] = useState(false);
  useEffect(() => setKeysReady(true), []);

  useKeymapScope('wall', {
    // Only a search box that is on screen takes focus; never leave a pending request behind (it
    // would steal focus later, when the box shows up).
    'wall.search': () => {
      if (!searchRef.current) return false;
      searchRef.current.focus();
      searchRef.current.select();
    },
    'agent.next': () => {
      const a = stepAgent(visibleAgents(), useWall.getState().focusedId ?? undefined, 1);
      if (a) focusTile(a.id);
    },
    'agent.prev': () => {
      const a = stepAgent(visibleAgents(), useWall.getState().focusedId ?? undefined, -1);
      if (a) focusTile(a.id);
    },
    'agent.nextNeedsYou': () => {
      jumpToNextNeedsYou();
    },
    'permission.allow': (e) => answerFocused('allow', e.repeat),
    'permission.deny': () => answerFocused('deny'),
    'view.back': () => {
      if (line && useWall.getState().pinned) return useWall.setState({ pinned: null, pointed: null });
      if (!useWall.getState().focusedId) return false;
      useWall.getState().setFocused(null);
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest('[data-agent-id]')) active.blur();
    },
  }, { enabled: keysReady && !archived });
  // Archived view: "/" goes to that view's own search box.
  useKeymapScope('wall-archived', {
    'wall.search': () => {
      if (!archiveSearchRef.current) return false;
      archiveSearchRef.current.focus();
      archiveSearchRef.current.select();
    },
  }, { enabled: keysReady && archived });

  const title = line ? 'The line' : scope === 'all' ? 'All agents' : projectName(projects, scope);
  const noProjects = projectsLoaded && projects.length === 0;

  const phone = usePhone();
  const [projectsOpen, setProjectsOpen] = useState(false);
  const closeProjects = useCallback(() => setProjectsOpen(false), []);
  // Spawn lies over this screen, which stays mounted: the new agent's tile must not come back under the sheet.
  const onScreen = useRouter((s) => s.route.screen === 'wall');
  useEffect(() => {
    if (!onScreen) closeProjects();
  }, [onScreen, closeProjects]);

  // Search box: "/" and the "Search agents" command focus it; Esc clears the text and leaves it.
  const searchShown = !noProjects && !archived && (counts.all > 0 || hasLanded);
  const searchPending = useWall((s) => s.searchFocusPending);
  const agentsLoaded = useAgents((s) => s.loaded);
  useEffect(() => {
    // The Archived view has its own box; a request made for the Active one must not wait for it. Nor
    // does one made when there is nothing to search: the first tile to appear later must not take focus.
    if (searchPending && (archived || (agentsLoaded && projectsLoaded && !searchShown))) useWall.getState().requestSearchFocus(false);
    if (!searchPending || !searchShown) return;
    useWall.getState().requestSearchFocus(false);
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [searchPending, searchShown, archived, agentsLoaded, projectsLoaded]);
  useEffect(() => () => useWall.getState().requestSearchFocus(false), []);

  // Usage: how many tiles a search found, once the user stops typing (never the text itself). At
  // most once per distinct query per visit, and never for a query the Wall restored on mount.
  const found = useRef({ results: ids.length, total: counts.all });
  found.current = { results: ids.length, total: counts.all };
  const userTyped = useRef(false);
  const tracked = useRef(new Set<string>());
  useEffect(() => {
    const key = queryWords(query).join(' ');
    if (!key || !userTyped.current || tracked.current.has(key)) return;
    const t = setTimeout(() => {
      tracked.current.add(key);
      trackWallSearch(found.current.results, found.current.total);
    }, SEARCH_TRACK_MS);
    return () => clearTimeout(t);
  }, [query]);

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      useWall.getState().setQuery('');
      e.currentTarget.blur();
    } else if ((e.key === 'Enter' || e.key === 'ArrowDown') && ids[0]) {
      e.preventDefault();
      focusTile(ids[0]);
    }
  };
  const viewOptions: Array<{ value: WallView; label: string }> = [
    { value: 'line', label: 'Line' },
    { value: 'active', label: 'Tiles' },
    { value: 'archived', label: archivedCount === undefined ? 'Archived' : `Archived (${archivedCount})` },
  ];

  const notices = (
    <>
      {/* A failed agents.list never looks like an empty Wall (it retries with backoff in stores/agents). */}
      {loadError && !archived && (
        <div role="alert" className="flex items-center gap-3 px-3.5 py-2.5 rounded-lg border border-bad-line bg-bad-bg text-[12.5px] text-ink-2">
          <span className="flex-1 min-w-0">
            <span className="text-bad font-semibold">Couldn't load your agents from oIDE.</span> They keep running in the background. {loadError}
            {agentsLoading ? ' Retrying…' : ''}
          </span>
          <Button disabled={agentsLoading} onClick={() => void useAgents.getState().load()}>
            Retry
          </Button>
        </div>
      )}

      {/* Nothing here yet and no CLI can run an agent: say so before a task is written. */}
      {!archived && !loadError && counts.all === 0 && !hasLanded && <NoCliNotice />}

      {/* One alarm for the line: agents held because they failed in the same test files (verification.md). */}
      {(line || (!archived && (filter === 'all' || filter === 'needs'))) && <LineAlarmBanners scope={scope} />}
      {/* One notice per project whose checks list changed: its held agents count once (verification.md). */}
      {(line || (!archived && (filter === 'all' || filter === 'needs'))) && <ChecksListHeldBanners scope={scope} />}
    </>
  );
  const noMatch = (
    <div className={cn('flex items-center gap-3 text-[12.5px] text-ink-3', !line && 'py-6')} role="status">
      {words.length ? <span className="min-w-0 break-words">No agents match &ldquo;{query.trim()}&rdquo;</span> : 'No agents match this filter.'}
      {words.length > 0 && <Button onClick={() => useWall.getState().setQuery('')}>Clear search</Button>}
      {filter !== 'all' && !line && <Button onClick={() => useWall.getState().setFilter('all')}>Show all</Button>}
    </div>
  );

  return (
    <>
      <ProjectSidebar sheet={{ open: projectsOpen, onClose: closeProjects }} />
      <AgentsMain line={line}>
        {/* One row while it fits: the title and the search box give way first, then the search and Spawn go to a second row. */}
        <div className={cn('flex flex-wrap items-center min-w-0 min-h-8 shrink-0', line ? 'gap-3 px-5 py-3 @max-[705px]/wall:px-4 phone:gap-2' : 'gap-2')}>
          {/* On a phone the Projects button says it. */}
          <h1 className={phone && !noProjects ? 'sr-only' : cn('m-0 text-[18px] font-semibold tracking-[-0.01em]', line ? 'shrink-0' : 'min-w-0 basis-0 grow max-w-max truncate')}>{title}</h1>
          {phone && !noProjects && <ProjectsButton open={projectsOpen} onOpen={() => setProjectsOpen(true)} />}
          {!noProjects && (
            <div ref={viewRef} className="shrink-0 flex">
              <SegmentedControl label="Show agents" options={viewOptions} value={view} onChange={pickView} size={26} className="shrink-0" />
            </div>
          )}
          {line && !noProjects && !phone && <ProjectPicker />}
          {line && !noProjects && <LineSentence scope={scope} />}
          {archived && (
            <TextField
              ref={archiveSearchRef}
              label="Search archived agents"
              hideLabel
              type="search"
              size={28}
              placeholder="Search by title"
              value={archiveQuery}
              onChange={(e) => useWall.getState().setArchiveQuery(e.target.value)}
              containerClassName="w-[240px] shrink min-w-[140px] phone:w-[140px] phone:grow"
              autoComplete="off"
            />
          )}
          <div role="group" aria-label="Filter" className={cn('flex gap-1.5 flex-wrap shrink-0 phone:shrink phone:gap-x-1', (counts.all === 0 || view !== 'active') && 'hidden')}>
            {FILTERS.map((f) => (
              <FilterChip key={f.id} selected={filter === f.id} tone={f.tone} onClick={() => useWall.getState().setFilter(f.id)}>
                {f.label} · {counts[f.id]}
              </FilterChip>
            ))}
          </div>
          <div className={cn('grow flex items-center justify-end gap-2', archived && 'phone:grow-0')}>
            {searchShown && (
              <div className="relative w-[120px] grow max-w-[220px] phone:max-w-none">
                <TextField
                  ref={searchRef}
                  label="Search agents"
                  hideLabel
                  type="search"
                  size={28}
                  placeholder="Search agents"
                  value={query}
                  onChange={(e) => {
                    userTyped.current = true;
                    useWall.getState().setQuery(e.target.value);
                  }}
                  onKeyDown={onSearchKey}
                  className="w-full pr-7 touch:pr-11 [&::-webkit-search-cancel-button]:hidden"
                  autoComplete="off"
                  spellCheck={false}
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search text"
                    onClick={() => {
                      useWall.getState().setQuery('');
                      searchRef.current?.focus();
                    }}
                    className="absolute right-1 touch:right-0 top-1/2 -translate-y-1/2 w-6 h-6 touch:w-11 touch:h-11 inline-flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 hover:text-ink hover:bg-raised"
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
            )}
            {/* Spawn needs a project: with none open, the empty state offers the New project options instead. */}
            {!noProjects && (
              <Button variant="primary" size={32} icon="plus" className="text-[13px]! px-3! rounded-md! shrink-0" onClick={() => navigate('spawn', scope === 'all' ? {} : { projectId: scope })}>
                {line ? 'Spawn agents' : 'Spawn agent'}
              </Button>
            )}
          </div>
        </div>

        {line ? (
          // The line's page does not scroll while it is wide: many notices scroll in their own box, so the columns keep their room.
          <div className="shrink-0 max-h-1/2 overflow-y-auto flex flex-col gap-2.5 px-5 pb-3 empty:hidden @max-[705px]/wall:max-h-none @max-[705px]/wall:px-4">
            {notices}
            {(counts.all > 0 || hasLanded) && ids.length === 0 && !landedShown && words.length > 0 && noMatch}
          </div>
        ) : (
          notices
        )}

        {archived ? (
          <ArchivedList scope={scope} />
        ) : noProjects && counts.all === 0 ? (
          <EmptyState
            icon="folder"
            title="Start a project"
            description="A project is a git repository. Open one you have, clone one, or create a new one. Every agent you spawn in it gets its own worktree and branch, so agents never edit the same files on disk."
            className="flex-1"
            action={
              <div className="flex gap-2 flex-wrap justify-center">
                <Button variant="primary" size={32} icon="folder" onClick={() => openNewProject('open')}>
                  Open folder
                </Button>
                <Button size={32} icon="branch" onClick={() => openNewProject('clone')}>
                  Clone repository
                </Button>
                <Button size={32} icon="plus" onClick={() => openNewProject('create')}>
                  New repository
                </Button>
              </div>
            }
          />
        ) : counts.all === 0 && loadError ? null : counts.all === 0 && !hasLanded ? (
          <EmptyState
            icon="agents"
            title="No agents yet"
            description="Spawn an agent with a goal. Each agent is your own claude CLI, running in its own git worktree."
            className="flex-1"
            action={
              <div className="flex gap-2 flex-wrap justify-center">
                <Button variant="primary" size={32} icon="plus" onClick={() => navigate('spawn', scope === 'all' ? {} : { projectId: scope })}>
                  Spawn agent
                </Button>
                <Button size={32} onClick={openProject}>
                  New project
                </Button>
              </div>
            }
          />
        ) : line ? (
          <LineView scope={scope} query={query} />
        ) : ids.length === 0 ? (
          noMatch
        ) : (
          <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(300px,1fr))] phone:grid-cols-1 content-start">
            {ids.map((id) => (
              <TileSlot key={id} agentId={id} />
            ))}
          </div>
        )}
      </AgentsMain>
      {!line && <ArtifactsAside />}
      <CompactDialog />
      <WholeRequestDialog />
      <OnceTip id="wall.keyboard" byTouch={null} anchorRef={viewRef} when={!archived && counts.all >= 2} placement="bottom" width={300} title="Triage from the keyboard">
        {keys.next} / {keys.prev} move between agents, {keys.needs} jumps to the next one that needs you, {keys.allow} / {keys.deny}{' '}
        allow or deny its request, Enter opens it. Press {keys.help} for every shortcut.
      </OnceTip>
      <OnceTip id="wall.archived" anchorRef={viewRef} when={!archived && (archivedCount ?? 0) > 0} placement="bottom" title="Finished agents move here">
        Agents you merge, discard or archive go to Archived, with their transcript, branch and changes. Unarchive one to
        put it back with the others.
      </OnceTip>
    </>
  );
}

/**
 * The main area. Around the line it is a size container (`@container/wall`, see line/LineView.tsx): in a narrow or zoomed
 * window the whole page scrolls. One tree for every view, so the view switch keeps the keyboard focus.
 *
 * It keeps the 360px of Tiles (`MAIN_MIN_WIDTH`), so the Projects sidebar shrinks first. Where even the sidebar's 200px
 * minimum leaves less (1100px at 200% zoom), the line takes what is left instead of being cut off at the right. On a phone
 * the sidebar is a sheet, and every view has the whole width.
 */
function AgentsMain({ line, children }: { line: boolean; children: ReactNode }) {
  return (
    <div className={line ? '@container/wall flex-1 min-w-[min(360px,calc(100%-200px))] phone:min-w-0 flex' : 'contents'}>
      <main
        // `relative`: the title a phone does not show is `sr-only`, and would make the page itself scroll.
        className={cn('flex-1 flex flex-col box-border phone:relative', line ? 'min-w-0 overflow-hidden @max-[705px]/wall:overflow-y-auto' : cn(MAIN_MIN_CLASS, 'overflow-y-auto gap-3.5 px-5 py-[18px] phone:px-3 phone:py-3'))}
        aria-label="Agents"
      >
        {children}
      </main>
    </div>
  );
}

/** Resolves the project name for a tile without making the grid depend on every agent. */
function TileSlot({ agentId }: { agentId: string }) {
  const projectId = useAgents((s) => s.byId[agentId]?.projectId);
  const name = useProjects((s) => projectName(s.list, projectId));
  return <AgentTile agentId={agentId} projectName={name} />;
}

/** On a phone, in the bar: the chosen project, and the way to the Projects sheet. */
function ProjectsButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const name = useScopeName();
  return (
    <Button size={32} aria-label={`Projects: ${name}`} aria-haspopup="dialog" aria-expanded={open} onClick={onOpen} className="grow basis-28 min-w-0">
      <span className="grow truncate text-left">{name}</span>
      <Icon name="chevron-down" size={12} className="shrink-0 text-ink-3" />
    </Button>
  );
}

function useScopeName(): string {
  const projects = useProjects((s) => s.list);
  const scope = useScope((s) => s.scope);
  return scope === 'all' ? 'All projects' : projectName(projects, scope);
}

/** The project switch in the line's bar: the same shared scope as the Projects sidebar, so the two always agree, and Files and Source control follow. */
function ProjectPicker() {
  const projects = useProjects((s) => s.list);
  const scope = useScope((s) => s.scope);
  const name = useScopeName();
  const pick = (to: Scope) => void useScope.getState().setScope(to);
  return (
    <Menu
      label={`Project: ${name}`}
      triggerTitle="Scopes the line, Files and Source control"
      className="shrink min-w-0"
      triggerClassName="min-w-0 max-w-[200px]"
      trigger={
        <>
          <span className="truncate">{name}</span>
          <Icon name="chevron-down" size={12} className="text-ink-3" />
        </>
      }
      items={[
        { id: 'all', label: 'All projects', checked: scope === 'all', onSelect: () => pick('all') },
        ...projects.map((p) => ({ id: `project:${p.id}`, label: p.name, checked: scope === p.id, onSelect: () => pick(p.id) })),
      ]}
    />
  );
}

/**
 * Y and D. Y allows only a request whose whole text is, or was, on screen; otherwise it shows all of it, and the next Y
 * allows. `held`: the key repeats, which must not turn the first press into the second.
 */
function answerFocused(choice: 'allow' | 'deny', held = false): boolean | void {
  const { focusedId: id, view, read } = useWall.getState();
  // On the line, only for a row that is there to see: a search or another project can hide the focused one.
  if ((view === 'line' || choice === 'allow') && !visibleAgents().some((a) => a.id === id)) return false;
  const agent = id ? useAgents.getState().byId[id] : undefined;
  const req = agent?.status === 'needs-permission' ? agent.pendingPermission : undefined;
  if (!agent || !req) return false;
  // An agent start is allowed only where its whole goal is shown (ADR 0027).
  if (choice === 'allow' && !allowedFromTile(req)) return false;
  if (held) return;
  if (choice === 'allow' && view === 'line' && !tipShowsAll(document.getElementById(tileDomId(agent.id)), req.requestId)) return read({ agentId: agent.id, requestId: req.requestId });
  if (choice === 'allow' && view !== 'line' && !seenOf(useWall.getState(), agent.id, req.requestId)) return openOnTile(agent.id, req.requestId);
  void answerPermission(agent.id, req, choice);
}
