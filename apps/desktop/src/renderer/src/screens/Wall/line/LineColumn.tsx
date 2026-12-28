import { Children, memo, useMemo, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Scope } from '@oide/protocol';
import { cn } from '@oide/ui';
import { LineRow } from '../../../components/LineRow';
import { lineMarkOf, sortStep, type LineStep } from '../../../lib/line';
import { useAgent, useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { tileDomId } from '../components/AgentTile';
import { QueueHelp } from '../components/RunningLimit';
import { inWallView, queryWords } from '../logic';
import { rowLight, useWall } from '../wallState';
import { useReadyWait } from './LineSentence';
import { usualText, usualTimes, type TimedStep } from './lineTimes';
import { useLineRuns } from './useLineHistory';
import { useNotMerging } from './useReadyWork';

/** The help lines say only what is known: how long a step usually takes replaces them once runs say so. */
export const COLUMNS: Record<LineStep, { title: string; help?: string }> = {
  queued: { title: 'Queued', help: 'Waits for a free slot' },
  working: { title: 'Working', help: 'What needs you comes first' },
  checking: { title: 'Checking', help: 'In checks or review' },
  ready: { title: 'Finished', help: 'Not merged yet' },
  landed: { title: 'Landed today' },
};

/**
 * One step of the line: its heading, a line of help and a row per agent; the river above says how many there are. The
 * rows scroll inside the column. Subscribes to its own agents' ids, so an activity line re-renders one row and no column.
 */
export function LineColumn({ step, scope, query }: { step: Exclude<LineStep, 'landed'>; scope: Scope; query: string }) {
  const projects = useProjects((s) => s.list);
  const words = queryWords(query);
  const ids = useAgents(
    useShallow((s) => {
      const shown = s.order.map((id) => s.byId[id]).filter((a) => inWallView(a, { scope, words, projects }));
      return sortStep(step, shown).map((a) => a.id);
    }),
  );
  const { help } = COLUMNS[step];
  return (
    <StepColumn step={step} help={step === 'queued' ? ids.length > 0 ? <QueueHelp /> : help : <StepHelp step={step} scope={scope} fallback={help} />}>
      {ids.map((id) => (
        <ColumnRow key={id} agentId={id} />
      ))}
    </StepColumn>
  );
}

/** "Usually 48m each", from the runs; the step's own help line without them. */
function StepHelp({ step, scope, fallback }: { step: TimedStep; scope: Scope; fallback: string | undefined }) {
  const runs = useLineRuns(scope);
  const usual = useMemo(() => usualTimes(runs)[step], [runs, step]);
  const { waitMs } = useReadyWait(scope);
  const known = usualText(step, usual, waitMs);
  return known ? <span className={cn(known.late && 'text-review')}>{known.text}</span> : fallback;
}

/** A column's frame. Narrow: a block of the scrolling page, its heading on one line and its rows in two text columns, in one under 480px. */
export function StepColumn({ step, help, children }: { step: LineStep; help?: ReactNode; children?: ReactNode }) {
  const { title } = COLUMNS[step];
  const working = step === 'working';
  return (
    <section aria-label={title} data-step={step} className={cn('flex flex-col min-w-0 basis-0 border-l border-line-6 first:border-l-0 @max-[705px]/wall:basis-auto @max-[705px]/wall:border-l-0 @max-[705px]/wall:border-b', working ? 'grow-3' : 'grow')}>
      <header className="shrink-0 px-3.5 pt-3 pb-2.5 @max-[705px]/wall:flex @max-[705px]/wall:items-baseline @max-[705px]/wall:justify-between @max-[705px]/wall:gap-3 @max-[705px]/wall:px-4 @max-[705px]/wall:pb-2">
        <h2 className="m-0 text-[13px] font-semibold">{title}</h2>
        {help && (
          <p className="m-0 mt-[3px] text-[11px] text-ink-3 @max-[705px]/wall:mt-0" data-testid="line-help">
            {help}
          </p>
        )}
      </header>
      <div className="flex-1 min-h-0 overflow-x-hidden overflow-y-auto @max-[705px]/wall:flex-none @max-[705px]/wall:overflow-visible">
        {Children.count(children) > 0 && <ul className={cn('list-none m-0 px-2 pt-0 pb-3 @max-[705px]/wall:px-2.5 @max-[705px]/wall:columns-2 @max-[705px]/wall:gap-x-2 max-[480px]:columns-1!', working && 'columns-3 gap-x-2')}>{children}</ul>}
      </div>
    </section>
  );
}

const openInFocus = (agentId: string) => navigate('focus', { agentId });

/**
 * One agent on the line. A click or Enter opens Focus. It has the tile's DOM id, so whatever goes to an agent's tile (N,
 * the banners) finds its row here. Subscribes to its own agent only.
 */
const ColumnRow = memo(function ColumnRow({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  const focused = useWall((s) => s.focusedId === agentId);
  const highlighted = useWall((s) => s.highlighted[agentId] === true);
  const notMerging = useNotMerging((s) => s.why[agentId]);
  const mark = agent && lineMarkOf(agent)?.mark;
  const light = useWall((s) => mark && rowLight(s, agentId, mark));
  if (!agent || !mark) return null;
  return (
    <LineRow
      agent={agent}
      surface="wall_line"
      id={tileDomId(agentId)}
      focused={focused}
      highlighted={highlighted}
      // An agent that just got its answer stays bright while the pointer is on the next card.
      light={highlighted && light === 'dimmed' ? undefined : light}
      notMerging={notMerging}
      tipHint="Click to open in Focus"
      onOpen={openInFocus}
      onFocus={useWall.getState().setFocused}
    />
  );
});
