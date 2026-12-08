import { describe, expect, it } from 'vitest';
import type { PreviewTree } from '@oide/protocol';
import { dropZoneAt, planAction, planDrop, treeShape, visibleRows } from './layersModel';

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
