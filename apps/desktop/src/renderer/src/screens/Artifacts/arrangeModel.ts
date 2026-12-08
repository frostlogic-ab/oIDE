/**
 * Align and Distribute for a multiple selection on the design canvas (screen-artifacts.md › Move and
 * resize on the canvas), as pure helpers. HTML is a flow layout, so what an op writes depends on the
 * selection:
 * - Siblings in a flex container (auto layout): the container's CSS. Aligning along its main axis
 *   sets `justify-content`, across it `align-items`; distributing along the main axis sets the `gap`
 *   that spreads them evenly between the first and the last (as the canvas shows them now).
 * - Positioned elements (absolute or fixed): the sides that hold them (`left` / `top`, `right` /
 *   `bottom`, or both), moved by what the canvas measured (the frame reports each one's box, its
 *   offsets and which sides hold it).
 * - Anything else (a mix of the two, different parents, a block or grid parent) is not offered, with
 *   the reason (`arrangeOptions`).
 */
import type { PreviewMultiItem, PreviewMultiSelected } from '@oide/protocol';
import type { StyleChange } from './DesignEditor';

export type AlignOp = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type DistributeAxis = 'horizontal' | 'vertical';
export type ArrangeOp = AlignOp | `distribute-${DistributeAxis}`;
export const ARRANGE_OPS: readonly ArrangeOp[] = ['left', 'center', 'right', 'top', 'middle', 'bottom', 'distribute-horizontal', 'distribute-vertical'];

/** An element a plan changes: its source reference when it has one, else its selector. */
export interface ArrangeTarget {
  src?: string;
  selector: string;
  page: string;
}
export type ArrangePlan = { ok: true; changes: Array<{ target: ArrangeTarget; changes: StyleChange[] }> } | { ok: false; reason: string };

type Mode = { kind: 'flex'; row: boolean; reverse: boolean; wrap: boolean } | { kind: 'absolute' } | { kind: 'none'; reason: string };

const POSITIONED = /^(absolute|fixed)$/;

/** How the selection can be arranged: by its flex parent, by its own positions, or not (why). */
export function arrangeMode(m: PreviewMultiSelected): Mode {
  if (m.items.length < 2) return { kind: 'none', reason: 'Select two or more elements: Shift+click them in the preview or in Layers.' };
  const positioned = m.items.filter((i) => POSITIONED.test(i.position)).length;
  if (positioned === m.items.length) return { kind: 'absolute' };
  if (positioned) return { kind: 'none', reason: 'The selection mixes positioned (absolute) elements with elements in the flow: arrange them separately.' };
  if (!m.parent) return { kind: 'none', reason: 'These elements have different parents: align and distribute work on siblings.' };
  const d = m.parent.display;
  if (/grid/.test(d)) return { kind: 'none', reason: 'Their parent is a grid: align and distribute work on the children of an auto layout (flex) container.' };
  if (!/flex/.test(d)) return { kind: 'none', reason: 'Their parent has no auto layout: add auto layout to it first (Design panel › Layout).' };
  const fd = m.parent.flexDirection;
  const fw = m.parent.flexWrap;
  return { kind: 'flex', row: !/column/.test(fd), reverse: /reverse/.test(fd), wrap: /wrap/.test(fw) && !/nowrap/.test(fw) };
}

const isHorizontal = (op: ArrangeOp) => op === 'left' || op === 'center' || op === 'right' || op === 'distribute-horizontal';

/** Each op, and why it is off for this selection (absent when it applies). */
export function arrangeOptions(m: PreviewMultiSelected): Record<ArrangeOp, string | undefined> {
  const mode = arrangeMode(m);
  const out = {} as Record<ArrangeOp, string | undefined>;
  for (const op of ARRANGE_OPS) {
    if (mode.kind === 'none') out[op] = mode.reason;
    else if (op.startsWith('distribute-') && m.items.length < 3) out[op] = 'Select three or more elements to distribute them.';
    else if (op.startsWith('distribute-') && mode.kind === 'flex' && isHorizontal(op) !== mode.row)
      out[op] = mode.row ? 'Children of a flex row sit side by side: they distribute horizontally only.' : 'Children of a flex column sit one under another: they distribute vertically only.';
    else out[op] = undefined;
  }
  return out;
}

const px = (n: number) => `${Math.round(n * 100) / 100 || 0}px`;

/** What an op writes for this selection. */
export function planArrange(m: PreviewMultiSelected, op: ArrangeOp): ArrangePlan {
  const why = arrangeOptions(m)[op];
  if (why) return { ok: false, reason: why };
  const mode = arrangeMode(m);
  if (mode.kind === 'flex') return planFlex(m, op, mode);
  return planPositioned(m, op);
}

