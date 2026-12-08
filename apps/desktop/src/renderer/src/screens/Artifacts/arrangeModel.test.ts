import type { PreviewMultiItem, PreviewMultiSelected } from '@oide/protocol';
import { describe, expect, it } from 'vitest';
import { arrangeOptions, planArrange } from './arrangeModel';

const item = (n: number, x: number, y: number, w: number, h: number, extra: Partial<PreviewMultiItem> = {}): PreviewMultiItem => ({
  selector: `.i${n}`,
  tag: 'div',
  src: `index.html:${n}0`,
  rect: { x, y, w, h },
  position: 'static',
  left: 0,
  top: 0,
  ...extra,
});
const flex = (dir: string, items: PreviewMultiItem[], wrap = 'nowrap'): PreviewMultiSelected => ({
  type: 'oide-multi-selected',
  page: 'index.html',
  items,
  parent: { selector: '.row', tag: 'div', src: 'index.html:5', display: 'flex', flexDirection: dir, flexWrap: wrap },
});
const container = { src: 'index.html:5', selector: '.row', page: 'index.html' };

describe('Align and Distribute (arrangeModel)', () => {
  it('flex children: across the direction sets align-items, along it justify-content (flipped when reversed)', () => {
    const col = flex('column', [item(1, 0, 0, 100, 40), item(2, 0, 50, 140, 40)]);
    expect(planArrange(col, 'left')).toEqual({ ok: true, changes: [{ target: container, changes: [['align-items', 'flex-start']] }] });
    expect(planArrange(col, 'center')).toMatchObject({ changes: [{ changes: [['align-items', 'center']] }] });
    expect(planArrange(col, 'bottom')).toMatchObject({ changes: [{ changes: [['justify-content', 'flex-end']] }] });
    const row = flex('row', [item(1, 0, 0, 100, 40), item(2, 110, 0, 100, 60)]);
    expect(planArrange(row, 'right')).toMatchObject({ changes: [{ changes: [['justify-content', 'flex-end']] }] });
    expect(planArrange(row, 'top')).toMatchObject({ changes: [{ changes: [['align-items', 'flex-start']] }] });
    expect(planArrange(flex('row-reverse', row.items), 'left')).toMatchObject({ changes: [{ changes: [['justify-content', 'flex-end']] }] });
  });

  it('flex children distribute along the direction with the gap that keeps their span; across it they cannot', () => {
    // 0..100, 130..230, 300..400: 400 wide, 300 of boxes, two gaps of 50.
    const row = flex('row', [item(1, 0, 0, 100, 40), item(3, 300, 0, 100, 40), item(2, 130, 0, 100, 40)]);
    expect(planArrange(row, 'distribute-horizontal')).toEqual({ ok: true, changes: [{ target: container, changes: [['gap', '50px']] }] });
    expect(planArrange(flex('row', row.items, 'wrap'), 'distribute-horizontal')).toMatchObject({ changes: [{ changes: [['column-gap', '50px']] }] });
    expect(planArrange(row, 'distribute-vertical')).toEqual({ ok: false, reason: 'Children of a flex row sit side by side: they distribute horizontally only.' });
    expect(arrangeOptions(flex('row', row.items.slice(0, 2)))['distribute-horizontal']).toBe('Select three or more elements to distribute them.');
  });

  it('positioned elements: align and distribute set their own left / top', () => {
    const abs = (n: number, x: number, w: number, left: number) => item(n, x, 10 * n, w, 20, { position: 'absolute', left, top: 10 * n });
    const m: PreviewMultiSelected = { type: 'oide-multi-selected', page: 'index.html', items: [abs(1, 40, 50, 20), abs(2, 100, 30, 80), abs(3, 300, 60, 280)] };
    expect(planArrange(m, 'left')).toEqual({
      ok: true,
      changes: [
        { target: { src: 'index.html:20', selector: '.i2', page: 'index.html' }, changes: [['left', '20px']] },
        { target: { src: 'index.html:30', selector: '.i3', page: 'index.html' }, changes: [['left', '20px']] },
      ],
    });
    // 40..90, 100..130, 300..360: the middle one goes where both spaces are 90 (x 180, left 80 + 80).
    expect(planArrange(m, 'distribute-horizontal')).toEqual({ ok: true, changes: [{ target: { src: 'index.html:20', selector: '.i2', page: 'index.html' }, changes: [['left', '160px']] }] });
    expect(planArrange(m, 'top')).toMatchObject({ ok: true, changes: [{ changes: [['top', '10px']] }, { changes: [['top', '10px']] }] });
  });

  it('positioned elements held by right / bottom (or both sides) move through those sides', () => {
    const m: PreviewMultiSelected = {
      type: 'oide-multi-selected',
      page: 'index.html',
      items: [
        item(1, 100, 0, 40, 20, { position: 'absolute', left: 100, right: 60 }),
        item(2, 150, 30, 40, 20, { position: 'absolute', left: 150, right: 10, anchorX: 'right' }),
        item(3, 120, 60, 40, 20, { position: 'absolute', left: 120, right: 40, anchorX: 'both' }),
      ],
    };
    expect(planArrange(m, 'left')).toMatchObject({
      ok: true,
      changes: [{ target: { src: 'index.html:20' }, changes: [['right', '60px']] }, { target: { src: 'index.html:30' }, changes: [['left', '100px'], ['right', '60px']] }],
    });
  });

  it('a mixed selection offers nothing, with the reason', () => {
    const mixed: PreviewMultiSelected = { ...flex('row', [item(1, 0, 0, 10, 10), item(2, 20, 0, 10, 10, { position: 'absolute' })]) };
    expect(Object.values(arrangeOptions(mixed))).toEqual(Array(8).fill('The selection mixes positioned (absolute) elements with elements in the flow: arrange them separately.'));
    const cousins: PreviewMultiSelected = { type: 'oide-multi-selected', page: '', items: [item(1, 0, 0, 10, 10), item(2, 0, 20, 10, 10)] };
    expect(planArrange(cousins, 'left')).toEqual({ ok: false, reason: 'These elements have different parents: align and distribute work on siblings.' });
    const block = { ...flex('row', cousins.items), parent: { ...flex('row', []).parent!, display: 'block' } };
    expect(arrangeOptions(block).left).toMatch(/no auto layout/);
  });
});
