/**
 * Usage (status bar › Tokens today): tokens and agent sessions over the last 7 days, 30 days or
 * year, per project and model, when you start sessions, and a few facts about how you work. All of
 * it is measured locally by oIDE (`usage.stats`); see docs/wiki/pages/screen-usage.md.
 */
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import { CHECKS_HASH_SHOWN, tokenSum, type ConflictHotspot, type FlowStage, type LandingState, type SubscriptionUsage, type UsageFlow, type UsageRange, type UsageStats } from '@oide/protocol';
import { Button, EmptyState, SegmentedControl, Spinner, cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { formatTokens, plural } from '../../lib/format';
import { usePhone } from '../../lib/phone';
import { trackUsageSubscriptionChart } from '../../lib/telemetry';
import { navigate, useRouter } from '../../stores/router';
import { RANGE_LABEL, ROUND_LABELS, batchFailedBars, batchRunBars, changeText, chartable, dayBars, facts, fitLabels, flakyBars, notBranchBars, setupBars, flowDuration, flowProjects, flowTiles, hourBars, landingRows, leadBars, stageRows, type LandingRow, type StageRow, niceMax, percent, runsPerSubmission, runsText, weekdayBars, yieldBars, type Bar, planWindowName, subscriptionChart, subscriptionFootnote, windowKind } from './model';
import { Readout, useTapToRead, useWidth } from './Readout';
import { SubscriptionChart, SubscriptionLegend } from './SubscriptionChart';

/** Beside `truncate`: where nothing hovers, no tooltip has the rest of the text, so it wraps. */
const WRAP = 'phone:whitespace-normal phone:wrap-anywhere touch:whitespace-normal touch:wrap-anywhere';
/** A picker with its label: beside each other, on a phone in two columns that share the width. */
const PICKERS = 'flex items-center gap-2 mb-3 flex-wrap phone:grid phone:grid-cols-[auto_minmax(0,1fr)]';
const SELECT = 'h-[28px] px-2 rounded-md border border-line-3 bg-card text-ink text-[12.5px] outline-none focus:border-accent phone:w-full touch:min-h-11';

const RANGES: Array<{ value: UsageRange; label: string }> = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '1y', label: '1 year' },
];

