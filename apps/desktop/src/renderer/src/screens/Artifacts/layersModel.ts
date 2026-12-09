/**
 * The Layers panel's model (screen-artifacts.md › Layers panel), as pure helpers over the frame's
 * `oide-tree` (its elements in document order, each with a depth):
 * - `treeShape`: each row's parent and children;
 * - `visibleRows`: the rows shown with some collapsed; `filterRows`: those the filter finds;
 * - `rangeRows`: a Shift+click range of shown rows;
 * - `planAction` / `planDrop`: what a Layers action or a drop in the tree changes, as a structural
 *   edit of one element (`StructureOp`), or why it can't;
 * - `planMulti`: the same for a multiple selection (one edit per row, or one group around them).
 */
import type { LayersAction, PreviewTree, PreviewTreeNode } from '@oide/protocol';
import type { StructureOp } from './designEdits';

export interface TreeShape {
  /** Each row's parent row, or -1 for a child of `body`. */
  parent: number[];
  /** Each row's child rows, in order; `children[-1]` is not used: `top` holds the rows under `body`. */
  children: number[][];
  top: number[];
}

export function treeShape(nodes: readonly PreviewTreeNode[]): TreeShape {
  const parent: number[] = [];
  const children: number[][] = nodes.map(() => []);
  const top: number[] = [];
  const stack: number[] = [];
  nodes.forEach((n, i) => {
    while (stack.length > n.depth) stack.pop();
    const p = stack.length ? stack[stack.length - 1]! : -1;
    parent.push(p);
    if (p === -1) top.push(i);
    else children[p]!.push(i);
    stack.push(i);
  });
  return { parent, children, top };
}

/** A row's identity across new trees: its source, else its place. */
export const rowKey = (nodes: readonly PreviewTreeNode[], i: number): string => nodes[i]?.src ?? `#${i}`;

/** Whether a row starts open: the first two levels. */
export const openByDefault = (n: PreviewTreeNode): boolean => n.depth < 1;

/** The rows shown, in order: those whose ancestors are all open (`open(i)`). */
export function visibleRows(nodes: readonly PreviewTreeNode[], shape: TreeShape, open: (i: number) => boolean): number[] {
  const out: number[] = [];
  const walk = (list: readonly number[]) => {
    for (const i of list) {
      out.push(i);
      if (shape.children[i]!.length && open(i)) walk(shape.children[i]!);
    }
  };
  walk(shape.top);
  return out;
}

/**
 * Layers › the filter: the rows whose name, tag or kind holds `query` (case-insensitive), with their
 * ancestors (for context, shown open), in document order. `match` says which rows matched themselves.
 */
export function filterRows(nodes: readonly PreviewTreeNode[], shape: TreeShape, query: string): { rows: number[]; match: Set<number> } {
  const q = query.trim().toLowerCase();
  const match = new Set<number>();
  if (!q) return { rows: [], match };
  const keep = new Set<number>();
  nodes.forEach((n, i) => {
    if (![n.name, n.tag, n.kind].some((t) => t.toLowerCase().includes(q))) return;
    match.add(i);
    for (let p: number = i; p !== -1 && !keep.has(p); p = shape.parent[p] ?? -1) keep.add(p);
  });
  return { rows: [...keep].sort((a, b) => a - b), match };
}

/** Shift+click: the shown rows from `anchor` to `to` (both in), ordered so `to` comes last; just `to` when the anchor is not shown. */
export function rangeRows(rows: readonly number[], anchor: number | null, to: number): number[] {
  const a = anchor === null ? -1 : rows.indexOf(anchor);
  const b = rows.indexOf(to);
  if (a === -1 || b === -1) return [to];
  return a <= b ? rows.slice(a, b + 1) : rows.slice(b, a + 1).reverse();
}

/** The rows that hold other rows (Alt+click on a chevron opens or closes them all). */
export const branchRows = (shape: TreeShape): number[] => shape.children.flatMap((kids, i) => (kids.length ? [i] : []));

/** The row's ancestors, nearest first. */
export function ancestorsOf(shape: TreeShape, i: number): number[] {
  const out: number[] = [];
  for (let p = shape.parent[i] ?? -1; p !== -1; p = shape.parent[p] ?? -1) out.push(p);
  return out;
}

