/**
 * The line (ADR 0067, docs/wiki/pages/screen-wall.md › The line): the river of work, and under it every agent as one row,
 * in five columns by the step its work is in, so it shows where work piles up; at the bottom what waits for an answer. `lib/line.ts` decides steps, marks and order; the Wall screen
 * (`../index.tsx`) draws the bar and the notices above it and owns the keys.
 */
import type { Scope } from '@oide/protocol';
import { LINE_STEPS } from '../../../lib/line';
import { AnswerStrip } from './AnswerStrip';
import { LandedColumn } from './LandedColumn';
import { LineColumn } from './LineColumn';
import { River } from './River';

export function LineView({ scope, query }: { scope: Scope; query: string }) {
  return (
    <div role="group" aria-label="The line" className="flex flex-col flex-1 min-h-0">
      <River scope={scope} query={query} />
      <div className="flex flex-1 min-h-0 border-t border-line-6">
        {LINE_STEPS.map((step) =>
          step === 'landed' ? <LandedColumn key={step} scope={scope} query={query} /> : <LineColumn key={step} step={step} scope={scope} query={query} />,
        )}
      </div>
      <AnswerStrip scope={scope} query={query} />
    </div>
  );
}
