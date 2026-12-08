## [2026-12-08] build | Move and resize on the canvas: handles, guides, align and distribute

A design's Select tool gets Figma-style canvas gestures, drawn by the picker in the frame's own layer
(never part of the page or the file): 8 resize handles (px width / height, the Size mode Fixed; Shift
keeps the ratio, Alt from the centre), pink padding handles (Alt: all sides) and gap handles between
the children of a flex or grid container, drag to reorder in a flex or grid parent (ghost and insertion
line, a `move` edit), free moves of positioned elements (`top` / `left`), arrow-key nudges (margin in
the flow, position when positioned), and smart guides that snap within 4 px to siblings and the parent
and show the distances. Shift+click (in the preview or Layers) makes a multiple selection, and the
Design panel offers Align and Distribute: a flex container's `align-items` / `justify-content` / `gap`
for its children, `left` / `top` for positioned elements, and the reason when an op does not apply.
See [screen-artifacts.md › Move and resize on the canvas](../pages/screen-artifacts.md#move-and-resize-on-the-canvas).

Every gesture is a pending, undoable direct edit saved through `artifacts.applyDesignEdits`; `top` and
`left` join `DESIGN_EDIT_CSS_PROPS`, and the picker protocol gains `oide-canvas-edit`,
`oide-canvas-reorder` and `oide-multi-selected` ([artifacts.md](../pages/artifacts.md)). Telemetry:
`design_canvas_action` ([telemetry.md](../pages/telemetry.md)).
