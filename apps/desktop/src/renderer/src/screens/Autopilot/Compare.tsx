/**
 * Before and after on the Autopilot line (wiki screen-autopilot.md › Before and after): the inspector's Changes tab
 * lists the line's setting changes (`autopilot.lineChanges`), newest first; choosing one (the route's `change`)
 * compares equal spans before and after it (`compareWindows`: at most 30 days each, cut at now) with two
 * `autopilot.runs` windows. The nodes and edges then read "median 14m → 9m" and "Sent back · 7 → 2", the changed stage
 * is outlined, and with fewer than 5 runs on a side a note says there are too few to compare.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { LINE_CHANGE_STAGE, LINE_COMPARE_MIN_RUNS, compareWindows, type AutopilotRuns, type LineChange, type LineNode } from '@oide/protocol';
import { Button, Spinner, cn, isPhone } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { flowDuration, plural } from '../../lib/format';
import { agoText, changeKey, changeText, spanText, type Compared } from './changes';

const SECTION_LABEL = 'm-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

/** The line's setting changes for the scope; again when settings change (a save may have recorded one). */
export function useLineChanges(projectId: string | undefined, enabled: boolean) {
  const [state, setState] = useState<{ list?: LineChange[]; loading: boolean; error?: string }>({ loading: enabled });
  const [tick, setTick] = useState(0);
  useEffect(() => oide.on('settings.changed', () => setTick((t) => t + 1)), []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    oide
      .invoke('autopilot.lineChanges', projectId ? { projectId } : {})
      .then((list) => live && setState({ list: Array.isArray(list) ? list : [], loading: false }))
      .catch((err: unknown) => live && setState((s) => ({ ...s, loading: false, error: ipcErrorMessage(err) })));
    return () => {
      live = false;
    };
  }, [projectId, enabled, tick]);
  return state;
}

export interface CompareState {
  change: LineChange;
  spanMs: number;
  before?: AutopilotRuns;
  after?: AutopilotRuns;
  loading: boolean;
  error?: string;
}

/**
 * `autopilot.runs` for the two windows of a change: the scope's project, or the change's own when it is a project's
 * setting. The windows are fixed when the change is chosen, so they do not move while it is shown.
 */