function useUsageStats(range: UsageRange, oideVersion: string | undefined) {
  const [state, setState] = useState<{ stats?: UsageStats; loading: boolean; error?: string }>({ loading: true });
  /** Bumped by Try again to rerun the load for the same range. */
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ stats: s.stats, loading: true }));
    oide
      .invoke('usage.stats', { range, ...(oideVersion ? { oideVersion } : {}) })
      .then((stats) => live && setState({ stats, loading: false }))
      .catch((err: unknown) => live && setState((s) => ({ ...s, loading: false, error: ipcErrorMessage(err) })));
    return () => {
      live = false;
    };
  }, [range, oideVersion, attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

export default function UsageScreen() {
  // The range is a route param, so Back returns to it; switching replaces the route (no history).
  const range = useRouter((s) => (s.route.screen === 'usage' ? s.route.params.range : undefined)) ?? '7d';
  const setRange = (r: UsageRange) => useRouter.getState().replace('usage', { range: r });
  // Flow › oIDE version: only the gates that version ran (and the agents they ran on). Not part of the route.
  const [oideVersion, setOideVersion] = useState<string | undefined>(undefined);
  const { stats, loading, error, retry } = useUsageStats(range, oideVersion);
  // After a failed switch the previous range's numbers stay on screen: keep them dimmed so they are
  // not read as the range the selector shows.
  const stale = loading || (!!stats && stats.range !== range);

  return (
    // `relative`: the screen-reader-only heading and tables are absolutely positioned. Without a
    // positioned ancestor inside this scroller they escape it, stretch the document past the window
    // and scroll the whole app (header and status bar included) instead of this page.
    <div className="relative flex-1 min-w-0 h-full overflow-y-auto bg-ground" data-testid="usage-scroll">
      <div className="max-w-[1120px] mx-auto px-6 py-5 flex flex-col gap-4 phone:px-3 phone:py-3">
        <div className="flex items-center gap-3 flex-wrap">
          <SegmentedControl label="Time range" options={RANGES} value={range} onChange={setRange} variant="inset" size={28} />
          {loading && stats && <Spinner size={14} label="Updating" />}
          <div className="flex-1" />
          <span className="text-[11.5px] text-ink-3">Measured on this computer by oIDE, from what the Claude Code CLI reports.</span>
        </div>

        {error && !stats && (
          <EmptyState
            icon="alert-circle"
            role="alert"
            title="Usage could not be loaded"
            description={error}
            action={
              <Button size={32} onClick={retry}>
                Try again
              </Button>
            }
          />
        )}
        {error && stats && (
          <div role="alert" className="flex items-center gap-3 px-3 py-2 rounded-lg border border-bad-line bg-bad-bg text-[12.5px] text-ink">
            <span className="flex-1 min-w-0">
              Couldn't load {RANGE_LABEL[range].toLowerCase()}: {error}
              {stats.range !== range ? ` Showing ${RANGE_LABEL[stats.range].toLowerCase()}.` : ''}
            </span>
            <Button size={28} onClick={retry}>
              Try again
            </Button>
          </div>
        )}
        {!stats && !error && (
          <div className="flex justify-center py-16">
            <Spinner size={20} label="Loading usage" />
          </div>
        )}
        {/* Refetch keeps the frame: the previous range stays, dimmed, until the new one arrives. */}
        {stats && <Stats stats={stats} range={range} stale={stale} onVersion={setOideVersion} />}
      </div>
    </div>
  );
}

function Stats({ stats, range, stale, onVersion }: { stats: UsageStats; range: UsageRange; stale: boolean; onVersion: (v: string | undefined) => void }) {
  const total = tokenSum(stats.totals);
  const tokenBars = useMemo(() => dayBars(stats.range, stats.days, (d) => tokenSum(d.tokens)), [stats]);
  const sessionBars = useMemo(() => dayBars(stats.range, stats.days, (d) => d.sessions), [stats]);
  const per = stats.range === '1y' ? 'week' : 'day';
  const empty = total === 0 && stats.sessions.total === 0;
  const list = facts(stats);

  return (
    <div className={cn('flex flex-col gap-4 transition-opacity', stale && 'opacity-60')} aria-busy={stale}>
      <h1 className="sr-only">Usage, {RANGE_LABEL[stats.range].toLowerCase()}</h1>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile label="Tokens" value={formatTokens(total)} detail={changeText(stats) ?? `${formatTokens(stats.totals.output)} output`} />
        <Tile label="Agent sessions" value={String(stats.sessions.total)} detail={stats.sessions.subagents ? `${plural(stats.sessions.subagents, 'subagent')} spawned` : RANGE_LABEL[stats.range]} />
        <Tile label="Active days" value={`${stats.activeDays} / ${stats.days.length}`} detail={stats.currentStreak > 1 ? `${stats.currentStreak}-day streak` : RANGE_LABEL[stats.range]} />
        <Tile label="Projects" value={String(stats.projects.length)} detail={stats.projects[0] ? `Most: ${stats.projects[0].name}` : 'None yet'} />
      </div>

      {empty ? (
        <Card title="Nothing yet">
          <EmptyState
            icon="agents"
            title="No agent sessions in this range"
            description="Spawn an agent and its tokens and sessions show up here."
            action={
              <Button variant="primary" size={32} onClick={() => navigate('spawn', {})}>
                Spawn an agent
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          <Card title={`Tokens per ${per}`} aside={`${formatTokens(total)} total`}>
            <BarChart bars={tokenBars} name="Tokens" format={formatTokens} height={180} />
          </Card>
          <PerSubscription range={range} />
          <Card title={`Agent sessions per ${per}`} aside={plural(stats.sessions.total, 'session')}>
            <BarChart bars={sessionBars} name="Sessions" format={String} height={120} />
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card title="By project">
              <MeterList
                caption="Sessions and tokens per project"
                rows={stats.projects.map((p) => ({
                  key: p.projectId ?? 'unknown',
                  name: p.name,
                  value: p.tokens,
                  cells: [plural(p.sessions, 'session'), formatTokens(p.tokens)],
                  block: [`${formatTokens(p.tokens)} tokens`, percent(p.tokens, total), plural(p.sessions, 'session')],
                }))}
                blockHeaders={['Tokens', 'Share', 'Sessions']}
                headers={['Sessions', 'Tokens']}
                empty="No projects in this range."
              />
            </Card>
            <Card title="Token mix">
              <MeterList
                caption="Tokens by kind"
                rows={[
                  { key: 'input', name: 'Input', value: stats.totals.input },
                  { key: 'output', name: 'Output', value: stats.totals.output },
                  { key: 'cache-read', name: 'Cache read', value: stats.totals.cacheRead },
                  { key: 'cache-write', name: 'Cache write', value: stats.totals.cacheCreation },
                ].map((r) => ({ ...r, cells: [formatTokens(r.value), percent(r.value, total)] }))}
                headers={['Tokens', 'Share']}
                empty="No tokens in this range."
              />
              {stats.models.length > 0 && (
                <>
                  <h3 className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Models</h3>
                  <MeterList
                    caption="Tokens per model"
                    rows={stats.models.slice(0, 6).map((m) => ({ key: m.model, name: m.model, mono: true, value: m.tokens, cells: [formatTokens(m.tokens), percent(m.tokens, total)] }))}
                    headers={['Tokens', 'Share']}
                    empty=""
                  />
                </>
              )}
            </Card>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card title="When you start sessions" aside="Local time">
              <BarChart bars={hourBars(stats.hours)} name="Sessions" format={String} height={110} />
            </Card>
            <Card title="Sessions by weekday">
              <BarChart bars={weekdayBars(stats.weekdays)} name="Sessions" format={String} height={110} />
            </Card>
          </div>

          {list.length > 0 && (
            <Card title="How you work">
              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3">
                {list.map((f) => (
                  <div key={f.id} className="flex flex-col gap-0.5 min-w-0" data-testid={`fact-${f.id}`}>
                    <dt className="text-[11.5px] text-ink-3">{f.label}</dt>
                    <dd className={cn('m-0 text-[14px] font-semibold text-ink truncate', WRAP)}>{f.value}</dd>
                    {f.detail && <dd className={cn('m-0 text-[11.5px] text-ink-3 truncate', WRAP)}>{f.detail}</dd>}
                  </div>
                ))}
              </dl>
            </Card>
          )}
        </>
      )}

      {stats.flow && <Flow flow={stats.flow} hotspots={stats.conflictHotspots} onVersion={onVersion} />}
      {!stats.flow && stats.conflictHotspots?.length ? (
        <Card title="Conflict hotspots" aside="Last 30 days">
          <ConflictHotspots hotspots={stats.conflictHotspots} />
        </Card>
      ) : null}
    </div>
  );
}

function useSubscriptionUsage(range: UsageRange, key: string | undefined, window: string | undefined) {
  const [state, setState] = useState<{ data?: SubscriptionUsage; loading: boolean; error?: string }>({ loading: true });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ data: s.data, loading: true }));
    oide
      .invoke('usage.subscriptions', { range, ...(key ? { key } : {}), ...(window ? { window } : {}) })
      .then((data) => live && setState({ data, loading: false }))
      .catch((err: unknown) => live && setState((s) => ({ ...s, loading: false, error: ipcErrorMessage(err) })));
    return () => {
      live = false;
    };
  }, [range, key, window, attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

/**
 * Per subscription (`usage.subscriptions`): one subscription's tokens per active hour against the quota it burnt per
 * active hour, both indexed to their range average, so the same work eating the plan faster stands out. Picking a
 * subscription or a window refetches; the previous chart stays, dimmed, until the new one arrives.
 */
function PerSubscription({ range }: { range: UsageRange }) {
  // Unset: main's defaults (the subscription with the most tokens, its weekly window). A new subscription resets the window.
  const [pick, setPick] = useState<{ key?: string; window?: string }>({});
  const { data, loading, error, retry } = useSubscriptionUsage(range, pick.key, pick.window);
  const subId = useId();
  const windowId = useId();
  const model = useMemo(() => (data ? subscriptionChart(data) : undefined), [data]);
  const sub = data?.subscriptions.find((s) => s.key === data.key);
  // Main may fall back to another window (or default subscription), so only the range says what was asked.
  const stale = loading || (!!data && data.range !== range);
  const antigravity = sub?.provider === 'antigravity';
  const windowName = data?.window ? planWindowName(data.window) : undefined;

  const pickSubscription = (key: string) => {
    const next = data?.subscriptions.find((s) => s.key === key);
    if (!next) return;
    setPick({ key });
    trackUsageSubscriptionChart(next.provider, windowKind(next.windows.includes('seven_day') ? 'seven_day' : next.windows[0]), range);
  };
  const pickWindow = (window: string) => {
    if (!sub) return;
    setPick({ key: sub.key, window });
    trackUsageSubscriptionChart(sub.provider, windowKind(window), range);
  };

  return (
    <Card title="Per subscription" aside="Per active hour, range average = 100">
      {!data && !error && (
        <div className="flex justify-center py-10">
          <Spinner size={18} label="Loading subscriptions" />
        </div>
      )}
      {error && (
        <div role="alert" className="flex items-center gap-3 px-3 py-2 mb-3 rounded-lg border border-bad-line bg-bad-bg text-[12.5px] text-ink">
          <span className="flex-1 min-w-0">Couldn't load the subscription: {error}</span>
          <Button size={28} onClick={retry}>
            Try again
          </Button>
        </div>
      )}
      {data && model && (
        <>
          <div className={PICKERS}>
            <label htmlFor={subId} className="text-[12px] text-ink-3">
              Subscription
            </label>
            <select
              id={subId}
              aria-label="Subscription"
              className={SELECT}
              value={data.key ?? ''}
              onChange={(e) => pickSubscription(e.target.value)}
              data-testid="subscription-picker"
            >
              {!data.key && <option value="">None</option>}
              {data.subscriptions.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            {sub && sub.windows.length > 0 && (
              <>
                <label htmlFor={windowId} className="ml-2 phone:ml-0 text-[12px] text-ink-3">
                  Plan window
                </label>
                <select
                  id={windowId}
                  aria-label="Plan window"
                  className={SELECT}
                  value={data.window ?? ''}
                  onChange={(e) => pickWindow(e.target.value)}
                  data-testid="subscription-window"
                >
                  {sub.windows.map((w) => (
                    <option key={w} value={w}>
                      {planWindowName(w)}
                    </option>
                  ))}
                </select>
              </>
            )}
            {loading && (
              <span className="contents phone:hidden">
                <Spinner size={14} label="Updating" />
              </span>
            )}
          </div>

          <div className={cn('transition-opacity', stale && 'opacity-60')} aria-busy={stale} data-testid="subscription-body">
            {!model.hasTokens ? (
              <EmptyState icon="agents" title="No tokens on this subscription in this range" description="Agents that run on it show their tokens and quota burn here." />
            ) : (
              <>
                {antigravity ? (
                  <p className="m-0 mb-2 text-[12px] text-ink-3">Antigravity does not report its quota: tokens only</p>
                ) : (
                  !model.hasBurn && <p className="m-0 mb-2 text-[12px] text-ink-3">No quota readings in this range</p>
                )}
                <SubscriptionChart model={model} windowName={windowName} tokensOnly={antigravity} />
                <div className="mt-2">
                  <SubscriptionLegend windowName={windowName} burn={!antigravity && model.hasBurn} resets={model.resets.length > 0} />
                </div>
                <p className="m-0 mt-2 text-[11.5px] text-ink-3" data-testid="subscription-footnote">
                  {subscriptionFootnote(data)}
                  {data.range === '1y' ? '. Per-subscription history covers the last 90 days.' : ''}
                </p>
              </>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

/**
 * Flow: what came out of the agents' work, from oIDE's local `flow_events` (lead time, waiting time,
 * first-pass yield, fix rounds, outcome, tokens per merged change, submit → checks done, what gate batches cost, time in
 * the landing queue). Only numbers with data show.
 */
function Flow({ flow, hotspots, onVersion }: { flow: UsageFlow; hotspots?: ConflictHotspot[] | undefined; onVersion: (v: string | undefined) => void }) {
  const tiles = flowTiles(flow);
  const versionId = useId();
  const versions = flow.versions ?? [];
  const lists = flow.checksLists ?? [];
  const recorded = versions.filter((v) => v.version !== undefined);
  const lead = useMemo(() => leadBars(flow.weeks), [flow]);
  const passed = useMemo(() => yieldBars(flow.weeks), [flow]);
  const flaky = useMemo(() => (flow.flaky ? flakyBars(flow.weeks) : []), [flow]);
  const notBranch = useMemo(() => (flow.notBranch ? notBranchBars(flow.weeks) : []), [flow]);
  const setup = useMemo(() => setupBars(flow.weeks), [flow]);
  const batchRuns = useMemo(() => (flow.gateBatches ? batchRunBars(flow.weeks) : []), [flow]);
  const batchFailed = useMemo(() => (flow.gateBatches ? batchFailedBars(flow.weeks) : []), [flow]);
  const projects = flowProjects(flow);
  const landings = landingRows(flow);
  const stages = stageRows(flow);
  if (!tiles.length && flow.gated === 0 && !flow.oideVersion) {
    return hotspots?.length ? (
      <Card title="Conflict hotspots" aside="Last 30 days">
        <ConflictHotspots hotspots={hotspots} />
      </Card>
    ) : null;
  }
  return (
    <Card title="Flow" aside="From start or a card's approval to merge">
      {(recorded.length > 0 || flow.oideVersion) && (
        <div className={PICKERS}>
          <label htmlFor={versionId} className="text-[12px] text-ink-3">
            oIDE version
          </label>
          <select
            id={versionId}
            className={SELECT}
            value={flow.oideVersion ?? ''}
            onChange={(e) => onVersion(e.target.value || undefined)}
            data-testid="flow-version"
          >
            <option value="">All versions</option>
            {versionOptions(flow).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          {flow.oideVersion && <span className="phone:col-span-2 text-[11.5px] text-ink-3">Only the gates oIDE {flow.oideVersion} ran, and the agents they ran on.</span>}
        </div>
      )}
      <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 m-0" data-testid="flow-tiles">
        {tiles.map((t) => (
          <div key={t.id} className="flex flex-col gap-0.5 px-3 py-2.5 rounded-[10px] bg-card border border-line min-w-0" data-testid={`flow-${t.id}`}>
            <dt className="text-[11.5px] text-ink-3">{t.label}</dt>
            <dd className="m-0 text-[18px] leading-6 font-semibold text-ink font-mono truncate">{t.value}</dd>
            {t.detail && (
              <dd className={cn('m-0 text-[11.5px] text-ink-3 truncate', WRAP)} title={t.detail}>
                {t.detail}
              </dd>
            )}
          </div>
        ))}
      </dl>

      {(chartable(lead) || chartable(passed) || chartable(flaky) || chartable(notBranch) || chartable(setup) || chartable(batchRuns) || chartable(batchFailed)) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
          {chartable(lead) && (
            <div className="min-w-0">
              <h3 className="mt-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Lead time per week</h3>
              <BarChart bars={lead} name="Median lead time" format={flowDuration} height={110} />
            </div>
          )}
          {chartable(passed) && (
            <div className="min-w-0">
              <h3 className="mt-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">First-pass yield per week</h3>
              <BarChart bars={passed} name="First-pass yield" format={(n) => `${Math.round(n)}%`} height={110} max={100} />
            </div>
          )}
          {chartable(flaky) && (
            <div className="min-w-0">
              <h3 className="mt-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Flaky checks per week</h3>
              <BarChart bars={flaky} name="Flaky checks" format={String} height={110} />
            </div>
          )}
          {chartable(notBranch) && (
            <div className="min-w-0">
              <h3 className="mt-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Rounds on failures not caused by the branch per week</h3>
              <BarChart bars={notBranch} name="Rounds on failures not caused by the branch" format={String} height={110} />
            </div>
          )}
          {chartable(setup) && (
            <div className="min-w-0" data-testid="flow-setup">
              <h3 className="mt-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Setup time per week</h3>
              <BarChart bars={setup} name="Time agents spent in setup" format={flowDuration} height={110} />
            </div>
          )}
          {chartable(batchRuns) && (
            <div className="min-w-0" data-testid="flow-chart-batch-runs">
              <h3 className="mt-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Check runs per submission per week</h3>
              <BarChart bars={batchRuns} name="Check runs per submission in gate batches" format={runsText} height={110} />
            </div>
          )}
          {chartable(batchFailed) && (
            <div className="min-w-0" data-testid="flow-chart-batch-failed">
              <h3 className="mt-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Gate batches that failed per week</h3>
              <BarChart bars={batchFailed} name="Gate batches that failed" format={(n) => `${Math.round(n)}%`} height={110} max={100} />
            </div>
          )}
        </div>
      )}

      {flow.gated > 0 && (
        <>
          <h3 className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Fix rounds</h3>
          <MeterList
            caption="Gated submissions by send-back rounds"
            rows={flow.rounds.map((n, i) => ({ key: String(i), name: ROUND_LABELS[i]!, value: n, cells: [plural(n, 'submission'), percent(n, flow.gated)] }))}
            headers={['Submissions', 'Share']}
            empty=""
          />
        </>
      )}

      {recorded.length > 0 && !flow.oideVersion && (
        <>
          <h3 className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">By oIDE version</h3>
          <MeterList
            caption="Gated submissions by the oIDE version that ran the gate"
            rows={versions.map((v) => ({
              key: v.version ?? 'none',
              name: v.version ? `oIDE ${v.version}` : 'Not recorded',
              value: v.gated,
              cells: [plural(v.gated, 'submission'), `${percent(v.firstPass, v.gated)} first pass`],
            }))}
            headers={['Gated', 'First-pass yield']}
            empty=""
          />
        </>
      )}

      {lists.some((l) => l.list !== undefined) && (
        <>
          <h3 className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">By checks list</h3>
          <MeterList
            caption="Gated submissions by the checks list the gate used"
            rows={lists.map((l) => ({
              key: l.list ?? 'none',
              name: l.list ? `Checks list ${l.list.slice(0, CHECKS_HASH_SHOWN)}` : 'No list, or not recorded',
              value: l.gated,
              cells: [plural(l.gated, 'submission'), `${percent(l.firstPass, l.gated)} first pass`],
            }))}
            headers={['Gated', 'First-pass yield']}
            empty=""
          />
        </>
      )}

      {projects.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">By project</h3>
          <MeterList
            caption="Flow per project"
            rows={projects.map((p) => ({
              key: p.projectId ?? 'unknown',
              name: p.name,
              value: p.shipped,
              cells: [
                `${p.shipped} merged`,
                p.leadMs ? `${flowDuration(p.leadMs.median)} lead` : '—',
                p.gated ? `${percent(p.firstPass, p.gated)} first pass` : '—',
                ...(flow.flaky ? [p.flaky ? plural(p.flaky, 'flaky check') : '—'] : []),
                ...(flow.notBranch ? [p.notBranch ? plural(p.notBranch, 'round') : '—'] : []),
                ...(flow.checkedMs ? [p.checkedMs ? `${flowDuration(p.checkedMs.median)} to checks done` : '—'] : []),
                ...(flow.gateBatches ? [batchCell(p.gateBatches)] : []),
              ],
            }))}
            headers={[
              'Merged',
              'Median lead time',
              'First-pass yield',
              ...(flow.flaky ? ['Flaky checks'] : []),
              ...(flow.notBranch ? ['Not the branch’s'] : []),
              ...(flow.checkedMs ? ['Submit to checks done'] : []),
              ...(flow.gateBatches ? ['Gate batches'] : []),
            ]}
            empty=""
          />
        </>
      )}

      {stages.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Where the time went</h3>
          <StageTimes rows={stages} />
        </>
      )}

      {landings.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Verified to merged, by the landing queue</h3>
          <LandingTimes rows={landings} />
        </>
      )}

      {hotspots?.length ? (
        <>
          <h3 className="mt-4 mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-3">Conflict hotspots · last 30 days</h3>
          <ConflictHotspots hotspots={hotspots} />
        </>
      ) : null}
    </Card>
  );
}

/**
 * One hue per state, always the same whatever the range has: categorical steps for the dark panel, in an order
 * whose neighbours stay apart for colour-blind readers too. Not the status colours: no state is good or bad.
 */
const LANDING_COLORS: Record<LandingState, string> = {
  waiting: '#338ced',
  holding: '#e76624',
  updating: '#00a888',
  checking: '#d28e05',
  merging: '#e24d8b',
  pushing: '#0aac23',
  out: '#9887ef',
};

/**
 * How long Verified work took to merge through the landing queue, per project, and where that time went: one bar
 * split by state, with every part named and measured under it (the bar itself carries nothing the list does not).
 */
function LandingTimes({ rows }: { rows: LandingRow[] }) {
  return (
    <ul className="m-0 p-0 list-none flex flex-col gap-4" aria-label="Verified to merged per project" data-testid="landing-times">
      {rows.map((r) => (
        <li key={r.key} className="min-w-0">
          <div className="flex items-baseline gap-3 flex-wrap">
            <span className={cn('text-[12.5px] text-ink-2 truncate min-w-0', WRAP)} title={r.name}>
              {r.name}
            </span>
            <span className="ml-auto text-[11.5px] font-mono text-ink-2">{r.time}</span>
          </div>
          {r.parts.length > 0 && (
            <>
              <div className="mt-1.5 h-2 flex gap-0.5 rounded-[4px] overflow-hidden" aria-hidden="true">
                {r.parts.map((p) => (
                  <div key={p.state} className="h-full min-w-[2px]" style={{ flexGrow: p.percent, flexBasis: 0, background: LANDING_COLORS[p.state] }} title={`${p.label}: ${p.value}`} />
                ))}
              </div>
              <ul className="m-0 mt-1.5 p-0 list-none flex flex-wrap gap-x-4 gap-y-1" aria-label={`Where the time went in ${r.name}, mean per landing`}>
                {r.parts.map((p) => (
                  <li key={p.state} className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
                    <span className="w-2 h-2 rounded-[2px] shrink-0" style={{ background: LANDING_COLORS[p.state] }} aria-hidden="true" />
                    {p.label} <span className="font-mono text-ink-2">{p.value}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="m-0 mt-1 text-[11.5px] text-ink-3">
            {r.mostly}
            {r.holds && <> · {r.holds}</>}
            {r.checked && <> · {r.checked}</>}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** One hue per stage, from the same categorical steps as the landing states. Not the status colours: no stage is good or bad. */
const STAGE_COLORS: Record<FlowStage, string> = {
  before_start: '#9887ef',
  setup: '#00a888',
  slot_wait: '#e76624',
  working: '#338ced',
  checks: '#d28e05',
  review: '#e24d8b',
  waiting_for_you: '#0aac23',
  landing: '#7d8a9c',
};

/**
 * Where each project's lead time went (card approved, or agent started, → merged): one bar split by stage, the mean
 * per merged card of each named and measured under it, drawn like Verified to merged.
 */
function StageTimes({ rows }: { rows: StageRow[] }) {
  return (
    <ul className="m-0 p-0 list-none flex flex-col gap-4" aria-label="Where the time went per project" data-testid="stage-times">
      {rows.map((r) => (
        <li key={r.key} className="min-w-0">
          <div className="flex items-baseline gap-3 flex-wrap">
            <span className={cn('text-[12.5px] text-ink-2 truncate min-w-0', WRAP)} title={r.name}>
              {r.name}
            </span>
            <span className="ml-auto text-[11.5px] font-mono text-ink-2">{r.time}</span>
          </div>
          {r.parts.length > 0 && (
            <>
              <div className="mt-1.5 h-2 flex gap-0.5 rounded-[4px] overflow-hidden" role="img" aria-label={r.label}>
                {r.parts.map((p) => (
                  <div key={p.stage} className="h-full min-w-[2px]" style={{ flexGrow: p.percent, flexBasis: 0, background: STAGE_COLORS[p.stage] }} title={`${p.label}: ${p.value}`} />
                ))}
              </div>
              <ul className="m-0 mt-1.5 p-0 list-none flex flex-wrap gap-x-4 gap-y-1" aria-label={`Stages in ${r.name}, mean per merged card`}>
                {r.parts.map((p) => (
                  <li key={p.stage} className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
                    <span className="w-2 h-2 rounded-[2px] shrink-0" style={{ background: STAGE_COLORS[p.stage] }} aria-hidden="true" />
                    {p.label} <span className="font-mono text-ink-2">{p.value}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A project's gate batches in its row: "0.6 runs each · 1 of 4 failed". */
function batchCell(b: UsageFlow['gateBatches']): string {
  const per = runsPerSubmission(b);
  if (!b || per === undefined) return '—';
  return `${runsText(per)} runs each${b.answered ? ` · ${b.failed} of ${b.answered} failed` : ''}`;
}

/** The versions the filter offers: every recorded one, and the chosen one even when the range has none of it. */
function versionOptions(flow: UsageFlow): string[] {
  const list = (flow.versions ?? []).flatMap((v) => (v.version ? [v.version] : []));
  return flow.oideVersion && !list.includes(flow.oideVersion) ? [flow.oideVersion, ...list] : list;
}

/**
 * The files that conflicted most often over the last 30 days when oIDE merged main into an agent's branch or
 * a branch into main (ADR 0038 amendment 2026-12-02): a list a team can act on (split the table, sort the
 * list, generate the registry). "Kept both" counts the ones oIDE resolved on its own.
 */
function ConflictHotspots({ hotspots }: { hotspots: ConflictHotspot[] }) {
  const projects = new Set(hotspots.map((h) => h.projectId ?? '')).size;
  return (
    <div data-testid="conflict-hotspots">
      <MeterList
        caption="Files that conflicted most often over the last 30 days"
        rows={hotspots.map((h) => ({
          key: `${h.projectId ?? ''}:${h.path}`,
          name: projects > 1 ? `${h.path} · ${h.project ?? 'Removed project'}` : h.path,
          value: h.count,
          cells: [plural(h.count, 'conflict'), h.keptBoth ? `${h.keptBoth} kept both` : '—'],
        }))}
        headers={['Conflicts', 'Resolved by oIDE']}
        empty=""
      />
    </div>
  );
}

function Tile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="flex flex-col gap-1 px-4 py-3 rounded-[10px] bg-card border border-line min-w-0">
      <span className="text-[11.5px] text-ink-3">{label}</span>
      <span className="text-[22px] leading-7 font-semibold text-ink font-mono truncate">{value}</span>
      <span className={cn('text-[11.5px] text-ink-3 truncate', WRAP)}>{detail}</span>
    </div>
  );
}

function Card({ title, aside, children }: { title: string; aside?: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-[12px] bg-panel border border-line px-4 py-3.5 min-w-0">
      <div className="flex items-baseline gap-2 mb-3 phone:flex-wrap phone:gap-y-0.5">
        <h2 id={id} className="m-0 text-[13px] font-semibold text-ink">
          {title}
        </h2>
        <div className="flex-1" />
        {aside && <span className="text-[11.5px] text-ink-3">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

/**
 * A single-series column chart in HTML: accent bars on a recessive grid, a tooltip on hover and
 * keyboard focus (each column, wider than its bar, is the hit target), and a table for screen readers. On a phone or
 * under a finger the numbers go in a line under it (`Readout`), and a phone gets the x labels that fit.
 */
export function BarChart({ bars, name, format, height, max: fixedMax }: { bars: Bar[]; name: string; format: (n: number) => string; height: number; max?: number }) {
  const phone = usePhone();
  const plot = useRef<HTMLDivElement>(null);
  const plotWidth = useWidth(plot, phone, 250);
  const tap = useTapToRead(bars.map((b) => b.key));
  const [hovered, setHover] = useState<number | null>(null);
  const hover = tap.on ? (tap.index < 0 ? null : tap.index) : hovered;
  const point = tap.on ? tap.pick : setHover;
  const tapNear = tap.on
    ? (e: MouseEvent) => {
        const r = plot.current!.getBoundingClientRect();
        tap.pickNear(e.clientX, r.left, r.width);
      }
    : undefined;
  const max = fixedMax ?? niceMax(Math.max(0, ...bars.map((b) => b.value)));
  // A period with nothing to measure reads "No data", never as a zero.
  const show = (b: Bar) => (b.missing ? 'No data' : format(b.value));
  const ticks = [max, max / 2, 0];
  const active = hover !== null ? bars[hover] : undefined;

  return (
    <div className="flex flex-col gap-1.5" data-testid="bar-chart" onMouseLeave={() => setHover(null)}>
      <div className="relative flex" style={{ height }} onClick={tapNear}>
        {/* y axis + grid */}
        <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
          {ticks.map((t, i) => (
            <div key={i} className="absolute left-0 right-0 flex items-center gap-2" style={{ top: `${(i / (ticks.length - 1)) * 100}%`, transform: 'translateY(-50%)' }}>
              <span className="w-10 shrink-0 text-right text-[10.5px] phone:text-[11px] phone:whitespace-nowrap font-mono text-ink-3">{format(t)}</span>
              <span className={cn('flex-1 h-px', t === 0 ? 'bg-line-3' : 'bg-line')} />
            </div>
          ))}
        </div>
        <div ref={plot} className="absolute top-0 bottom-0 left-12 right-0 flex items-end" role="presentation">
          {bars.map((b, i) => {
            const pct = (b.value / max) * 100;
            return (
              <div
                key={b.key}
                tabIndex={0}
                role="img"
                aria-label={b.missing ? `${b.label}: no data` : `${b.label}: ${format(b.value)} ${name.toLowerCase()}`}
                onMouseEnter={() => point(i)}
                onFocus={() => point(i)}
                onBlur={() => setHover((h) => (h === i ? null : h))}
                className="relative flex-1 h-full flex items-end justify-center outline-none focus-visible:bg-selected rounded-[4px]"
                data-testid="bar"
              >
                <div
                  className={cn('w-[calc(100%-2px)] max-w-[28px] rounded-t-[4px] bg-accent transition-opacity', hover !== null && hover !== i && 'opacity-55')}
                  style={{ height: b.value > 0 && !b.missing ? `max(${Math.min(pct, 100)}%, 2px)` : 0 }}
                />
                {hover === i && active && !tap.on && (
                  <div
                    role="tooltip"
                    className={cn(
                      'absolute z-10 px-2 py-1.5 rounded-md bg-raised border border-line-3 shadow-lg whitespace-nowrap pointer-events-none',
                      i < bars.length / 3 ? 'left-0' : i > (bars.length * 2) / 3 ? 'right-0' : 'left-1/2 -translate-x-1/2',
                    )}
                    style={{ bottom: `calc(${Math.min(pct, 100)}% + 6px)` }}
                  >
                    <div className="text-[12.5px] font-semibold text-ink font-mono">{show(active)}</div>
                    <div className="text-[11px] text-ink-3">
                      {active.label} · {name}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {phone ? (
        <div className="relative h-4 ml-12" aria-hidden="true" onClick={tapNear}>
          {fitLabels(bars.map((b) => b.tick), plotWidth).map(({ index, center }) => (
            <span key={bars[index]!.key} className="absolute -translate-x-1/2 text-[11px] leading-4 text-ink-3 whitespace-nowrap" style={{ left: center }} data-testid="bar-tick">
              {bars[index]!.tick}
            </span>
          ))}
        </div>
      ) : (
        <div className="flex pl-12" aria-hidden="true" onClick={tapNear}>
          {bars.map((b) => (
            <div key={b.key} className="flex-1 min-w-0 relative h-3.5">
              {b.tick && <span className="absolute left-1/2 -translate-x-1/2 text-[10.5px] text-ink-3 whitespace-nowrap">{b.tick}</span>}
            </div>
          ))}
        </div>
      )}
      {tap.on && (
        <Readout tap={tap}>
          {active && (
            <>
              <div className="text-[12.5px] font-semibold text-ink font-mono">{show(active)}</div>
              <div>
                {active.label} · {name}
              </div>
            </>
          )}
        </Readout>
      )}
      {/* The box hides it, not the table: a table ignores the width of `sr-only` and would make the page scroll sideways. */}
      <div className="sr-only">
        <table>
          <caption>{name}</caption>
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">{name}</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((b) => (
              <tr key={b.key}>
                <th scope="row">{b.label}</th>
                <td>{show(b)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface MeterRow {
  key: string;
  name: string;
  value: number;
  cells: string[];
  /** The values on a phone, when they are not `cells` in the same order (`blockHeaders` names them). */
  block?: string[];
  mono?: boolean;
}

/**
 * Rows with a name, a thin single-hue meter (share of the largest row) and values: a table. On a phone a list with one
 * block per row, whose name and values wrap.
 */
function MeterList({ rows, headers, blockHeaders = headers, caption, empty }: { rows: MeterRow[]; headers: string[]; blockHeaders?: string[]; caption: string; empty: string }) {
  const phone = usePhone();
  const max = Math.max(0, ...rows.map((r) => r.value));
  if (!rows.length) return empty ? <p className="m-0 text-[12px] text-ink-3">{empty}</p> : null;
  if (phone)
    return (
      <ul className="m-0 p-0 list-none flex flex-col gap-3 text-[12.5px]" aria-label={caption}>
        {rows.map((r) => (
          <li key={r.key} className="min-w-0">
            <div className={cn('text-ink-2 wrap-anywhere', r.mono && 'font-mono text-[11.5px]')}>{r.name}</div>
            <div className="my-1 h-1 rounded-full bg-line overflow-hidden" aria-hidden="true">
              <div className="h-full rounded-full bg-accent" style={{ width: `${max > 0 ? (r.value / max) * 100 : 0}%` }} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-[11.5px] text-ink-2">
              {(r.block ?? r.cells).map((c, i) => (
                <span key={i}>
                  {/* Without a column above it a dash needs its name; the other values say what they are. */}
                  <span className={c === '—' ? 'text-ink-3' : 'sr-only'}>{blockHeaders[i]}: </span>
                  {c}
                </span>
              ))}
            </div>
          </li>
        ))}
      </ul>
    );
  return (
    <table className="w-full border-collapse text-[12.5px]">
      <caption className="sr-only">{caption}</caption>
      <thead className="sr-only">
        <tr>
          <th scope="col">Name</th>
          {headers.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="align-middle">
            <th scope="row" className="py-1.5 pr-3 text-left font-normal w-[45%] max-w-0">
              <div className={cn('text-ink-2 truncate', WRAP, r.mono && 'font-mono text-[11.5px]')} title={r.name}>
                {r.name}
              </div>
              <div className="mt-1 h-1 rounded-full bg-line overflow-hidden" aria-hidden="true">
                <div className="h-full rounded-full bg-accent" style={{ width: `${max > 0 ? (r.value / max) * 100 : 0}%` }} />
              </div>
            </th>
            {r.cells.map((c, i) => (
              <td key={i} className="py-1.5 pl-3 text-right font-mono text-[11.5px] text-ink-2 whitespace-nowrap">
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
