import { describe, expect, it } from 'vitest';
import type { PreviewTree } from '@oide/protocol';
import { branchRows, dropZoneAt, filterRows, planAction, planDrop, planMulti, rangeRows, treeShape, visibleRows } from './layersModel';
import { hideMessage, withHidden } from './useLayers';
import { blockNameTaken, cleanBlockName } from './useDesignEditing';

const tree: PreviewTree = {
  type: 'oide-tree',
  page: 'index.html',
  root: 'index.html:40',
  truncated: false,
  nodes: [
    { tag: 'header', name: 'top', kind: 'frame', depth: 0, src: 'index.html:50' },
    { tag: 'h1', name: 'Brand', kind: 'text', depth: 1, src: 'index.html:70' },
    { tag: 'section', name: 'hero', kind: 'frame', depth: 0, src: 'index.html:100' },
    { tag: 'h2', name: 'Hero', kind: 'text', depth: 1, src: 'index.html:120' },
    { tag: 'p', name: 'Lead', kind: 'text', depth: 1, src: 'index.html:140' },
    { tag: 'footer', name: 'Footer', kind: 'text', depth: 0, src: 'index.html:200' },
  ],
};

describe('treeShape and visibleRows', () => {
  it('derives parents and children from the depths, and hides the rows of closed frames', () => {
    const shape = treeShape(tree.nodes);
    expect(shape.top).toEqual([0, 2, 5]);
    expect(shape.children[2]).toEqual([3, 4]);
    expect(shape.parent).toEqual([-1, 0, -1, 2, 2, -1]);
    expect(visibleRows(tree.nodes, shape, (i) => i !== 2)).toEqual([0, 1, 2, 5]);
  });
});

describe('planAction', () => {
  it('moves up before the previous sibling, and down before the one after the next (else last in the parent)', () => {
    expect(planAction(tree, 'move_up', 4, 'n1')).toMatchObject({ ok: true, src: 'index.html:140', op: { op: 'move', beforeSrc: 'index.html:120' } });
    expect(planAction(tree, 'move_down', 0, 'n1')).toMatchObject({ ok: true, op: { op: 'move', beforeSrc: 'index.html:200' } });
    expect(planAction(tree, 'move_down', 3, 'n1')).toMatchObject({ ok: true, op: { op: 'move', intoSrc: 'index.html:100' } });
    // The last at the top level goes last in body.
    expect(planAction(tree, 'move_down', 2, 'n1')).toMatchObject({ ok: true, op: { op: 'move', intoSrc: 'index.html:40' } });
    expect(planAction(tree, 'move_up', 0, 'n1')).toMatchObject({ ok: false });
    expect(planAction(tree, 'move_down', 5, 'n1')).toMatchObject({ ok: false });
  });

  it('duplicates, deletes, groups (wrap) and ungroups only a layer with layers inside', () => {
    expect(planAction(tree, 'duplicate', 3, 'n4')).toMatchObject({ ok: true, op: { op: 'duplicate', newId: 'n4' } });
    expect(planAction(tree, 'delete', 3, 'n4')).toMatchObject({ ok: true, op: { op: 'delete' } });
    expect(planAction(tree, 'group', 3, 'n4')).toMatchObject({ ok: true, op: { op: 'wrap', srcs: ['index.html:120'], newId: 'n4' } });
    expect(planAction(tree, 'ungroup', 2, 'n4')).toMatchObject({ ok: true, op: { op: 'unwrap' } });
    expect(planAction(tree, 'ungroup', 3, 'n4')).toMatchObject({ ok: false });
  });
});

describe('planDrop', () => {
  it('drops before, after (before the next row, else last in the parent) and into a frame', () => {
    expect(planDrop(tree, 5, 2, 'before')).toMatchObject({ ok: true, src: 'index.html:200', op: { op: 'move', beforeSrc: 'index.html:100' } });
    expect(planDrop(tree, 1, 3, 'after')).toMatchObject({ ok: true, op: { op: 'move', beforeSrc: 'index.html:140' } });
    expect(planDrop(tree, 1, 4, 'after')).toMatchObject({ ok: true, op: { op: 'move', intoSrc: 'index.html:100' } });
    expect(planDrop(tree, 5, 0, 'into')).toMatchObject({ ok: true, op: { op: 'move', intoSrc: 'index.html:50' } });
  });

  it('refuses a drop into itself, into a text layer, and one that changes nothing', () => {
    expect(planDrop(tree, 2, 3, 'before')).toMatchObject({ ok: false });
    expect(planDrop(tree, 0, 5, 'into')).toMatchObject({ ok: false });
    expect(planDrop(tree, 3, 4, 'before')).toMatchObject({ ok: false });
    expect(planDrop(tree, 4, 3, 'after')).toMatchObject({ ok: false });
  });

  it('splits a frame row in quarters and other rows in halves', () => {
    const frame = tree.nodes[0]!;
    const text = tree.nodes[1]!;
    expect([0.1, 0.5, 0.9].map((r) => dropZoneAt(r, frame))).toEqual(['before', 'into', 'after']);
    expect([0.1, 0.5, 0.9].map((r) => dropZoneAt(r, text))).toEqual(['before', 'after', 'after']);
  });
});

