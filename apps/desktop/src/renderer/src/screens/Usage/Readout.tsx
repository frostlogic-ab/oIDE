/**
 * Reading a chart without a pointer that hovers (docs/wiki/pages/screen-usage.md › On a phone): a tap on or near a bar puts
 * that period's numbers in a line under the chart, where they stay until another tap. The arrows go one bar on, for bars
 * thinner than a finger. With a mouse in a wide window the charts keep their tooltips and none of this renders.
 */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { IconButton } from '@oide/ui';
import { usePhone, useTouch } from '../../lib/phone';

export interface TapToRead {
  /** The numbers go in the line under the chart, not in a tooltip. */
  on: boolean;
  /** The picked bar, -1 for none. */
  index: number;
  count: number;
  pick: (index: number) => void;
  /** Picks the bar nearest to `clientX`; the bars share the width from `left` on. */
  pickNear: (clientX: number, left: number, width: number) => void;
}

/** `keys` are the bars': a bar stays picked when the numbers load again, and is dropped when its period is gone. */
export function useTapToRead(keys: readonly string[]): TapToRead {
  const phone = usePhone();
  const touch = useTouch();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const pick = (index: number) => setPicked(keys[index]);
  return {
    on: phone || touch,
    index: picked === undefined ? -1 : keys.indexOf(picked),
    count: keys.length,
    pick,
    pickNear: (clientX, left, width) => {
      if (width > 0) pick(Math.max(0, Math.min(keys.length - 1, Math.floor(((clientX - left) / width) * keys.length))));
    },
  };
}

/** The line under the chart: the picked bar's numbers between the two arrows, or how to get them. */
export function Readout({ tap, children }: { tap: TapToRead; children: ReactNode }) {
  const picked = tap.index >= 0;
  return (
    <div className="flex items-center gap-1 mt-1 min-h-11" data-testid="chart-readout">
      {picked && <IconButton icon="chevron-left" aria-label="Previous bar" disabled={tap.index === 0} onClick={() => tap.pick(tap.index - 1)} />}
      <div className="flex-1 min-w-0 text-center text-[11.5px] text-ink-3" role="status">
        {picked ? children : 'Tap a bar for its numbers'}
      </div>
      {picked && <IconButton icon="chevron-right" aria-label="Next bar" disabled={tap.index === tap.count - 1} onClick={() => tap.pick(tap.index + 1)} />}
    </div>
  );
}

/** The element's width in pixels, followed while `on`; `fallback` until it is measured. */
export function useWidth(ref: RefObject<HTMLElement | null>, on: boolean, fallback: number): number {
  const [width, setWidth] = useState(fallback);
  const last = useRef(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const measure = () => {
      const w = Math.round(el.clientWidth);
      if (w > 0 && w !== last.current) setWidth((last.current = w));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [ref, on]);
  return width;
}
