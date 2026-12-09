/**
 * Move and resize on the canvas (screen-artifacts.md › Move and resize on the canvas). The frame's
 * picker draws the handles and does the gestures (artifact-preview.ts); this wires what it reports
 * into the direct edits (useDesignEditing.ts), so every gesture is a pending, undoable step saved by
 * Ctrl+S through `artifacts.applyDesignEdits`:
 * - `oide-canvas-edit` (resize, padding, gap, move, nudge): a style step on the selection. A resize
 *   sets W / H in px, which is the Size mode Fixed (a `flex: 1` along a flex parent goes, as the
 *   Design panel's Fixed does).
 * - `oide-canvas-reorder`: a `move` structural edit, as a Layers drag makes it.
 * - `oide-canvas-refused`: an arrow key on an auto margin, which a px value would pin: a toast says why.
 * - `oide-multi-selected`: the Shift+click selection; Align and Distribute (arrangeModel.ts) write
 *   the flex container's CSS or the positioned elements' `left` / `top`.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import type { PreviewCanvasEdit, PreviewCanvasRefused, PreviewCanvasReorder, PreviewMultiSelected, PreviewSelected } from '@oide/protocol';
import { trackDesignCanvasAction, type DesignCanvasAction } from '../../lib/telemetry';
import { toast } from '../../stores/ui';
import { arrangeOptions, planArrange, type ArrangeOp } from './arrangeModel';
import { sizeChanges, type StyleChange } from './DesignEditor';
import { isReactStructureSrc, type DesignEditSection } from './designEdits';
import type { useDesignEditing } from './useDesignEditing';

export interface CanvasOptions {
  selection: PreviewSelected | null;
  design: Pick<ReturnType<typeof useDesignEditing>, 'onTargets' | 'onStructure'>;
}

/** The Design panel's Align and Distribute for a multiple selection. */
export interface ArrangeProps {
  count: number;
  /** Why each op is off for this selection (absent: it applies). */
  off: Record<ArrangeOp, string | undefined>;
  onArrange: (op: ArrangeOp) => void;
}

const SECTION: Record<PreviewCanvasEdit['action'], DesignEditSection> = { resize: 'size', padding: 'spacing', gap: 'layout', move: 'layout', nudge: 'layout' };
/** Arrow-key nudges come in bursts: one telemetry event per burst. */
const NUDGE_QUIET_MS = 2000;

export function useCanvas({ selection, design }: CanvasOptions) {
  const [multi, setMulti] = useState<PreviewMultiSelected | null>(null);
  const live = useRef({ selection, design, multi });
  live.current = { selection, design, multi };
  const lastNudge = useRef(0);

  const track = useCallback((action: DesignCanvasAction, nudge = false) => {
    if (nudge) {
      const now = Date.now();
      const quiet = now - lastNudge.current > NUDGE_QUIET_MS;
      lastNudge.current = now;
      if (!quiet) return;
    }
    trackDesignCanvasAction(action);
  }, []);

  /** A handle dragged, a positioned element moved, an arrow key: one step on the selection. */
  const onEdit = useCallback(
    (m: PreviewCanvasEdit) => {
      const sel = live.current.selection;
      const same = !!sel && (m.src ? sel.src === m.src : sel.selector === m.selector);
      const changes: StyleChange[] = m.styles.flatMap(({ prop, value }): StyleChange[] =>
        // Fixed W / H: the Design panel's Fixed (a flex: 1 along the parent goes too).
        same && m.action === 'resize' && (prop === 'width' || prop === 'height') ? sizeChanges(sel!, prop, 'fixed', value) : [[prop, value]],
      );
      const section = m.action === 'nudge' && m.styles.every((s) => s.prop.startsWith('margin')) ? 'spacing' : SECTION[m.action];
      // A nudge of a multiple selection: the others moved too, in the same step.
      const others = (m.also ?? []).map((o) => ({ target: { ...(o.src ? { src: o.src } : {}), selector: o.selector, page: m.page }, section, changes: o.styles.map(({ prop, value }): StyleChange => [prop, value]) }));
      const made = live.current.design.onTargets([...others, { target: { ...(m.src ? { src: m.src } : {}), selector: m.selector, page: m.page }, section, changes }], { shown: true });
      if (made) track(m.action === 'nudge' ? 'move' : m.action, m.action === 'nudge');
    },
    [track],
  );

  /** Dragged to another place among its siblings: a `move` (pending like a Layers drag). */
  const onReorder = useCallback(
    (m: PreviewCanvasReorder) => {
      const to = m.beforeSrc !== undefined ? { op: 'move' as const, beforeSrc: m.beforeSrc } : m.intoSrc !== undefined ? { op: 'move' as const, intoSrc: m.intoSrc } : null;
      const detail = m.before ? `before the ${m.before.tag}${m.before.label ? ` "${m.before.label}"` : ''}` : 'to the end of its parent';
      // Without a source for it or its new neighbour, a request for the agent (refs left unwritable).
      const op = to ?? { op: 'move' as const, intoSrc: '' };
      const refs = [m.src, to ? (to.beforeSrc ?? to.intoSrc) : undefined];
      // Its new place is among its own siblings: one element made once (React) is one place in the source.
      const sel = live.current.selection;
      const single = !!m.src && sel?.src === m.src && (sel.instances ?? 1) === 1;
      const edit = live.current.design.onStructure({ ...(m.src ? { src: m.src } : {}), selector: m.selector, page: m.page, single }, () => op, refs, detail);
      if (!edit) return;
      track('reorder');
      if (!edit.writable) toast(`Added as a request for the agent: this element ${isReactStructureSrc(m.src) && !single ? 'is made more than once from its source (a list, or a component used twice)' : 'is not written in the page’s HTML here'}. Send it with Ask the agent.`, 'info');
    },
    [track],
  );

  /** A gesture the frame did not make: say why. */
  const onRefused = useCallback((m: PreviewCanvasRefused) => {
    if (m.reason === 'auto-margin')
      toast('Its margin on that side is auto (it is centred or pushed by it): nudging would pin it at this width. Change the margin in Spacing, or the parent’s alignment, instead.', 'info');
  }, []);

  const onMulti = useCallback((m: PreviewMultiSelected) => setMulti(m.items.length >= 2 ? m : null), []);
  const reset = useCallback(() => setMulti(null), []);

  const arrange = useCallback(
    (op: ArrangeOp) => {
      const m = live.current.multi;
      if (!m) return;
      const plan = planArrange(m, op);
      if (!plan.ok) {
        toast(plan.reason, 'info');
        return;
      }
      const made = live.current.design.onTargets(plan.changes.map((c) => ({ target: c.target, section: 'layout' as const, changes: c.changes })));
      if (made) track(op.startsWith('distribute-') ? 'distribute' : 'align');
    },
    [track],
  );

  const arrangeProps = useMemo<ArrangeProps | undefined>(() => (multi ? { count: multi.items.length, off: arrangeOptions(multi), onArrange: arrange } : undefined), [multi, arrange]);
  return { multi, onEdit, onReorder, onRefused, onMulti, reset, arrange: arrangeProps };
}