export function useCompare(change: LineChange | undefined, projectId: string | undefined, startedBy: 'autopilot' | 'any'): CompareState | undefined {
  const key = change ? changeKey(change) : undefined;
  const windows = useMemo(() => (change ? compareWindows(change.at, Date.now()) : undefined), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const project = change?.projectId ?? projectId;
  const [state, setState] = useState<{ key?: string; before?: AutopilotRuns; after?: AutopilotRuns; loading: boolean; error?: string }>({ loading: false });

  useEffect(() => {
    if (!windows || !key) return;
    let live = true;
    const ask = (w: { from: number; to: number }) => oide.invoke('autopilot.runs', { from: w.from, to: w.to, startedBy, ...(project ? { projectId: project } : {}) });
    const k = `${key}|${project ?? ''}|${startedBy}`;
    setState({ key: k, loading: true });
    Promise.all([ask(windows.before), ask(windows.after)])
      .then(([before, after]) => live && setState({ key: k, before, after, loading: false }))
      .catch((err: unknown) => live && setState({ key: k, loading: false, error: ipcErrorMessage(err) }));
    return () => {
      live = false;
    };
  }, [windows, key, project, startedBy]);

  if (!change || !windows) return undefined;
  const current = state.key === `${key}|${project ?? ''}|${startedBy}`;
  return {
    change,
    spanMs: windows.spanMs,
    ...(current && state.before ? { before: state.before } : {}),
    ...(current && state.after ? { after: state.after } : {}),
    loading: !current || state.loading,
    ...(current && state.error ? { error: state.error } : {}),
  };
}

/** The median lead time of a side's listed runs that merged, or undefined. */
function medianLead(data: AutopilotRuns): number | undefined {
  const l = data.runs.flatMap((r) => (r.outcome === 'merged' && r.leadMs !== undefined ? [r.leadMs] : [])).sort((a, b) => a - b);
  return l.length ? l[Math.max(0, Math.ceil(0.5 * l.length) - 1)] : undefined;
}

/** Above the line while a change is compared: what changed, how long each side is, and the too-few-runs note. */
export function CompareBanner({ state, compared, onStop }: { state: CompareState; compared: Compared | undefined; onStop: () => void }) {
  const b = compared?.before.total ?? 0;
  const a = compared?.after.total ?? 0;
  return (
    <div className="mt-2 flex flex-col gap-1.5 px-3 py-2 rounded-lg border border-line-2 bg-card" role="region" aria-label="Before and after">
      <div className="flex items-center gap-3 flex-wrap">
        <span className="text-[12.5px] text-ink">
          Before and after <span className="font-semibold">{changeText(state.change)}</span>
        </span>
        <span className="text-[12px] text-ink-3 tabular-nums">{state.spanMs > 0 ? `${spanText(state.spanMs)} on each side` : 'Just changed: no time after it yet'}</span>
        {state.loading && <Spinner size={14} label="Loading the runs before and after" />}
        <Button size={28} variant="ghost" className="ml-auto" onClick={onStop}>
          Stop comparing
        </Button>
      </div>
      {state.error && (
        <p className="m-0 text-[12.5px] text-bad" role="alert">
          Couldn’t load the runs before and after: {state.error}
        </p>
      )}
      {compared && (
        <p className="m-0 text-[12px] text-ink-2 tabular-nums" data-testid="compare-totals">
          {plural(b, 'run')} before → {plural(a, 'run')} after
        </p>
      )}
      {compared && !compared.enough && <TooFewRuns compared={compared} />}
    </div>
  );
}

function TooFewRuns({ compared }: { compared: Compared }) {
  return (
    <p className="m-0 text-[12.5px] text-warn leading-normal" role="status" data-testid="compare-too-few">
      Too few runs to compare: {compared.before.total} before and {compared.after.total} after. The line needs at least {LINE_COMPARE_MIN_RUNS} on each side; the numbers below are shown as they are.
    </p>
  );
}

/** The inspector's Changes tab: the line's setting changes, newest first, each with its stage; choosing one compares it. */
export function ChangesTab({
  list,
  loading,
  error,
  selected,
  compare,
  title,
  onSelect,
  onClear,
  onShowLine,
}: {
  list: LineChange[] | undefined;
  loading: boolean;
  error?: string | undefined;
  /** The compared change's key. */
  selected: string | undefined;
  compare: { state: CompareState; compared: Compared | undefined } | undefined;
  title: (n: LineNode) => string;
  onSelect: (c: LineChange) => void;
  onClear: () => void;
  /** On a phone, where this tab covers the line and its banner: closes it, so the compared line shows. */
  onShowLine?: (() => void) | undefined;
}) {
  const ref = useRef<HTMLElement>(null);
  // The result stands above the list: on a phone the tapped change can be screens below it.
  useEffect(() => {
    if (selected && isPhone()) ref.current?.closest('[role="tabpanel"]')?.scrollTo?.({ top: 0 });
  }, [selected]);
  const now = Date.now();
  const leads = compare?.compared && compare.state.before && compare.state.after ? [medianLead(compare.state.before), medianLead(compare.state.after)] : undefined;
  return (
    <section ref={ref} aria-label="Changes" className="flex flex-col gap-3">
      <p className="m-0 text-[12.5px] text-ink-2 leading-normal">
        Settings that shape the line, as you changed them. Choose one to compare the runs that began before it with those that began after, over equal spans of up to 30 days.
      </p>
      {compare && onShowLine && (
        <>
          <p className="m-0 text-[12.5px] text-ink">
            Before and after <span className="font-semibold">{changeText(compare.state.change)}</span>
          </p>
          {compare.state.loading && <Spinner size={14} label="Loading the runs before and after" />}
          {compare.state.error && (
            <p className="m-0 text-[12.5px] text-bad" role="alert">
              Couldn’t load the runs before and after: {compare.state.error}
            </p>
          )}
          {compare.compared && !compare.compared.enough && <TooFewRuns compared={compare.compared} />}
        </>
      )}
      {compare?.compared && leads && (
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px] tabular-nums" aria-label="Before and after">
          <dt className="text-ink-3">Runs</dt>
          <dd className="m-0 text-ink">
            {compare.compared.before.total} → {compare.compared.after.total}
          </dd>
          <dt className="text-ink-3">Merged</dt>
          <dd className="m-0 text-ink">
            {compare.compared.before.outcomes.merged} → {compare.compared.after.outcomes.merged}
          </dd>
          <dt className="text-ink-3">Median lead time</dt>
          <dd className="m-0 text-ink">
            {leads[0] !== undefined ? flowDuration(leads[0]) : '–'} → {leads[1] !== undefined ? flowDuration(leads[1]) : '–'}
          </dd>
        </dl>
      )}
      {compare && onShowLine && (
        <Button size={28} variant="secondary" className="self-start" onClick={onShowLine}>
          Show on the line
        </Button>
      )}
      {error && (
        <p className="m-0 text-[12.5px] text-bad" role="alert">
          Couldn’t load the changes: {error}
        </p>
      )}
      {list === undefined ? (
        loading ? (
          <Spinner size={14} label="Loading the changes" />
        ) : null
      ) : list.length === 0 ? (
        <p className="m-0 text-[12.5px] text-ink-3 leading-normal">No change yet. When you change a setting of the line (here or in Settings), it shows here with the date, so you can see whether it helped.</p>
      ) : (
        <>
          <h3 className={SECTION_LABEL}>Changes, newest first</h3>
          <ul className="m-0 p-0 list-none flex flex-col gap-1" aria-label="Setting changes">
            {list.map((c) => {
              const k = changeKey(c);
              const on = k === selected;
              return (
                <li key={k} className="flex">
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => (on ? onClear() : onSelect(c))}
                    className={cn(
                      'w-full text-left flex flex-col gap-0.5 px-2.5 py-2 rounded-lg border cursor-pointer font-[inherit] bg-transparent',
                      on ? 'border-accent bg-selected' : 'border-line-2 hover:border-line-3',
                    )}
                  >
                    <span className="text-[12.5px] text-ink tabular-nums">
                      {changeText(c)} · {agoText(c.at, now)}
                    </span>
                    <span className="text-[12px] text-ink-3">
                      {title(LINE_CHANGE_STAGE[c.setting])}
                      {c.projectId ? ' · a project’s own setting' : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
