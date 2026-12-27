import { memo, useMemo, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Scope } from '@oide/protocol';
import { cn } from '@oide/ui';
import { LineRow } from '../../../components/LineRow';
import { lineMarkOf, sortStep, type LineStep } from '../../../lib/line';
import { useAgent, useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { tileDomId } from '../components/AgentTile';
import { inWallView, queryWords } from '../logic';
import { useWall } from '../wallState';
import { useReadyWait } from './LineSentence';
import { usualText, usualTimes, type TimedStep } from './lineTimes';
import { useLineRuns } from './useLineHistory';

/** The help lines say only what is known: how long a step usually takes replaces them once runs say so. */
const COLUMNS: Record<LineStep, { title: string; help?: string }> = {
  queued: { title: 'Queued', help: 'Waits for a free slot' },
  working: { title: 'Working', help: 'What needs you comes first' },
  checking: { title: 'Checking', help: 'In checks or review' },
  ready: { title: 'Ready to merge', help: 'Not merged yet' },
  landed: { title: 'Landed today' },
};

/**
 * One step of the line: its heading, how many agents are in it, a line of help and a row per agent. The rows scroll
 * inside the column. Subscribes to its own agents' ids, so an activity line re-renders one row and no column.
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
    <StepColumn step={step} count={ids.length} help={step === 'queued' ? help : <StepHelp step={step} scope={scope} fallback={help} />}>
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

/** A column's frame. Without a `count` it is only its heading. */
export function StepColumn({ step, count, help, children }: { step: LineStep; count?: number; help?: ReactNode; children?: ReactNode }) {
  const { title } = COLUMNS[step];
  const working = step === 'working';
  return (
    <section aria-label={title} data-step={step} className={cn('flex flex-col min-w-0 basis-0 border-l border-line-6 first:border-l-0', working ? 'grow-3' : 'grow')}>
      <header className="shrink-0 px-3.5 pt-3 pb-2.5">
        <h2 className="m-0 text-[13px] font-semibold">{title}</h2>
        {count !== undefined && (
          <p className="m-0 mt-1 text-[18px] font-semibold tracking-[-0.01em] tabular-nums" data-testid="line-count">
            {count}
            <span className="sr-only"> {count === 1 ? 'agent' : 'agents'}</span>
          </p>
        )}
        {help && (
          <p className="m-0 mt-[3px] text-[11px] text-ink-3" data-testid="line-help">
            {help}
          </p>
        )}
      </header>
      <div className="flex-1 min-h-0 overflow-x-hidden overflow-y-auto">
        {!!count && <ul className={cn('list-none m-0 px-2 pt-0 pb-3', working && 'columns-3 gap-x-2')}>{children}</ul>}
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
  if (!agent || !lineMarkOf(agent)) return null;
  return (
    <LineRow
      agent={agent}
      surface="wall_line"
      id={tileDomId(agentId)}
      focused={focused}
      highlighted={highlighted}
      tipHint="Click to open in Focus"
      onOpen={openInFocus}
      onFocus={useWall.getState().setFocused}
    />
  );
});
