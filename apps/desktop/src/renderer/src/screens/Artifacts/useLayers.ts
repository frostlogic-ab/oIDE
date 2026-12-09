/**
 * The Layers panel's wiring (screen-artifacts.md › Layers panel; the panel is LayersPanel.tsx, the
 * pure model layersModel.ts). While the panel is open, or the Select tool is on (so the preview's
 * Layers keys work with the panel closed), the frame watches its page (`oide-tree-watch`) and posts
 * `oide-tree`; a row picked here selects that element with the Select tool
 * (`oide-select-node`), and the Select tool's selection (`oide-selected` with `node`) marks its row.
 * Actions (the row menu, the panel's keys, the frame's keys: `oide-layers-key`; on every row of a
 * multiple selection when the row acted on is one of it: layersModel.ts `planMulti`) and drops become
 * structural edits through useDesignEditing.ts (`onStructure`): pending, undoable and saved like the
 * Design panel's. The eye hides an element in the preview only (`oide-hide`): never an edit.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LayersAction, PreviewMultiSelected, PreviewSelected, PreviewSourceMap, PreviewTool, PreviewTree } from '@oide/protocol';
import { trackDesignLayersAction, type DesignLayersAction } from '../../lib/telemetry';
import { toast } from '../../stores/ui';
import { isReactSrc, isReactStructureSrc, sourceCounts, type StructureOp } from './designEdits';
import { opRefs, planAction, planDrop, planMulti, rowLabel, type DropZone, type LayersPlan } from './layersModel';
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
  design: Pick<ReturnType<typeof useDesignEditing>, 'onStructure' | 'onStructures' | 'edit'>;
  tool: PreviewTool | null;
  onTool: (tool: PreviewTool | null) => void;
}

/** A new op with this new-element id (duplicate and group make one). */
function withId(op: StructureOp, id: string): StructureOp {
  return op.op === 'duplicate' || op.op === 'wrap' ? { ...op, newId: id } : op;
}

