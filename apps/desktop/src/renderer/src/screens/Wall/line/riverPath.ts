/**
 * The shape of the river (docs/wiki/pages/screen-wall.md › The river): one body along the five steps, as thick in each as
 * the work there, and layers inside Working that rise from the body's lower edge. Pure numbers to SVG path data.
 *
 * Every path has the same commands whatever the counts, so the browser can ease `d` from one shape to the next.
 */
import { LINE_STEPS, type LineStep } from '../../../lib/line';

export const RIVER_WIDTH = 1000;
export const RIVER_HEIGHT = 112;
/** The columns' widths, as in LineColumn.tsx. */
export const STEP_UNITS: Record<LineStep, number> = { queued: 1, working: 3, checking: 1, ready: 1, landed: 1 };

/** From this many agents on a step is as thick as it gets. */
const MAX_AGENTS = 36;
const MAX_THICK = 100;
/** An empty step is still a thin stream. */
const MIN_THICK = 3;
/** The body is level inside a step and bends in the gap between two: this far, in column units, on each side of the line. */
const GAP = 0.12;
const MIDDLE = RIVER_HEIGHT / 2;

const n = (v: number): string => v.toFixed(1);

function thickness(agents: number): number {
  return Math.max(MIN_THICK, (Math.min(agents, MAX_AGENTS) / MAX_AGENTS) * MAX_THICK);
}

/** Where the body is level in each step, from left to right. */
const LEVEL: Record<LineStep, { from: number; to: number }> = (() => {
  const total = LINE_STEPS.reduce((sum, step) => sum + STEP_UNITS[step], 0);
  let at = 0;
  const spans = LINE_STEPS.map((step) => {
    const from = at + GAP;
    at += STEP_UNITS[step];
    return [step, { from: (from / total) * RIVER_WIDTH, to: ((at - GAP) / total) * RIVER_WIDTH }];
  });
  return Object.fromEntries(spans);
})();

/** An S-curve between two level parts. */
const bend = (x0: number, y0: number, x1: number, y1: number): string => {
  const mid = n((x0 + x1) / 2);
  return `C${mid} ${n(y0)} ${mid} ${n(y1)} ${n(x1)} ${n(y1)}`;
};

/** The whole river, from the left edge to the right one. */
export function riverBody(counts: Record<LineStep, number>): string {
  const spans = LINE_STEPS.map((step) => ({ ...LEVEL[step], half: thickness(counts[step]) / 2 }));
  const first = spans[0]!;
  const last = spans.at(-1)!;
  let top = `M0 ${n(MIDDLE - first.half)}`;
  let bottom = '';
  spans.forEach((s, i) => {
    const before = spans[i - 1];
    if (before) {
      top += bend(before.to, MIDDLE - before.half, s.from, MIDDLE - s.half);
      bottom = bend(s.from, MIDDLE + s.half, before.to, MIDDLE + before.half) + bottom;
    } else top += `L${n(s.from)} ${n(MIDDLE - s.half)}`;
    top += `L${n(s.to)} ${n(MIDDLE - s.half)}`;
    bottom = `L${n(s.to)} ${n(MIDDLE + s.half)}L${n(s.from)} ${n(MIDDLE + s.half)}` + bottom;
  });
  return `${top}L${RIVER_WIDTH} ${n(MIDDLE - last.half)}L${RIVER_WIDTH} ${n(MIDDLE + last.half)}${bottom}L0 ${n(MIDDLE + first.half)}Z`;
}

/** `agents` of the `working` ones as a layer on the body's lower edge, their share of its thickness. None: a flat line, which draws nothing. */
export function riverLayer(agents: number, working: number): string {
  const { from, to } = LEVEL.working;
  const base = MIDDLE + thickness(working) / 2;
  const top = base - (working > 0 ? (Math.min(agents, working) / working) * thickness(working) : 0);
  const [b, t] = [n(base), n(top)];
  return `M${n(from)} ${b}C${n(from + 60)} ${b} ${n(from + 50)} ${t} ${n(from + 110)} ${t}L${n(to - 110)} ${t}C${n(to - 50)} ${t} ${n(to - 60)} ${b} ${n(to)} ${b}Z`;
}