const siblingsOf = (shape: TreeShape, i: number) => {
  const p = shape.parent[i] ?? -1;
  return p === -1 ? shape.top : shape.children[p]!;
};

/** Whether `i` is `of` or inside it. */
export function isWithin(shape: TreeShape, i: number, of: number): boolean {
  for (let n = i; n !== -1; n = shape.parent[n] ?? -1) if (n === of) return true;
  return false;
}

/** What an action or a drop does: the element it changes and how, or why it can't. */
export type LayersPlan = { ok: true; row: number; src: string | undefined; op: StructureOp; detail?: string } | { ok: false; reason: string };

const no = (reason: string): LayersPlan => ({ ok: false, reason });

/** "the hero section" / "the h2": how a request names a row. */
export function rowLabel(n: PreviewTreeNode): string {
  return n.name ? `the ${n.tag} "${n.name}"` : `the ${n.tag}`;
}

/** The structural edit a Layers action makes on row `i` (`newId` for duplicate and group). */
export function planAction(tree: PreviewTree, action: LayersAction, i: number, newId: string): LayersPlan {
  const nodes = tree.nodes;
  const n = nodes[i];
  if (!n) return no('Select a layer first.');
  const shape = treeShape(nodes);
  const sibs = siblingsOf(shape, i);
  const at = sibs.indexOf(i);
  const src = n.src;
  switch (action) {
    case 'duplicate':
      return { ok: true, row: i, src, op: { op: 'duplicate', newId } };
    case 'delete':
      return { ok: true, row: i, src, op: { op: 'delete' } };
    case 'group':
      return { ok: true, row: i, src, op: { op: 'wrap', srcs: src ? [src] : [], newId } };
    case 'ungroup':
      if (!shape.children[i]!.length) return no('Only a layer with layers inside can be ungrouped.');
      return { ok: true, row: i, src, op: { op: 'unwrap' } };
    case 'move_up': {
      const prev = sibs[at - 1];
      if (prev === undefined) return no('It is already the first in its frame.');
      const to = nodes[prev]!;
      if (!to.src) return { ok: true, row: i, src, op: { op: 'move', beforeSrc: '' }, detail: `before ${rowLabel(to)}` };
      return { ok: true, row: i, src, op: { op: 'move', beforeSrc: to.src }, detail: `before ${rowLabel(to)}` };
    }
    case 'move_down': {
      const next = sibs[at + 1];
      if (next === undefined) return no('It is already the last in its frame.');
      return placeAfter(tree, shape, i, next);
    }
  }
}

type OkPlan = Extract<LayersPlan, { ok: true }>;
/** What a Layers action does to several rows at once (a multiple selection): one edit per row, or a group's one. */
export type LayersMultiPlan = { ok: true; plans: OkPlan[] } | { ok: false; reason: string };

/**
 * A Layers action on every row of a multiple selection (`rows` in selection order, the main one last).
 * Rows inside another selected row go with it. Duplicate, Delete and Ungroup act on each; Group wraps
 * them in one frame when they are siblings next to each other with an HTML source; moving several
 * up or down is not supported yet (the reason says so, nothing changes).
 */
