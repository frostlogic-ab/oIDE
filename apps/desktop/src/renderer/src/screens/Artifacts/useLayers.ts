/**
 * The Layers panel's wiring (screen-artifacts.md › Layers panel; the panel is LayersPanel.tsx, the
 * pure model layersModel.ts). While the panel is open, or the Select tool is on (so the preview's
 * Layers keys work with the panel closed), the frame watches its page (`oide-tree-watch`) and posts
 * `oide-tree`; a row picked here selects that element with the Select tool
 * (`oide-select-node`), and the Select tool's selection (`oide-selected` with `node`) marks its row.
 * Actions (the row menu, the panel's keys, the frame's keys: `oide-layers-key`) and drops become
 * structural edits through useDesignEditing.ts (`onStructure`): pending, undoable and saved like the
 * Design panel's. The eye hides an element in the preview only (`oide-hide`): never an edit. The
 * hidden rows are kept here per page (by source, else by row) and hidden again on each load, so a
 * reload (Undo of a structural edit) keeps them hidden until Show all or the eye shows them again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LayersAction, PreviewMultiSelected, PreviewSelected, PreviewSourceMap, PreviewTool, PreviewTree } from '@oide/protocol';
import { trackDesignLayersAction, type DesignLayersAction } from '../../lib/telemetry';
import { toast } from '../../stores/ui';
import { isReactSrc, type StructureOp } from './designEdits';
import { opRefs, planAction, planDrop, rowLabel, type DropZone, type LayersPlan } from './layersModel';
import type { LayersPanelProps } from './LayersPanel';
import type { StructureTarget, useDesignEditing } from './useDesignEditing';

export interface LayersOptions {
  open: boolean;
  onOpen?: (open: boolean) => void;
  /** Whether the frame is served with the picker (the tree comes from it). */
  pickable: boolean;
  post: (msg: unknown) => void;
  selection: PreviewSelected | null;
  /** The Shift+click selection (its rows are selected too). */
  multi?: PreviewMultiSelected | null;
  /** Drop the selection (its element was deleted). */
  onDeselect: () => void;
  page: string;
  map: PreviewSourceMap | undefined;
  design: Pick<ReturnType<typeof useDesignEditing>, 'onStructure' | 'edit'>;
  tool: PreviewTool | null;
  onTool: (tool: PreviewTool | null) => void;
}

/**
 * A row hidden in the preview: its source when it has one (it survives a reload), else its place with
 * its tag and name, so a reload that moved another element there does not hide that one.
 */
export interface HiddenRow {
  src?: string;
  index: number;
  tag?: string;
  name?: string;
}

/** The hidden list with row `n` (at `index`) hidden or shown again. */
export function withHidden(list: readonly HiddenRow[], n: { src?: string; tag?: string; name?: string }, index: number, hidden: boolean): HiddenRow[] {
  const same = (h: HiddenRow) => (n.src ? h.src === n.src : !h.src && h.index === index);
  const rest = list.filter((h) => !same(h));
  if (!hidden) return rest;
  return [...rest, n.src ? { src: n.src, index } : { index, ...(n.tag !== undefined ? { tag: n.tag } : {}), ...(n.name !== undefined ? { name: n.name } : {}) }];
}

/** The `oide-hide` that names a kept row: by source, else by place while the element there is the same one. */
export const hideMessage = (h: HiddenRow, hidden: boolean) => ({
  type: 'oide-hide',
  index: h.index,
  ...(h.src ? { src: h.src } : { ...(h.tag !== undefined ? { tag: h.tag } : {}), ...(h.name !== undefined ? { name: h.name } : {}) }),
  hidden,
});

/** A new op with this new-element id (duplicate and group make one). */
function withId(op: StructureOp, id: string): StructureOp {
  return op.op === 'duplicate' || op.op === 'wrap' ? { ...op, newId: id } : op;
}

/** A range selects at most this many rows (the frame's multiple selection holds 50). */
const RANGE_MAX = 50;

