/**
 * Autopilot (wiki screen-autopilot.md): the line an approved card goes through to a merge, drawn as blocks and
 * arrows from `lineGraph(settings, { projectId })`, for the window's project scope. It reads the live settings
 * store, so a change made in Settings (or another window) redraws it at once; nothing new is stored. The selected
 * stage, the inspector's tab, the past runs' range and who started them live in the route.
 *
 * Past runs (`autopilot.runs`) put counts and times on the stages and edges; they load again on a change of range,
 * project or starter, on `autopilot.changed` and when an agent is archived, the previous numbers staying, dimmed,
 * meanwhile. Live agents (the agents store, `lineNodeOf`) show as markers on their stage.
 *
 * Under the heading, whether Autopilot is on for the scope's boards, and why it waits (`BoardStates.tsx`).
 *
 * The Runs tab (`RunsTab`) lists those runs, filtered by a stage (`through`) or an edge (`took`) from the graph; the
 * selected run (`runId`, pushed so Back and Forward step through runs) is traced on the line (`runTrace`).
 *
 * The Changes tab (`Compare.tsx`) lists the line's setting changes; the chosen one (`change`, pushed) compares equal
 * spans before and after it: the stages and edges read "before → after" and the changed stage is outlined.
 *
 * On a phone (wiki screen-autopilot.md › On a phone) the line is one column (`LineColumn`) that scrolls with the heading,
 * and the inspector a sheet over it, opened by a tap on a stage or by Runs and changes.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { LINE_CHANGE_STAGE, LINE_EDGES, lineGraph, type AutopilotRuns, type LineChange, type LineNode, type UsageRange } from '@oide/protocol';
import { Button, SegmentedControl, Spinner, cn, isPhone } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { MAIN_MIN_CLASS } from '../../lib/panels';
import { usePhone } from '../../lib/phone';
import { trackLineCompared } from '../../lib/telemetry';
import { useAgents } from '../../stores/agents';
import { openNewProject } from '../../stores/newProject';
import { useProjects } from '../../stores/projects';
import { navigate, useRouter, type ScreenParams } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { changeKey, compareRuns } from './changes';
import { BoardStates, WhyNoRuns, useOnBoards } from './BoardStates';
import { ChangesTab, CompareBanner, useCompare, useLineChanges } from './Compare';
import { Inspector, type InspectorTab } from './Inspector';
import { LineColumn } from './LineColumn';
import { LineGraph } from './LineGraph';
import { isSelectableEdge } from './graph';
import { RunsTab } from './RunsTab';
import { RANGE_OPTIONS, RANGE_PHRASE, edgesWithRuns, edgesWithTrace, lineStats, liveByNode, loopsFrom, outcomesText, runTitle, runTrace } from './runs';

type StartedBy = 'autopilot' | 'any';
const STARTERS: Array<{ value: StartedBy; label: string }> = [
  { value: 'autopilot', label: 'Autopilot' },
  { value: 'any', label: 'Anyone' },
];

/**
 * `autopilot.runs` for the range, project and starter; again on `autopilot.changed` and when an agent is archived.
 * While a load runs the previous answer stays (`stale`), so the line keeps its numbers, dimmed.
 */
function useLineRuns(range: UsageRange, projectId: string | undefined, startedBy: StartedBy, enabled: boolean) {
  const [state, setState] = useState<{ data?: AutopilotRuns; key?: string; loading: boolean; error?: string }>({ loading: enabled });
  const [tick, setTick] = useState(0);
  const key = `${range}|${projectId ?? ''}|${startedBy}`;

  useEffect(() => {
    const again = () => setTick((t) => t + 1);
    const offs = [oide.on('autopilot.changed', again), oide.on('agents.archived', again)];
    return () => offs.forEach((off) => off());
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    oide
      .invoke('autopilot.runs', { range, startedBy, ...(projectId ? { projectId } : {}) })
      .then((data) => live && setState({ data, key, loading: false }))
      .catch((err: unknown) => live && setState((s) => ({ ...s, loading: false, error: ipcErrorMessage(err) })));
    return () => {
      live = false;
    };
  }, [range, projectId, startedBy, key, enabled, tick]);

  return { ...state, stale: state.loading || (state.data !== undefined && state.key !== key) };
}

