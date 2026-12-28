/**
 * The line (ADR 0067, docs/wiki/pages/screen-wall.md › The line): the river of work, and under it every agent as one row,
 * in five columns by the step its work is in, so it shows where work piles up; at the bottom what waits for an answer. `lib/line.ts` decides steps, marks and order; the Wall screen
 * (`../index.tsx`) draws the bar and the notices above it and owns the keys.
 *
 * Narrow (the design's 760px layout, as `@max-[705px]/wall`: 760px less the rail): the page scrolls, the answers come
 * right under the river and the columns stack. Window zoom makes the room this small long before the window's own width does.
 * Under 480px (a phone) each agent has a row of its own; there and by touch the rows and chips say more and are larger (`useRowText`).
 */
import type { Scope } from '@oide/protocol';
import { LINE_STEPS } from '../../../lib/line';
import { AnswerStrip } from './AnswerStrip';
import { LandedColumn } from './LandedColumn';
import { LineColumn } from './LineColumn';
import { River, RiverChips } from './River';

export function LineView({ scope, query }: { scope: Scope; query: string }) {
  return (
    <div role="group" aria-label="The line" className="flex flex-col flex-1 min-h-0 @max-[705px]/wall:flex-none @max-[705px]/wall:[reading-flow:flex-visual]">
      <River scope={scope} query={query} />
      <RiverChips scope={scope} query={query} />
      {/* Below the answers when narrow; `reading-flow` above makes Tab follow what is on screen. */}
      <div className="flex flex-1 min-h-0 border-t border-line-6 @max-[705px]/wall:order-last @max-[705px]/wall:flex-none @max-[705px]/wall:flex-col @max-[705px]/wall:border-t-0">
        {LINE_STEPS.map((step) =>
          step === 'landed' ? <LandedColumn key={step} scope={scope} query={query} /> : <LineColumn key={step} step={step} scope={scope} query={query} />,
        )}
      </div>
      <AnswerStrip scope={scope} query={query} />
    </div>
  );
}