export function useLayers({ open, onOpen, pickable, post, selection, multi = null, onDeselect, page, map, design, tool, onTool }: LayersOptions) {
  const [tree, setTree] = useState<PreviewTree | null>(null);
  /** The rows hidden in the preview, per page (kept across loads). */
  const hiddenRef = useRef<Map<string, HiddenRow[]>>(new Map());
  /** A row was picked here: the frame's answer is the Select tool's selection even before the tool shows as on. */
  const expectSelect = useRef(false);
  /** The frame reports its tree while the panel shows it or Select is on (the preview's Layers keys act on the selection's row). */
  const watching = pickable && (open || tool === 'select');
  const live = useRef({ tree, selection, page, tool, open, watching });
  live.current = { tree, selection, page, tool, open, watching };

  // Watch the page (again on each page load: `onReady`).
  useEffect(() => {
    if (!pickable) return;
    post({ type: 'oide-tree-watch', on: watching });
    if (!watching) setTree(null);
  }, [watching, pickable, post]);
  /** A page loaded (after its pending edits were played): watch it again, and hide its hidden rows again. */
  const onReady = useCallback(
    (loaded?: string) => {
      setTree(null);
      if (live.current.watching) post({ type: 'oide-tree-watch', on: true });
      for (const h of hiddenRef.current.get(loaded ?? live.current.page) ?? []) post(hideMessage(h, true));
    },
    [post],
  );
  const onTree = useCallback((m: PreviewTree) => {
    if (live.current.watching) setTree(m);
  }, []);
  /** Whether an `oide-selected` comes from a row picked here (accepted with the tool still switching on). */
  const takeSelect = useCallback(() => {
    const was = expectSelect.current;
    expectSelect.current = false;
    return was;
  }, []);

  const select = useCallback(
    (i: number, add?: boolean) => {
      const n = live.current.tree?.nodes[i];
      if (!n) return;
      if (live.current.tool !== 'select') onTool('select');
      expectSelect.current = true;
      // Ctrl/Cmd+click: add the row to the selection (or take it out), as Shift+click in the preview.
      post({ type: 'oide-select-node', index: i, ...(n.src ? { src: n.src } : {}), ...(add && live.current.selection ? { add: true } : {}) });
    },
    [onTool, post],
  );
  /** Shift+click: the rows from the anchor to the one clicked, that one last (it becomes the selection). */
  const selectRange = useCallback(
    (list: readonly number[]) => {
      const nodes = live.current.tree?.nodes;
      const rows = list.filter((i) => !!nodes?.[i]).slice(-RANGE_MAX);
      if (!nodes || !rows.length) return;
      if (live.current.tool !== 'select') onTool('select');
      expectSelect.current = true;
      rows.forEach((i, k) => {
        const n = nodes[i]!;
        post({ type: 'oide-select-node', index: i, ...(n.src ? { src: n.src } : {}), ...(k > 0 ? { add: true } : {}) });
      });
      if (rows.length > 1) trackDesignLayersAction('range_select');
    },
    [onTool, post],
  );

  /** Make a plan an edit: pending, shown live when main can write it, else a request for the agent. */
  const apply = useCallback(
    (plan: LayersPlan, track: DesignLayersAction) => {
      const t = live.current.tree;
      if (!plan.ok) {
        toast(plan.reason, 'info');
        return;
      }
      const n = t?.nodes[plan.row];
      if (!n) return;
      const sel = live.current.selection;
      const target: StructureTarget = {
        ...(plan.src ? { src: plan.src } : {}),
        selector: sel && sel.node === plan.row ? sel.selector : `${n.tag}${n.name ? ` "${n.name}"` : ''}`,
        page: live.current.page,
      };
      const edit = design.onStructure(target, (id) => withId(plan.op, id), opRefs(plan.src, plan.op), plan.detail);
      if (!edit) return;
      trackDesignLayersAction(track);
      if (!edit.writable) toast(`Added as a request for the agent: ${rowLabel(n)} is not written in the page's HTML here. Send it with Ask the agent.`, 'info');
      else if (plan.op.op === 'delete' && sel?.node === plan.row) onDeselect();
    },
    [design, onDeselect],
  );

  const act = useCallback(
    (action: LayersAction, i: number) => {
      const t = live.current.tree;
      if (!t) return;
      apply(planAction(t, action, i, 'n0'), action);
    },
    [apply],
  );
  /** A Layers key pressed in the frame: acts on the selection's row. */
  const onKey = useCallback(
    (action: LayersAction) => {
      const i = live.current.selection?.node;
      if (i === undefined) {
        toast('That element is not in Layers (more than 2000 elements, or deeper than 30).', 'info');
        return;
      }
      act(action, i);
    },
    [act],
  );

  const rename = useCallback(
    (i: number, name: string) => {
      const n = live.current.tree?.nodes[i];
      if (!n) return;
      apply({ ok: true, row: i, src: n.src, op: { op: 'rename', name } }, 'rename');
    },
    [apply],
  );
  const drop = useCallback(
    (drag: number, target: number, zone: DropZone) => {
      const t = live.current.tree;
      if (t) apply(planDrop(t, drag, target, zone), 'drag');
    },
    [apply],
  );
  const hide = useCallback(
    (i: number, hidden: boolean) => {
      const n = live.current.tree?.nodes[i];
      if (!n) return;
      post({ type: 'oide-hide', index: i, ...(n.src ? { src: n.src } : {}), hidden });
      const p = live.current.page;
      hiddenRef.current.set(p, withHidden(hiddenRef.current.get(p) ?? [], n, i, hidden));
      if (hidden) trackDesignLayersAction('hide');
    },
    [post],
  );
  /** Show every row hidden on this page again. */
  const showAll = useCallback(() => {
    const p = live.current.page;
    const t = live.current.tree;
    const list = hiddenRef.current.get(p) ?? [];
    const shown = new Set<string>();
    for (const h of list) {
      post(hideMessage(h, false));
      shown.add(h.src ?? `#${h.index}`);
    }
    // Rows the frame reports hidden that the list does not name (a page hidden before a reload of the list).
    t?.nodes.forEach((n, i) => {
      if (n.hidden && !shown.has(n.src ?? `#${i}`)) post({ type: 'oide-hide', index: i, ...(n.src ? { src: n.src } : {}), hidden: false });
    });
    hiddenRef.current.delete(p);
    trackDesignLayersAction('show_all');
  }, [post]);

  const react = !!tree?.nodes.some((n) => isReactSrc(n.src));
  const note =
    map === 'too-large'
      ? 'This page is too large for direct edits (over 2 MB), so changes here go to the agent as a request.'
      : react
        ? 'React designs are restructured by their agent: changes here go to it as a request.'
        : map === 'off'
          ? 'This page is shown without its source map, so changes here go to the agent as a request.'
          : undefined;

  const panel: Omit<LayersPanelProps, 'onClose'> = {
    tree,
    selected: selection?.node ?? null,
    also: (multi?.items ?? []).flatMap((it) => (it.node !== undefined && it.node !== selection?.node ? [it.node] : [])),
    onSelect: select,
    onSelectRange: selectRange,
    onShowAll: showAll,
    onFilter: () => trackDesignLayersAction('filter'),
    onAction: act,
    onRename: rename,
    onDrop: drop,
    onHide: hide,
    ...(note ? { note } : {}),
    ...(design.edit.blocked ? { blocked: design.edit.blocked } : {}),
  };
  return { panel, onTree, onReady, onKey, takeSelect, toggle: () => onOpen?.(!open) };
}
