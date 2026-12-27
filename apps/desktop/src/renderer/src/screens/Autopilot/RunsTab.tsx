/**
 * The Autopilot inspector's Runs tab (wiki screen-autopilot.md › Runs): the runs `autopilot.runs` listed for the range,
 * scope and Started by, newest first, filtered by a title search and, from the graph, by a stage they went through
 * (`through`) or an edge they took (`took`). Selecting one (the route's `runId`) traces it on the line and shows its
 * timeline here, with Open agent, Open card and Review changes. The list is a listbox: arrow keys move, Enter
 * selects, Esc clears the selection and the trace.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { LINE_RUNS_LIMIT, type AutopilotRuns, type LineNode, type LineRun } from '@oide/protocol';
import { Button, IconButton, Icon, TextField, cn, isPhone } from '@oide/ui';
import { invokeOr } from '../../lib/bridge';
import { flowDuration } from '../../lib/format';
import { trackAutopilotRunOpened } from '../../lib/telemetry';
import { useAgents } from '../../stores/agents';
import { navigate } from '../../stores/router';
import { GATE_TEXT, OUTCOME_LABEL, STARTER_LABEL, clockText, filterRuns, roundsText, runTitle, runWaits, startedText, stepText, tookText } from './runs';

const SECTION_LABEL = 'm-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

const OUTCOME_TONE: Record<LineRun['outcome'], string> = { merged: 'text-ok', discarded: 'text-ink-3', archived: 'text-ink-3', open: 'text-review' };

export interface RunsTabProps {
  data: AutopilotRuns | undefined;
  loading: boolean;
  /** Under Anyone each run says who started it. */
  startedBy: 'autopilot' | 'any';
  /** "the last 7 days". */
  range: string;
  /** A stage's title ("Needs you"). */
  title: (node: LineNode) => string;
  through?: LineNode | undefined;
  took?: string | undefined;
  runId?: string | undefined;
  onSelect: (run: LineRun) => void;
  onClear: () => void;
  onClearThrough: () => void;
  onClearTook: () => void;
  /** On a phone, where this tab covers the line: closes it, so the traced run shows. */
  onShowLine?: (() => void) | undefined;
}

