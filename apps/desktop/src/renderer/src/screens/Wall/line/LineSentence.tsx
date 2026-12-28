import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Scope } from '@oide/protocol';
import { useLandsItself } from '../../../lib/useLandsItself';
import { agentsInScope, isNeedsYou, useAgents } from '../../../stores/agents';
import { useNow } from '../actions';
import { lineSentence, readyWait, usualTimes } from './lineTimes';
import { useLineHistory, useLineHistoryLoader, useLineRuns } from './useLineHistory';

/** The oldest wait for the person in Finished, over the whole scope: a search does not change it. */
export function useReadyWait(scope: Scope): { ready: number; waitMs: number | undefined } {
  const runs = useLineRuns(scope);
  const landsItself = useLandsItself();
  const { count, since } = useAgents(useShallow((s) => readyWait(agentsInScope(s.byId, s.order, scope), runs, landsItself)));
  const now = useNow();
  return { ready: count, waitMs: since === undefined ? undefined : Math.max(0, now - since) };
}

/** The line's bar says where work is held up. Mounted while the Line is open, so it also loads the line's history. */
export function LineSentence({ scope }: { scope: Scope }) {
  useLineHistoryLoader(scope);
  const runs = useLineRuns(scope);
  const usualMs = useMemo(() => usualTimes(runs).ready, [runs]);
  const { ready, waitMs } = useReadyWait(scope);
  const needs = useAgents((s) => agentsInScope(s.byId, s.order, scope).filter(isNeedsYou).length);
  // With no work on the line at all there is nothing to say about it.
  const hasWork = useAgents((s) => s.loaded && agentsInScope(s.byId, s.order, scope).length > 0);
  const hasLanded = useLineHistory((s) => !!s.landed?.length);
  const sentence = hasWork || hasLanded ? lineSentence({ ready, needs, waitMs, usualMs }) : undefined;
  if (!sentence) return null;
  return (
    <p data-testid="line-sentence" className="m-0 min-w-[200px] basis-0 grow-3 text-[13px] leading-4 text-ink-3 @max-[705px]/wall:order-last @max-[705px]/wall:basis-full">
      {sentence.slowest && (
        <>
          <span aria-hidden="true" className="inline-block w-[7px] h-[7px] mr-2 rounded-full bg-review align-[1px]" />
          Slowest step: <b className="font-semibold text-ink">merging</b>.{' '}
        </>
      )}
      {sentence.text}
    </p>
  );
}