describe('filterRows, rangeRows, branchRows', () => {
  const shape = treeShape(tree.nodes);
  it('finds rows by name, tag or kind (any case), with their frames, in document order', () => {
    expect(filterRows(tree.nodes, shape, 'BRAND')).toEqual({ rows: [0, 1], match: new Set([1]) });
    expect(filterRows(tree.nodes, shape, 'h1').rows).toEqual([0, 1]);
    expect(filterRows(tree.nodes, shape, '  ').rows).toEqual([]);
    expect(filterRows(tree.nodes, shape, 'no such layer').rows).toEqual([]);
  });

  it('a Shift+click range runs from the anchor to the row clicked (that one last), either way', () => {
    const rows = [0, 1, 2, 3, 4];
    expect(rangeRows(rows, 1, 3)).toEqual([1, 2, 3]);
    expect(rangeRows(rows, 3, 1)).toEqual([3, 2, 1]);
    expect(rangeRows(rows, null, 2)).toEqual([2]);
    expect(rangeRows(rows, 9, 2)).toEqual([2]);
  });

  it('lists the rows that hold others', () => {
    expect(branchRows(shape)).toEqual(tree.nodes.flatMap((_, i) => (shape.children[i]!.length ? [i] : [])));
    expect(branchRows(shape).length).toBeGreaterThan(0);
  });
});

describe('the hidden list and block names', () => {
  it('keeps hidden rows by source (else by place), once each, and drops them when shown', () => {
    let list = withHidden([], { src: 'index.html:60' }, 2, true);
    list = withHidden(list, { src: 'index.html:60' }, 4, true);
    list = withHidden(list, {}, 7, true);
    expect(list).toEqual([{ src: 'index.html:60', index: 4 }, { index: 7 }]);
    expect(withHidden(list, { src: 'index.html:60' }, 0, false)).toEqual([{ index: 7 }]);
    expect(withHidden(list, {}, 7, false)).toEqual([{ src: 'index.html:60', index: 4 }]);
    // Without a source, the row's tag and name go with its place (a reload must find the same element there).
    expect(withHidden([], { tag: 'p', name: 'Lead' }, 3, true)).toEqual([{ index: 3, tag: 'p', name: 'Lead' }]);
    expect(hideMessage({ index: 3, tag: 'p', name: 'Lead' }, true)).toEqual({ type: 'oide-hide', index: 3, tag: 'p', name: 'Lead', hidden: true });
    expect(hideMessage({ src: 'index.html:60', index: 4 }, false)).toEqual({ type: 'oide-hide', index: 4, src: 'index.html:60', hidden: false });
  });

  it('a block name is one clean line; another block with it (any case) is found', () => {
    expect(cleanBlockName('  Pricing <card>\n ')).toBe('Pricing  card');
    const blocks = [{ name: 'Card', file: 'a.html', src: 'a.html:1', tag: 'div' }];
    expect(blockNameTaken(blocks, 'card', 'b.html:2')?.file).toBe('a.html');
    expect(blockNameTaken(blocks, 'Card', 'a.html:1')).toBeUndefined();
    expect(blockNameTaken(null, 'Card', 'b.html:2')).toBeUndefined();
  });
});

describe('planMulti (a Layers action on a multiple selection)', () => {
  it('duplicates and deletes every selected row, leaving out rows inside another selected one', () => {
    const dup = planMulti(tree, 'duplicate', [3, 5, 2], 'n1');
    expect(dup.ok && dup.plans.map((p) => [p.row, p.op.op])).toEqual([
      [5, 'duplicate'],
      [2, 'duplicate'],
    ]);
    const del = planMulti(tree, 'delete', [0, 2, 5], 'n1');
    expect(del.ok && del.plans.map((p) => p.src)).toEqual(['index.html:50', 'index.html:100', 'index.html:200']);
  });

  it('groups siblings next to each other in one frame, in document order, and says why it does not otherwise', () => {
    expect(planMulti(tree, 'group', [5, 2, 0], 'n1')).toEqual({
      ok: true,
      plans: [{ ok: true, row: 0, src: 'index.html:50', op: { op: 'wrap', srcs: ['index.html:50', 'index.html:100', 'index.html:200'], newId: 'n1' }, detail: 'with the 2 layers after it' }],
    });
    expect(planMulti(tree, 'group', [3, 4], 'n1')).toMatchObject({ ok: true, plans: [{ op: { op: 'wrap', srcs: ['index.html:120', 'index.html:140'] } }] });
    expect(planMulti(tree, 'group', [1, 3], 'n1')).toEqual({ ok: false, reason: 'Grouping several layers isn’t supported yet when they sit in different frames.' });
    expect(planMulti(tree, 'group', [0, 5], 'n1')).toEqual({ ok: false, reason: 'Grouping several layers isn’t supported yet when other layers sit between them.' });
    const noSrc: PreviewTree = { ...tree, nodes: tree.nodes.map((n, i) => (i === 4 ? { ...n, src: undefined } : n)) };
    expect(planMulti(noSrc, 'group', [3, 4], 'n1')).toEqual({ ok: false, reason: 'Grouping several layers isn’t supported yet for elements not written in the page’s HTML.' });
  });

  it('ungroups the rows that hold layers; moving several up or down is not supported yet', () => {
    const un = planMulti(tree, 'ungroup', [0, 2, 5], 'n1');
    expect(un.ok && un.plans.map((p) => p.row)).toEqual([0, 2]);
    expect(planMulti(tree, 'ungroup', [1, 5], 'n1')).toEqual({ ok: false, reason: 'Only a layer with layers inside can be ungrouped.' });
    expect(planMulti(tree, 'move_up', [2, 5], 'n1')).toMatchObject({ ok: false, reason: expect.stringContaining('Moving several layers up or down isn’t supported yet') });
    // One row (the others inside it): an ordinary move.
    expect(planMulti(tree, 'move_up', [2, 3], 'n1')).toMatchObject({ ok: true, plans: [{ row: 2, op: { op: 'move', beforeSrc: 'index.html:50' } }] });
  });
});