/** Whether each board still exists (`artifacts.list`), once a run with a card is selected; undefined until known. */
function useBoards(wanted: boolean): ReadonlySet<string> | undefined {
  const [ids, setIds] = useState<ReadonlySet<string> | undefined>();
  useEffect(() => {
    if (!wanted || ids) return;
    let live = true;
    invokeOr('artifacts.list', { kind: 'board' }, null).then(
      (list) => live && list && setIds(new Set(list.map((a) => a.id))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [wanted, ids]);
  return ids;
}

export function RunsTab(p: RunsTabProps) {
  const [query, setQuery] = useState('');
  const runs = useMemo(() => (p.data ? filterRuns(p.data.runs, { through: p.through, took: p.took, query }) : []), [p.data, p.through, p.took, query]);
  const selected = p.runId ? p.data?.runs.find((r) => r.agentId === p.runId) : undefined;
  const [active, setActive] = useState<string | undefined>(p.runId);
  const activeIndex = Math.max(0, runs.findIndex((r) => r.agentId === (active ?? p.runId)));
  const listId = useId();
  const optionId = (agentId: string) => `${listId}-${agentId}`;

  const choose = (r: LineRun) => {
    setActive(r.agentId);
    if (r.agentId === p.runId) return;
    trackAutopilotRunOpened(r.outcome, r.rounds);
    p.onSelect(r);
  };

  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (!runs.length) return;
    const at = (i: number) => {
      e.preventDefault();
      const r = runs[Math.max(0, Math.min(runs.length - 1, i))]!;
      setActive(r.agentId);
      document.getElementById(optionId(r.agentId))?.scrollIntoView?.({ block: 'nearest' });
    };
    if (e.key === 'ArrowDown') at(activeIndex + 1);
    else if (e.key === 'ArrowUp') at(activeIndex - 1);
    else if (e.key === 'Home') at(0);
    else if (e.key === 'End') at(runs.length - 1);
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      choose(runs[activeIndex]!);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || !p.runId) return;
    e.preventDefault();
    e.stopPropagation();
    setActive(undefined);
    p.onClear();
  };

  const activeRun = runs[activeIndex];
  return (
    <div className="flex flex-col gap-3 min-h-0" onKeyDown={onKeyDown}>
      {selected && <RunDetail run={selected} title={p.title} onClear={p.onClear} onShowLine={p.onShowLine} />}

      <TextField label="Search runs" hideLabel type="search" placeholder="Search by title" value={query} onChange={(e) => setQuery(e.target.value)} size={28} />

      {(p.through || p.took) && (
        <ul aria-label="Filters" className="m-0 p-0 list-none flex flex-wrap gap-1.5">
          {p.through && <FilterTag text={`Through: ${p.title(p.through)}`} onRemove={p.onClearThrough} />}
          {p.took && <FilterTag text={tookText(p.took, p.title)} onRemove={p.onClearTook} />}
        </ul>
      )}

      {p.data?.more && (
        <p className="m-0 text-[12px] text-ink-3" role="note">
          Only the newest {LINE_RUNS_LIMIT} runs are listed.
        </p>
      )}

      {!p.data ? (
        <p className="m-0 text-[12.5px] text-ink-3" role="status">
          {p.loading ? 'Loading past runs…' : 'No past runs to show.'}
        </p>
      ) : runs.length === 0 ? (
        <p className="m-0 text-[12.5px] text-ink-3" role="status">
          {p.data.runs.length === 0 ? `No runs in ${p.range}.` : 'No run matches.'}
        </p>
      ) : (
        <ul
          role="listbox"
          aria-label="Runs"
          tabIndex={0}
          aria-activedescendant={activeRun ? optionId(activeRun.agentId) : undefined}
          onKeyDown={onListKey}
          className="m-0 p-0 list-none flex flex-col gap-1 rounded-[8px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        >
          {runs.map((r) => (
            <RunOption key={r.agentId} id={optionId(r.agentId)} run={r} selected={r.agentId === p.runId} active={r === activeRun} anyone={p.startedBy === 'any'} onChoose={() => choose(r)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function FilterTag({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <li className="flex items-center gap-1 pl-2 pr-0.5 h-6 touch:h-auto touch:min-h-11 rounded-[6px] bg-selected text-[12px] text-ink-2">
      <span>{text}</span>
      <button
        type="button"
        aria-label={`Remove the filter ${text}`}
        onClick={onRemove}
        className="w-5 h-5 touch:w-11 touch:h-11 touch:shrink-0 grid place-items-center rounded-[4px] bg-transparent border-0 p-0 cursor-pointer text-ink-3 hover:text-ink hover:bg-card"
      >
        <Icon name="close" size={12} />
      </button>
    </li>
  );
}

function RunOption({ id, run, selected, active, anyone, onChoose }: { id: string; run: LineRun; selected: boolean; active: boolean; anyone: boolean; onChoose: () => void }) {
  const at = run.approvedAt ?? run.startedAt;
  const started = at !== undefined ? startedText(at) : 'Start not recorded';
  const label = [
    runTitle(run),
    OUTCOME_LABEL[run.outcome],
    ...(run.leadMs !== undefined ? [`lead time ${flowDuration(run.leadMs)}`] : []),
    roundsText(run),
    at !== undefined ? `started ${started}` : started,
    ...(anyone ? [STARTER_LABEL[run.startedBy].toLowerCase()] : []),
  ].join(', ');
  return (
    <li
      id={id}
      role="option"
      aria-label={label}
      aria-selected={selected}
      data-run={run.agentId}
      onClick={onChoose}
      className={cn(
        'flex flex-col gap-0.5 px-2.5 py-2 rounded-[8px] border cursor-pointer',
        selected ? 'border-accent bg-selected' : active ? 'border-line-3 bg-card' : 'border-transparent hover:bg-card',
      )}
    >
      <span className="flex items-baseline gap-2 min-w-0">
        <span className="flex-1 min-w-0 truncate phone:whitespace-normal text-[13px] text-ink">{runTitle(run)}</span>
        <span data-outcome className={cn('shrink-0 text-[11.5px] font-medium', OUTCOME_TONE[run.outcome])}>
          {OUTCOME_LABEL[run.outcome]}
        </span>
      </span>
      <span className="text-[12px] text-ink-2 tabular-nums truncate phone:whitespace-normal">
        {run.leadMs !== undefined ? `${flowDuration(run.leadMs)} · ` : ''}
        {roundsText(run)}
      </span>
      <span className="text-[11.5px] text-ink-3 tabular-nums truncate phone:whitespace-normal">
        {started}
        {anyone ? ` · ${STARTER_LABEL[run.startedBy]}` : ''}
      </span>
    </li>
  );
}

function RunDetail({ run, title, onClear, onShowLine }: { run: LineRun; title: (node: LineNode) => string; onClear: () => void; onShowLine: (() => void) | undefined }) {
  const ref = useRef<HTMLElement>(null);
  // It opens above the list: on a phone the tapped row can be screens below it.
  useEffect(() => {
    if (isPhone()) ref.current?.closest('[role="tabpanel"]')?.scrollTo?.({ top: 0 });
  }, [run.agentId]);
  const agent = useAgents((s) => s.byId[run.agentId]);
  const card = run.boardId && run.cardId ? { boardId: run.boardId, cardId: run.cardId } : undefined;
  const boards = useBoards(Boolean(card));
  const boardGone = card && boards ? !boards.has(card.boardId) : false;
  const waits = runWaits(run);
  const reviewable = agent && !agent.archived && Boolean(agent.worktreePath);
  return (
    <section ref={ref} aria-label="Run" className="flex flex-col gap-2 pb-3 border-b border-line">
      <div className="flex items-center gap-2">
        <h2 className="m-0 text-[15px] font-semibold text-ink flex-1 min-w-0 truncate phone:whitespace-normal">{runTitle(run)}</h2>
        <IconButton icon="close" aria-label="Clear the run" onClick={onClear} />
      </div>
      <p className="m-0 text-[12.5px] text-ink-2 tabular-nums">
        <span className={OUTCOME_TONE[run.outcome]}>{OUTCOME_LABEL[run.outcome]}</span>
        {run.leadMs !== undefined ? ` · lead time ${flowDuration(run.leadMs)}` : ''} · {roundsText(run)}
      </p>
      <div className="flex flex-wrap gap-2">
        {onShowLine && (
          <Button size={28} variant="secondary" onClick={onShowLine}>
            Show on the line
          </Button>
        )}
        <Button size={28} variant="secondary" onClick={() => navigate('focus', { agentId: run.agentId })}>
          Open agent
        </Button>
        {card && (
          <Button
            size={28}
            variant="ghost"
            disabled={boardGone}
            title={boardGone ? 'The card’s board was deleted' : undefined}
            onClick={() => navigate('artifacts', { artifactId: card.boardId, open: true, cardId: card.cardId })}
          >
            Open card
          </Button>
        )}
        {reviewable && (
          <Button size={28} variant="ghost" onClick={() => navigate('review', { agentId: run.agentId })}>
            Review changes
          </Button>
        )}
      </div>
      {boardGone && <p className="m-0 text-[12px] text-ink-3">The card’s board was deleted</p>}

      <h3 className={SECTION_LABEL}>Timeline</h3>
      {run.steps.length === 0 ? (
        <p className="m-0 text-[12.5px] text-ink-3">No steps were recorded for this run.</p>
      ) : (
        <ol aria-label="Timeline" className="m-0 p-0 list-none flex flex-col gap-1 text-[12.5px] tabular-nums">
          {run.steps.map((s, i) => (
            <li key={i} data-step={s.node} className={cn('pl-3 border-l-2', s.kind === 'flow' ? 'border-line-2 text-ink-2' : 'border-accent text-ink')}>
              {stepText(s, title)}
              {s.node === 'dispatch' && waits.length > 0 && (
                <ul aria-label="Why it waited" className="m-0 mt-0.5 p-0 pl-2.5 list-none flex flex-col gap-0.5 text-[12px] text-ink-3">
                  {waits.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
          {run.gate && (
            <li data-step="gate" className="pl-3 border-l-2 border-line-2 text-ink-2">
              {GATE_TEXT[run.gate]}
            </li>
          )}
          <li data-step="outcome" className="pl-3 border-l-2 border-line-2 text-ink">
            {OUTCOME_LABEL[run.outcome]}
            {run.endedAt !== undefined ? ` · ${clockText(run.endedAt)}` : run.outcome === 'open' ? ' · still on the line' : ''}
          </li>
        </ol>
      )}
    </section>
  );
}
