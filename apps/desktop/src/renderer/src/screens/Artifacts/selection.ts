/**
 * Selecting several things in the Artifacts grid (screen-artifacts.md › Folders › Selecting several): pure helpers.
 * The grid's items are folder tiles and artifact cards, named by a key (`f:<id>`, `a:<id>`) and in the order they are
 * shown (`order`). A selection is the keys picked and the anchor a Shift-click ranges from. An empty selection means
 * "nothing picked by hand": the grid then shows the route's artifact (the primary) as the one selected.
 */
import type { DragItems } from './dragMove';

export type ItemKey = string;

export const artifactKey = (id: string): ItemKey => `a:${id}`;
export const folderKey = (id: string): ItemKey => `f:${id}`;

export interface Selection {
  keys: ItemKey[];
  /** Where a Shift-click ranges from: the last item clicked without Shift. */
  anchor: ItemKey | null;
  /** The view (folder, kind, project, search) it was made in: another view clears it. */
  view: string;
}

export const emptySelection = (view = ''): Selection => ({ keys: [], anchor: null, view });

/** A plain click: that item alone. */
export function selectOnly(sel: Selection, key: ItemKey): Selection {
  return { ...sel, keys: [key], anchor: key };
}

/** Ctrl/Cmd-click: in or out of the selection, from what is shown selected now (`base`); the anchor moves to it. */
export function toggle(sel: Selection, key: ItemKey, base: readonly ItemKey[] = sel.keys): Selection {
  const keys = base.includes(key) ? base.filter((k) => k !== key) : [...base, key];
  return { ...sel, keys, anchor: key };
}

/**
 * Shift-click: every item from the anchor to `key` in the visible order (from `key` alone when the anchor is not
 * shown). With Ctrl/Cmd too (`add`), the range is added to `base`. The anchor stays, so a second Shift-click re-ranges.
 */
export function range(sel: Selection, key: ItemKey, order: readonly ItemKey[], add = false, base: readonly ItemKey[] = sel.keys): Selection {
  const to = order.indexOf(key);
  if (to < 0) return sel;
  const anchor = sel.anchor && order.includes(sel.anchor) ? sel.anchor : key;
  const from = order.indexOf(anchor);
  const span = order.slice(Math.min(from, to), Math.max(from, to) + 1);
  const keys = add ? [...base.filter((k) => !span.includes(k)), ...span] : span;
  return { ...sel, keys, anchor };
}

/** Ctrl/Cmd+A: everything shown. */
export function selectAll(sel: Selection, order: readonly ItemKey[]): Selection {
  return { ...sel, keys: [...order], anchor: sel.anchor && order.includes(sel.anchor) ? sel.anchor : (order[0] ?? null) };
}

/** Esc, a click on empty space: nothing picked. */
export const clear = (sel: Selection): Selection => ({ ...sel, keys: [], anchor: null });

/** The same selection in view `view`: cleared when the folder, kind, project or search changed. */
export function inView(sel: Selection, view: string): Selection {
  return sel.view === view ? sel : emptySelection(view);
}

/** The picked keys still shown, in the grid's order (a deleted or filtered-out item drops out). */
export function visibleKeys(keys: readonly ItemKey[], order: readonly ItemKey[]): ItemKey[] {
  const picked = new Set(keys);
  return order.filter((k) => picked.has(k));
}

/** Keys as what a drag or a move carries. */
export function itemsOf(keys: readonly ItemKey[]): DragItems {
  const out: DragItems = { artifacts: [], folders: [] };
  for (const k of keys) {
    if (k.startsWith('a:')) out.artifacts.push(k.slice(2));
    else if (k.startsWith('f:')) out.folders.push(k.slice(2));
  }
  return out;
}

/**
 * Which artifact the detail pane shows after a Ctrl- or Shift-click: the clicked one when it is now picked, else the
 * current one while it stays picked, else the first picked artifact; undefined keeps the current one.
 */
export function primaryAfter(keys: readonly ItemKey[], clicked: ItemKey, current: string | undefined): string | undefined {
  if (keys.includes(clicked) && clicked.startsWith('a:')) return clicked.slice(2);
  if (current && keys.includes(artifactKey(current))) return current;
  return itemsOf(keys).artifacts[0];
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "4 artifacts, 1 folder selected". */
export function selectionSummary(items: DragItems): string {
  const parts = [items.artifacts.length ? plural(items.artifacts.length, 'artifact') : '', items.folders.length ? plural(items.folders.length, 'folder') : ''].filter(Boolean);
  return `${parts.join(', ') || 'Nothing'} selected`;
}

/** The first `max` names, and how many more there are ("and N more"). */
export function firstNames<T>(names: readonly T[], max = 10): { shown: T[]; more: number } {
  return { shown: names.slice(0, max), more: Math.max(0, names.length - max) };
}

/** What a bulk Delete… does: the artifacts it deletes, the ones it skips (an agent works on them), the folders. */
export interface DeletePlan<A> {
  artifacts: A[];
  skipped: A[];
  folders: string[];
}

export function deletePlan<A extends { id: string }>(items: DragItems, byId: (id: string) => A | undefined, busy: (a: A) => boolean): DeletePlan<A> {
  const plan: DeletePlan<A> = { artifacts: [], skipped: [], folders: [...items.folders] };
  for (const id of items.artifacts) {
    const a = byId(id);
    if (!a) continue;
    (busy(a) ? plan.skipped : plan.artifacts).push(a);
  }
  return plan;
}

/** "Deleted 3 items." / "Deleted Checkout. Skipped Pricing: an agent is working on it." */
export function deleteResult(deleted: readonly string[], skipped: readonly string[]): string {
  const done = deleted.length === 0 ? 'Nothing was deleted.' : deleted.length === 1 ? `Deleted ${deleted[0]}.` : `Deleted ${deleted.length} items.`;
  if (!skipped.length) return done;
  const { shown, more } = firstNames(skipped);
  const names = `${shown.join(', ')}${more ? ` and ${more} more` : ''}`;
  return `${done} Skipped ${names}: ${skipped.length === 1 ? 'an agent is working on it' : 'agents are working on them'}.`;
}