/** How many checks the project declares and how many paths need a person, for the Checks and Needs you chips. */
function useLineCounts(projectId: string | undefined, trusted: boolean) {
  const globalPaths = useSettings((s) => s.settings?.permissions.humanPaths);
  const [checksCount, setChecksCount] = useState<number | undefined>();
  const [humanPathsCount, setHumanPathsCount] = useState<number | undefined>();

  useEffect(() => {
    setChecksCount(undefined);
    if (!projectId || !trusted) return;
    let live = true;
    void invokeOr('checks.forProject', { projectId }, null).then(
      (c) => live && setChecksCount(c?.exists ? c.checks.length : undefined),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [projectId, trusted]);

  useEffect(() => {
    let live = true;
    void invokeOr('settings.humanPaths', projectId ? { projectId } : {}, null).then(
      (h) => live && setHumanPathsCount(h ? h.builtIn.length + h.global.length + (h.projectTrusted ? (h.project?.length ?? 0) : 0) : undefined),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [projectId, globalPaths]);

  return { checksCount, humanPathsCount };
}

/** What the inspector shows, in the route. */
const PICKS = ['node', 'edge', 'tab', 'runId'] as const;

/**
 * Whether the inspector's sheet is open, on a phone. What a route picks opens it: a tap, Back from Settings, or the
 * orchestrator showing a stage or a run. In a wide window nothing does, so one made narrow later shows the line.
 */
function useInspectorSheet(params: ScreenParams['autopilot']) {
  const [open, setOpen] = useState(() => isPhone() && PICKS.some((k) => params[k] !== undefined));
  const last = useRef(params);
  useEffect(() => {
    const before = last.current;
    last.current = params;
    // Only something new: a run cleared from the line, or another range, leaves a closed sheet closed.
    if (isPhone() && PICKS.some((k) => params[k] !== undefined && params[k] !== before[k])) setOpen(true);
  }, [params]);
  return {
    open,
    /** Also for what is picked already: its sheet was closed. */
    show: () => {
      if (isPhone()) setOpen(true);
    },
    close: () => setOpen(false),
  };
}

/** One object for "no params", so the route selector returns the same value while another screen shows. */
const NO_PARAMS: ScreenParams['autopilot'] = {};

export default function AutopilotScreen() {
  const params = useRouter((s): ScreenParams['autopilot'] => (s.route.screen === 'autopilot' ? s.route.params : NO_PARAMS));
  const replace = useRouter((s) => s.replace);
  const phone = usePhone();
  const sheet = useInspectorSheet(params);
  const range: UsageRange = params.range ?? '7d';
  const startedBy: StartedBy = params.by ?? 'autopilot';
  const noProjects = useProjects((s) => s.loaded && s.list.length === 0);
  const settings = useSettings((s) => s.settings);
  const scope = useScope((s) => s.scope);
  const project = useProjects((s) => (scope === 'all' ? undefined : s.list.find((p) => p.id === scope)));
  const projectId = scope === 'all' ? undefined : scope;
  const { checksCount, humanPathsCount } = useLineCounts(projectId, project?.trusted === true);
  const runs = useLineRuns(range, projectId, startedBy, !noProjects);
  const onBoards = useOnBoards(projectId);
  const stats = useMemo(() => (runs.data ? lineStats(runs.data) : undefined), [runs.data]);

  // Live agents on their stages: the scope's branch agents at work now. They move as the store changes.
  const byId = useAgents((s) => s.byId);
  const order = useAgents((s) => s.order);
  const live = useMemo(() => liveByNode(order.flatMap((id) => (byId[id] && (scope === 'all' || byId[id].projectId === scope) ? [byId[id]] : []))), [byId, order, scope]);

  const graph = useMemo(() => (settings ? lineGraph(settings, { projectId, checksCount, humanPathsCount }) : null), [settings, projectId, checksCount, humanPathsCount]);
  const edges = useMemo(() => (graph ? edgesWithRuns(graph, stats) : []), [graph, stats]);
  // A send-back edge is selected instead of a stage. One the settings no longer draw selects another drawn send-back
  // edge (they share one setting, the orchestrator names `checks-build`); with none drawn, nothing.
  const selectedEdge = params.edge
    ? (graph?.edges.find((e) => e.id === params.edge && isSelectableEdge(e)) ?? (LINE_EDGES.some((e) => e.id === params.edge && e.kind === 'send_back') ? graph?.edges.find(isSelectableEdge) : undefined))
    : undefined;
  const selected = selectedEdge ? undefined : graph?.nodes.find((n) => n.id === params.node);
  const tab: InspectorTab = params.tab ?? 'overview';
  // The run traced on the line, while its runs are loaded.
  const run = params.runId ? runs.data?.runs.find((r) => r.agentId === params.runId) : undefined;
  // Before and after: the chosen setting change, its two windows, and what the line says about them.
  const changes = useLineChanges(projectId, !noProjects);
  const change = params.change ? changes.list?.find((c) => changeKey(c) === params.change) : undefined;
  const cmp = useCompare(change, projectId, startedBy);
  const compared = useMemo(() => (graph && cmp?.before && cmp.after ? compareRuns(graph, cmp.before, cmp.after) : undefined), [graph, cmp?.before, cmp?.after]);
  const tracked = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!compared || !change || tracked.current === params.change) return;
    tracked.current = params.change;
    trackLineCompared(LINE_CHANGE_STAGE[change.setting], compared.enough);
  }, [compared, change, params.change]);

  const trace = useMemo(() => (run && !cmp ? runTrace(run) : undefined), [run, cmp]);
  const drawnEdges = useMemo(() => (cmp ? (compared?.edges ?? graph?.edges ?? []) : trace ? edgesWithTrace(edges, trace) : edges), [cmp, compared, graph, edges, trace]);
  const titleOf = (n: LineNode) => graph?.nodes.find((g) => g.id === n)?.title ?? n;

  // The selection and tab replace the route: Back leaves the screen rather than stepping through stages.
  const scoped = { ...(params.range ? { range: params.range } : {}), ...(params.by ? { by: params.by } : {}), ...(params.change ? { change: params.change } : {}) };
  const go = (next: ScreenParams['autopilot']) => replace('autopilot', { ...scoped, ...next });
  const keepTab = params.tab ? { tab: params.tab } : {};
  const select = (node: LineNode | undefined) => go({ ...(node ? { node } : {}), ...keepTab });
  const selectEdge = (edge: string) => go({ edge, ...keepTab });
  const selection = selectedEdge ? { edge: selectedEdge.id } : selected ? { node: selected.id } : {};
  // The Runs tab: its filters replace the route; selecting a run pushes it, so Back shows the line without it.
  const filters = { ...(params.through ? { through: params.through } : {}), ...(params.took ? { took: params.took } : {}) };
  const runsTab = (next: { through?: LineNode; took?: string; runId?: string }) => ({ ...selection, tab: 'runs' as const, ...next });
  const openRuns = (f: { through?: LineNode; took?: string }) => go(runsTab(f));
  // On a phone the sheet covers the line, so a tap shows what was tapped, not the tab picked for the last one.
  const pick = (next: { node: LineNode } | { edge: string }) => {
    go(next);
    sheet.show();
  };
  const openList = () => {
    if (tab === 'overview') go({ ...selection, tab: params.change ? 'changes' : 'runs' });
    sheet.show();
  };
  const openAgent = (agentId: string) => navigate('focus', { agentId });
  // The range and starter push the route, so Back restores the one before.
  const view = (next: { range?: UsageRange; by?: StartedBy }) => {
    const r = next.range ?? range;
    const b = next.by ?? startedBy;
    navigate('autopilot', { ...selection, ...keepTab, ...filters, ...(r !== '7d' ? { range: r } : {}), ...(b === 'any' ? { by: 'any' as const } : {}), ...(params.change ? { change: params.change } : {}) });
  };
  // Choosing a change pushes the route, so Back shows the line without the compare; stopping replaces it.
  const compareChange = (c: LineChange) => navigate('autopilot', { ...scoped, ...selection, tab: 'changes', change: changeKey(c) });
  const stopComparing = () => {
    const { change: _c, ...rest } = params;
    replace('autopilot', rest);
  };
  const noRuns = stats !== undefined && stats.total === 0 && !runs.stale;
  const past =
    selected && stats
      ? { stat: stats.nodes[selected.id], dispatch: runs.data?.dispatch, loops: loopsFrom(selected.id, edges), range: RANGE_PHRASE[range], onRuns: () => openRuns({ through: selected.id }), onLoop: (took: string) => openRuns({ took }) }
      : undefined;

  // What the line shows, drawn or in a phone's column.
  const line = {
    edges: drawnEdges,
    trace: trace?.nodes,
    statText: cmp ? (compared?.nodes ?? {}) : undefined,
    outlined: change ? LINE_CHANGE_STAGE[change.setting] : undefined,
    selected: selected?.id,
    selectedEdge: selectedEdge?.id,
    stats: cmp ? compared?.after : stats,
    live,
  };
  const onShowLine = phone ? sheet.close : undefined;

  return (
    <>
      {/* "relative" where it scrolls: the text for screen readers in it is absolute, and would make the whole app scroll. */}
      <main className={cn('flex-1 min-h-0 flex flex-col box-border phone:relative phone:overflow-y-auto', MAIN_MIN_CLASS)}>
        <div className="px-6 phone:px-4 pt-5 phone:pt-4 pb-2 flex flex-col gap-1">
          <div className="flex items-baseline gap-3 flex-wrap">
            <h1 className="m-0 text-[18px] font-semibold">{project ? project.name : projectId ? 'This project' : 'All projects'}</h1>
            <span className="text-[12.5px] text-ink-3">From an approved card to a merge</span>
          </div>
          <span className="text-[12.5px] text-ink-3 leading-normal">
            {projectId ? 'The line as this project’s settings make it.' : 'The line as your settings make it; landing is set per project, so pick one to see how it lands.'}
          </span>
          {!noProjects && (
            <div className="mt-2">
              <BoardStates projectId={projectId} on={onBoards} />
            </div>
          )}
          {!noProjects && (
            <div className="flex items-center gap-3 flex-wrap mt-2">
              <SegmentedControl label="Time range" options={RANGE_OPTIONS} value={range} onChange={(r) => view({ range: r })} variant="inset" size={28} />
              <span className="flex items-center gap-2">
                <span className="text-[12px] text-ink-3" aria-hidden="true">
                  Started by
                </span>
                <SegmentedControl label="Started by" options={STARTERS} value={startedBy} onChange={(b) => view({ by: b })} variant="inset" size={28} />
              </span>
              {phone && (
                <Button size={28} variant="secondary" icon="history" onClick={openList}>
                  Runs and changes
                </Button>
              )}
              {runs.loading && runs.data && <Spinner size={14} label="Updating" />}
            </div>
          )}
          {cmp && <CompareBanner state={cmp} compared={compared} onStop={stopComparing} />}
          {phone && run && trace && (
            <div className="mt-2 flex items-center gap-3 pl-3 pr-1 py-1 rounded-lg border border-line-2 bg-card" role="region" aria-label="Run on the line">
              <span className="flex-1 min-w-0 text-[12.5px] text-ink-2 wrap-anywhere">
                The way of <span className="font-semibold text-ink">{runTitle(run)}</span>
              </span>
              <Button size={28} variant="ghost" onClick={() => go(selection)}>
                Show all runs
              </Button>
            </div>
          )}
          {runs.error && (
            <p className="m-0 mt-1 text-[12.5px] text-bad" role="alert">
              Couldn’t load past runs: {runs.error}
            </p>
          )}
          {!cmp && stats && stats.total > 0 && (
            <p className={cn('m-0 mt-1 text-[12.5px] text-ink-2 tabular-nums transition-opacity', runs.stale && 'opacity-60')} data-testid="line-outcomes">
              {outcomesText(stats.outcomes)}
            </p>
          )}
          {noRuns && !cmp && (
            <div className="mt-2 flex items-center gap-3 flex-wrap" role="status">
              <span className="text-[12.5px] text-ink-2">
                No {startedBy === 'autopilot' ? 'Autopilot ' : ''}runs in {RANGE_PHRASE[range]}
              </span>
              {onBoards.length > 0 && !phone && <WhyNoRuns on={onBoards} />}
            </div>
          )}
        </div>
        {noProjects ? (
          <div className="px-6 phone:px-4 py-6 flex flex-col items-start gap-3" role="status">
            <p className="m-0 text-[13px] text-ink-2">Open a project to see its line</p>
            <Button size={28} variant="secondary" onClick={() => openNewProject('open')}>
              Open a project…
            </Button>
          </div>
        ) : graph ? (
          <div
            className={cn('flex-1 phone:flex-none min-h-0 flex flex-col transition-opacity', (cmp ? cmp.loading : runs.stale && runs.data) && 'opacity-60')}
            aria-busy={cmp ? cmp.loading : runs.stale}
          >
            {phone ? (
              <LineColumn
                {...line}
                graph={graph}
                onSelect={(node) => pick({ node })}
                onSelectEdge={(edge) => pick({ edge })}
                onEdgeCount={
                  cmp
                    ? undefined
                    : (took) => {
                        openRuns({ took });
                        sheet.show();
                      }
                }
              />
            ) : (
              <LineGraph
                {...line}
                graph={graph}
                onEdgeCount={cmp ? undefined : (took) => openRuns({ took })}
                onSelect={(n) => select(n)}
                onSelectEdge={selectEdge}
                onOpenAgent={openAgent}
              />
            )}
          </div>
        ) : (
          <p className="m-0 px-6 text-[12.5px] text-ink-3" role="status">
            Loading the line…
          </p>
        )}
      </main>
      <Inspector
        node={selected}
        edge={selectedEdge}
        nodes={graph?.nodes ?? []}
        tab={tab}
        projectId={projectId}
        past={past}
        onTab={(t) => go({ ...selection, ...(t === 'overview' ? {} : { tab: t }) })}
        onClear={() => select(undefined)}
        sheet={{ open: sheet.open, onClose: sheet.close }}
        agents={phone && selected ? live[selected.id] : undefined}
        onOpenAgent={openAgent}
        changes={
          noProjects ? undefined : (
            <ChangesTab
              list={changes.list}
              loading={changes.loading}
              error={changes.error}
              selected={params.change}
              compare={cmp ? { state: cmp, compared } : undefined}
              title={titleOf}
              onSelect={compareChange}
              onClear={stopComparing}
              onShowLine={onShowLine}
            />
          )
        }
        runs={
          noProjects ? undefined : (
            <RunsTab
              data={runs.data}
              loading={runs.loading}
              startedBy={startedBy}
              range={RANGE_PHRASE[range]}
              title={titleOf}
              through={params.through}
              took={params.took}
              runId={params.runId}
              onSelect={(r) => navigate('autopilot', { ...scoped, ...runsTab({ ...filters, runId: r.agentId }) })}
              onClear={() => go(runsTab(filters))}
              onShowLine={onShowLine}
              onClearThrough={() => go(runsTab({ ...(params.took ? { took: params.took } : {}), ...(params.runId ? { runId: params.runId } : {}) }))}
              onClearTook={() => go(runsTab({ ...(params.through ? { through: params.through } : {}), ...(params.runId ? { runId: params.runId } : {}) }))}
            />
          )
        }
      />
    </>
  );
}
