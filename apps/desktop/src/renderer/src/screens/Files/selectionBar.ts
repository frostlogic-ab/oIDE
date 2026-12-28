/** Where the editor's selection toolbar stands, inside the editor's box (EditorPane.tsx). */

/** It stays this far from the box's edges. */
const EDGE = 8;
/** From the selection's first line up to the toolbar's top, with a mouse. */
const ABOVE = 40;

export interface Size {
  width: number;
  height: number;
}

/** The selection's first and last line in the box, in px. `undefined`: scrolled out of view. */
export interface SelectionPlace {
  start?: { top: number; left: number };
  bottom?: number;
}

/**
 * With a mouse above the selection. By touch at the lower edge, away from the phone's own menu, which stands on the
 * selection; at the upper edge when the selection ends down there. Always whole inside the box.
 */
export function placeSelectionBar(bar: Size, box: Size, { start, bottom = 0 }: SelectionPlace, touch: boolean): { top: number; left: number } {
  const low = box.height - bar.height - EDGE;
  const top = !touch ? Math.max(EDGE / 2, (start?.top ?? 0) - ABOVE) : bottom > low ? EDGE : low;
  return { top, left: Math.max(EDGE, Math.min(start?.left ?? 0, box.width - bar.width - EDGE)) };
}