function planFlex(m: PreviewMultiSelected, op: ArrangeOp, mode: Extract<Mode, { kind: 'flex' }>): ArrangePlan {
  const parent = m.parent!;
  const target: ArrangeTarget = { ...(parent.src ? { src: parent.src } : {}), selector: parent.selector, page: m.page };
  const horizontal = isHorizontal(op);
  const main = horizontal === mode.row;
  if (op === 'distribute-horizontal' || op === 'distribute-vertical') {
    // Evenly between the first and the last: the gap that leaves their span as it is.
    const along = (i: (typeof m.items)[number]) => (horizontal ? { at: i.rect.x, size: i.rect.w } : { at: i.rect.y, size: i.rect.h });
    const sorted = m.items.map(along).sort((a, b) => a.at - b.at);
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    const sum = sorted.reduce((s, x) => s + x.size, 0);
    const gap = Math.max(0, Math.round((last.at + last.size - first.at - sum) / (sorted.length - 1)));
    const prop = mode.wrap ? (horizontal ? 'column-gap' : 'row-gap') : 'gap';
    return { ok: true, changes: [{ target, changes: [[prop, `${gap}px`]] }] };
  }
  const start = op === 'left' || op === 'top';
  const centre = op === 'center' || op === 'middle';
  if (main) {
    // Along a reversed direction, its start is the other side.
    const value = centre ? 'center' : start !== mode.reverse ? 'flex-start' : 'flex-end';
    return { ok: true, changes: [{ target, changes: [['justify-content', value]] }] };
  }
  return { ok: true, changes: [{ target, changes: [['align-items', centre ? 'center' : start ? 'flex-start' : 'flex-end']] }] };
}

/**
 * A positioned element moved by `d` along one axis, through the sides that hold it: `left` (`top`),
 * `right` (`bottom`: a badge held by right: 16px moves instead of stretching), or both (stretched).
 */
function shiftBy(i: PreviewMultiItem, horizontal: boolean, d: number): StyleChange[] {
  const anchor = horizontal ? (i.anchorX ?? 'left') : (i.anchorY ?? 'top');
  const [near, far] = horizontal ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
  const out: StyleChange[] = [];
  if (anchor !== far) out.push([near, px(i[near] + d)]);
  if (anchor !== near) out.push([far, px((i[far] ?? 0) - d)]);
  return out;
}

function planPositioned(m: PreviewMultiSelected, op: ArrangeOp): ArrangePlan {
  const horizontal = isHorizontal(op);
  const items = m.items.map((i) => ({ i, at: horizontal ? i.rect.x : i.rect.y, size: horizontal ? i.rect.w : i.rect.h }));
  const moves = new Map<(typeof items)[number], number>();
  if (op === 'distribute-horizontal' || op === 'distribute-vertical') {
    const sorted = [...items].sort((a, b) => a.at - b.at);
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    const space = (last.at + last.size - first.at - sorted.reduce((s, x) => s + x.size, 0)) / (sorted.length - 1);
    let cursor = first.at + first.size + space;
    for (const x of sorted.slice(1, -1)) {
      moves.set(x, cursor - x.at);
      cursor += x.size + space;
    }
  } else {
    const lo = Math.min(...items.map((x) => x.at));
    const hi = Math.max(...items.map((x) => x.at + x.size));
    for (const x of items) {
      const to = op === 'left' || op === 'top' ? lo : op === 'right' || op === 'bottom' ? hi - x.size : (lo + hi) / 2 - x.size / 2;
      moves.set(x, to - x.at);
    }
  }
  const changes: Array<{ target: ArrangeTarget; changes: StyleChange[] }> = [];
  for (const [x, d] of moves) {
    if (Math.abs(d) < 0.01) continue;
    changes.push({ target: { ...(x.i.src ? { src: x.i.src } : {}), selector: x.i.selector, page: m.page }, changes: shiftBy(x.i, horizontal, d) });
  }
  return changes.length ? { ok: true, changes } : { ok: false, reason: 'They are already arranged that way.' };
}

/** "Align left", "Distribute horizontally": the button's name. */
export const ARRANGE_LABELS: Record<ArrangeOp, string> = {
  left: 'Align left',
  center: 'Align horizontal centres',
  right: 'Align right',
  top: 'Align top',
  middle: 'Align vertical centres',
  bottom: 'Align bottom',
  'distribute-horizontal': 'Distribute horizontally',
  'distribute-vertical': 'Distribute vertically',
};