export function useLayers({ open, onOpen, pickable, post, selection, multi = null, onDeselect, page, map, design, tool, onTool }: LayersOptions) {
  const [tree, setTree] = useState<PreviewTree | null>(null);
  /** A row was picked here: the frame's answer is the Select tool's selection even before the tool shows as on. */
  const expectSelect = useRef(false);
  /** The frame reports its tree while the panel shows it or Select is on (the preview's Layers keys act on the selection's row). */
  const watching = pickable && (open || tool === 'select');
  const live = useRef({ tree, selection, multi, page, tool, open, watching });
  live.current = { tree, selection, multi, page, tool, open, watching };

  // Watch the page (again on each page load: `onReady`).
  useEffect(() => {
    if (!pickable) return;
    post({ type: 'oide-tree-watch', on: watching });
    if (!watching) setTree(null);
  }, [watching, pickable, post]);
  const onReady = useCallback(() => {
    setTree(null);
    if (live.current.watching) post({ type: 'oide-tree-watch', on: true });
  }, [post]);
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
      // Shift+click: add the row to the selection (or take it out), as Shift+click in the preview.
      post({ type: 'oide-select-node', index: i, ...(n.src ? { src: n.src } : {}), ...(add && live.current.selection ? { add: true } : {}) });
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
      const refs = opRefs(plan.src, plan.op);
      // React: each element named must be the only one made from its source (a whole tree to count in).
      const counts = t && !t.truncated ? sourceCounts(t.nodes, refs) : [];
      const single = counts.length > 0 && counts.every((c) => c === 1);
      const target: StructureTarget = {
        ...(plan.src ? { src: plan.src } : {}),
        single,
        selector: sel && sel.node === plan.row ? sel.selector : `${n.tag}${n.name ? ` "${n.name}"` : ''}`,
        page: live.current.page,
      };
      const edit = design.onStructure(target, (id) => withId(plan.op, id), refs, plan.detail);
      if (!edit) return;
      trackDesignLayersAction(track);
      if (!edit.writable) {
        const why = refs.some((r) => isReactStructureSrc(r)) && !single ? 'is made more than once from its source (a list, or a component used twice)' : "is not written in the page's HTML here";
        toast(`Added as a request for the agent: ${rowLabel(n)} ${why}. Send it with Ask the agent.`, 'info');
      }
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
  /** A Layers action on every row of a multiple selection: one step, or a toast saying why not. */
  const actMany = useCallback(
    (action: LayersAction, rows: readonly number[], selectors: ReadonlyMap<number, string>) => {
      const t = live.current.tree;
      if (!t) return;
      const plan = planMulti(t, action, rows, 'n0');
      if (!plan.ok) {
        toast(plan.reason, 'info');
        return;
      }
      if (plan.plans.length === 1) {
        apply(plan.plans[0]!, action);
        return;
      }
      const edits = design.onStructures(
        plan.plans.map((p) => {
          const n = t.nodes[p.row]!;
          const counts = t.truncated ? [] : sourceCounts(t.nodes, opRefs(p.src, p.op));
          const single = counts.length > 0 && counts.every((c) => c === 1);
          return {
            target: { ...(p.src ? { src: p.src } : {}), single, selector: selectors.get(p.row) ?? `${n.tag}${n.name ? ` "${n.name}"` : ''}`, page: live.current.page },
            make: (id: string) => withId(p.op, id),
            refs: opRefs(p.src, p.op),
            ...(p.detail ? { detail: p.detail } : {}),
          };
        }),
      );
      if (!edits) return;
      trackDesignLayersAction(action);
      if (edits.some((e) => !e.writable)) toast('Added as a request for the agent: some of these layers are not written in the page’s HTML here, or are made more than once from their source. Send it with Ask the agent.', 'info');
      else if (action === 'delete') onDeselect();
    },
    [apply, design, onDeselect],
  );
  /** A Layers key pressed in the frame: acts on the selection's row, or on every row of a multiple selection. */
  const onKey = useCallback(
    (action: LayersAction) => {
      const { selection: sel, multi: many } = live.current;
      const items = many && many.items.length >= 2 ? many.items : null;
      const rows = items ? items.map((it) => it.node) : [sel?.node];
      if (!rows.length || rows.some((i) => i === undefined)) {
        toast(items ? 'Some of those elements are not in Layers (more than 2000 elements, or deeper than 30).' : 'That element is not in Layers (more than 2000 elements, or deeper than 30).', 'info');
        return;
      }
      if (!items) {
        act(action, rows[0]!);
        return;
      }
      actMany(action, rows as number[], new Map(items.map((it) => [it.node!, it.selector])));
    },
    [act, actMany],
  );
  /**
   * A Layers action from the panel (its keys or a row's menu) on row `i`: on every selected row when
   * `i` is one of a multiple selection (as the frame's keys do), else on that row alone.
   */
  const onPanelAction = useCallback(
    (action: LayersAction, i: number) => {
      const { selection: sel, multi: many } = live.current;
      const items = many && many.items.length >= 2 ? many.items : null;
      const inSelection = !!items && (sel?.node === i || items.some((it) => it.node === i));
      if (!inSelection) {
        act(action, i);
        return;
      }
      onKey(action);
    },
    [act, onKey],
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
      if (hidden) trackDesignLayersAction('hide');
    },
    [post],
  );

  const react = !!tree?.nodes.some((n) => isReactSrc(n.src));
  const note =
    map === 'too-large'
      ? 'This page is too large for direct edits (over 2 MB), so changes here go to the agent as a request.'
      : react
        ? 'React design: elements written in its JSX are restructured here; ones made in code (a list, a condition, a component) become requests for the agent.'
        : map === 'off'
          ? 'This page is shown without its source map, so changes here go to the agent as a request.'
          : undefined;

  const panel: Omit<LayersPanelProps, 'onClose'> = {
    tree,
    selected: selection?.node ?? null,
    also: (multi?.items ?? []).flatMap((it) => (it.node !== undefined && it.node !== selection?.node ? [it.node] : [])),
    onSelect: select,
    onAction: onPanelAction,
    onRename: rename,
    onDrop: drop,
    onHide: hide,
    ...(note ? { note } : {}),
    ...(design.edit.blocked ? { blocked: design.edit.blocked } : {}),
  };
  return { panel, onTree, onReady, onKey, takeSelect, toggle: () => onOpen?.(!open) };
}