export function planMulti(tree: PreviewTree, action: LayersAction, rows: readonly number[], newId: string): LayersMultiPlan {
  const nodes = tree.nodes;
  const shape = treeShape(nodes);
  const unique = [...new Set(rows)].filter((i) => nodes[i]);
  if (!unique.length) return { ok: false, reason: 'Select a layer first.' };
  const outer = unique.filter((i) => !unique.some((o) => o !== i && isWithin(shape, i, o)));
  const one = (i: number) => planAction(tree, action, i, newId);
  switch (action) {
    case 'duplicate':
    case 'delete':
      return { ok: true, plans: outer.map((i) => one(i) as OkPlan) };
    case 'ungroup': {
      const plans = outer.flatMap((i) => {
        const p = one(i);
        return p.ok ? [p] : [];
      });
      return plans.length ? { ok: true, plans } : { ok: false, reason: 'Only a layer with layers inside can be ungrouped.' };
    }
    case 'move_up':
    case 'move_down':
      if (outer.length === 1) {
        const p = one(outer[0]!);
        return p.ok ? { ok: true, plans: [p] } : p;
      }
      return { ok: false, reason: 'Moving several layers up or down isn’t supported yet. Select one, or drag them in Layers.' };
    case 'group': {
      if (outer.length === 1) return { ok: true, plans: [one(outer[0]!) as OkPlan] };
      const parent = shape.parent[outer[0]!];
      if (outer.some((i) => shape.parent[i] !== parent)) return { ok: false, reason: 'Grouping several layers isn’t supported yet when they sit in different frames.' };
      const sibs = siblingsOf(shape, outer[0]!);
      const at = outer.map((i) => sibs.indexOf(i)).sort((a, b) => a - b);
      if (at[at.length - 1]! - at[0]! !== at.length - 1) return { ok: false, reason: 'Grouping several layers isn’t supported yet when other layers sit between them.' };
      const ordered = at.map((k) => sibs[k]!);
      const srcs = ordered.map((i) => nodes[i]!.src);
      if (srcs.some((s) => !s)) return { ok: false, reason: 'Grouping several layers isn’t supported yet for elements not written in the page’s HTML.' };
      const first = ordered[0]!;
      return { ok: true, plans: [{ ok: true, row: first, src: nodes[first]!.src, op: { op: 'wrap', srcs: srcs as string[], newId }, detail: `with the ${ordered.length - 1} layer${ordered.length > 2 ? 's' : ''} after it` }] };
    }
  }
}

/** Move row `i` right after row `after` (a sibling of `after` it becomes): before the row after it, else last in their parent. */
function placeAfter(tree: PreviewTree, shape: TreeShape, i: number, after: number): LayersPlan {
  const nodes = tree.nodes;
  const sibs = siblingsOf(shape, after);
  const following = sibs.slice(sibs.indexOf(after) + 1).find((s) => s !== i);
  const label = `after ${rowLabel(nodes[after]!)}`;
  const src = nodes[i]!.src;
  if (following !== undefined) return { ok: true, row: i, src, op: { op: 'move', beforeSrc: nodes[following]!.src ?? '' }, detail: label };
  const p = shape.parent[after] ?? -1;
  const into = p === -1 ? tree.root : nodes[p]!.src;
  return { ok: true, row: i, src, op: { op: 'move', intoSrc: into ?? '' }, detail: label };
}

export type DropZone = 'before' | 'after' | 'into';

/** Where a drag over a row would drop: its top quarter before it, its bottom quarter after it, the middle into it (a frame; else the nearer half). */
export function dropZoneAt(ratio: number, n: PreviewTreeNode): DropZone {
  if (n.kind === 'frame') return ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'into';
  return ratio < 0.5 ? 'before' : 'after';
}

/** The move a drop of row `drag` on row `target` makes, or why it can't (into itself, nowhere new). */
export function planDrop(tree: PreviewTree, drag: number, target: number, zone: DropZone): LayersPlan {
  const nodes = tree.nodes;
  const d = nodes[drag];
  const t = nodes[target];
  if (!d || !t) return no('That layer is gone.');
  const shape = treeShape(nodes);
  if (isWithin(shape, target, drag)) return no('A layer cannot go inside itself.');
  if (zone === 'into') {
    if (t.kind !== 'frame') return no('Only a frame can hold other layers.');
    const kids = shape.children[target]!;
    if (kids[kids.length - 1] === drag) return no('It is already there.');
    return { ok: true, row: drag, src: d.src, op: { op: 'move', intoSrc: t.src ?? '' }, detail: `into ${rowLabel(t)}, last` };
  }
  const sibs = siblingsOf(shape, target);
  const at = sibs.indexOf(target);
  if (zone === 'before') {
    if (sibs[at - 1] === drag) return no('It is already there.');
    return { ok: true, row: drag, src: d.src, op: { op: 'move', beforeSrc: t.src ?? '' }, detail: `before ${rowLabel(t)}` };
  }
  if (sibs[at + 1] === drag) return no('It is already there.');
  return placeAfter(tree, shape, drag, target);
}

/** Every reference a structural edit needs (its element and a move's target or a group's members). */
export function opRefs(src: string | undefined, op: StructureOp): Array<string | undefined> {
  if (op.op === 'move') return [src, op.beforeSrc ?? op.intoSrc];
  if (op.op === 'wrap') return op.srcs.length ? op.srcs : [undefined];
  return [src];
}
