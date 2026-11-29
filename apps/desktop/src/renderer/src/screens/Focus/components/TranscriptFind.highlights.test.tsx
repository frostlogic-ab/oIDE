// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIND_HIGHLIGHT, useFindHighlights, type TranscriptFind } from './TranscriptFind';
import type { ViewRow } from './rows';

/** The highlight walk re-reads the DOM, but at most once per animation frame. */

const rows = [{ key: 'r0' }] as unknown as ViewRow[];
const find = (over: Partial<TranscriptFind> = {}): TranscriptFind =>
  ({ open: true, query: 'needle', matches: [], current: 0, matchKeys: new Set(['r0']), currentKey: 'r0', currentOccurrence: 0, ...over }) as unknown as TranscriptFind;

function Probe({ f, text }: { f: TranscriptFind; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useFindHighlights(ref, rows, f);
  return (
    <div ref={ref}>
      <p data-index="0">{text}</p>
    </div>
  );
}

let frames: Array<() => void>;
const registry = new Map<string, unknown>();

beforeEach(() => {
  frames = [];
  registry.clear();
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('CSS', { highlights: { set: (k: string, v: unknown) => registry.set(k, v), delete: (k: string) => registry.delete(k) } });
  vi.stubGlobal('Highlight', class { ranges: Range[]; constructor(...r: Range[]) { this.ranges = r; } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useFindHighlights', () => {
  it('coalesces renders (streaming tokens) into one DOM walk per frame', () => {
    const f = find();
    const { rerender } = render(<Probe f={f} text="a Needle" />);
    rerender(<Probe f={f} text="a Needle here" />);
    rerender(<Probe f={f} text="a Needle here too" />);
    expect(frames).toHaveLength(1);
    const walk = vi.spyOn(document, 'createTreeWalker');
    frames.shift()!();
    expect(walk).toHaveBeenCalledTimes(1);
    expect((registry.get(FIND_HIGHLIGHT) as { ranges: Range[] } | undefined)).toBeDefined();
    // The next render schedules the next pass.
    rerender(<Probe f={f} text="a Needle here too!" />);
    expect(frames).toHaveLength(1);
  });

  it('does no work while find is closed or the query is empty, and clears what it painted', () => {
    const { rerender } = render(<Probe f={find()} text="a Needle" />);
    frames.shift()!();
    expect(registry.has(FIND_HIGHLIGHT)).toBe(true);
    rerender(<Probe f={find({ open: false })} text="a Needle" />);
    expect(registry.has(FIND_HIGHLIGHT)).toBe(false);
    rerender(<Probe f={find({ query: ' ' })} text="a Needle again" />);
    expect(frames).toHaveLength(0);
  });
});
