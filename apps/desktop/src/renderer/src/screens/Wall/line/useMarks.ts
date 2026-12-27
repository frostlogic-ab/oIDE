/** Which marks the line shows (docs/wiki/pages/screen-wall.md › The Line view): the river counts them, the legend explains them. */
import { useShallow } from 'zustand/react/shallow';
import type { Scope } from '@oide/protocol';
import { LINE_MARKS, lineMarkOf, type LineMark } from '../../../lib/line';
import { useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { inWallView, queryWords } from '../logic';
import { useLandedShown } from './useLineHistory';

/** How many agents have each mark, after scope and search. Landed work is archived, so it is not counted here. */
export function useMarkCounts(scope: Scope, query: string): Record<LineMark, number> {
  const projects = useProjects((s) => s.list);
  const words = queryWords(query);
  return useAgents(
    useShallow((s) => {
      const count = Object.fromEntries(LINE_MARKS.map((mark) => [mark, 0])) as Record<LineMark, number>;
      for (const id of s.order) {
        const a = s.byId[id];
        const at = inWallView(a, { scope, words, projects }) ? lineMarkOf(a) : undefined;
        if (at) count[at.mark]++;
      }
      return count;
    }),
  );
}

/** The marks that at least one row of the line has now, landed ones too, in the order of `LINE_MARKS`. */
export function useMarksShown(scope: Scope, query: string): LineMark[] {
  const live = useMarkCounts(scope, query);
  const landed = useLandedShown(scope, query)?.length ?? 0;
  return LINE_MARKS.filter((mark) => (mark === 'landed' ? landed : live[mark]) > 0);
}
