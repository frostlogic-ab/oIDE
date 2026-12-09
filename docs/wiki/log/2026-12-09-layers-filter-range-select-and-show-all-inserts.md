## [2026-12-09] build | Layers filter, range select and Show all; inserts where dropped or clicked; manage blocks in Assets

Design usability review, Layers / Insert / Assets card. The **Layers panel** gets a filter field (rows
by name, tag or kind, with their frames), Shift+click ranges, Ctrl/Cmd+click to add a row, and
Alt+click on a chevron (Alt+Right / Alt+Left) to open or close every branch. Hidden rows are kept by
the app per page and hidden again after each load (an Undo of a structural edit reloads the page),
with "N hidden in the preview · Show all" in the panel. See
[screen-artifacts.md › Layers panel](../pages/screen-artifacts.md#layers-panel).

**Inserts land where the user points**: an Assets drag over the preview asks the frame what is under
the pointer (`oide-drop-probe`), which draws the insertion line and answers `oide-drop-place` (before,
after, inside a frame, or the end of the page); the drop goes there. Frame and Text with nothing
selected are placed with a click (`oide-place-mode`). `artifacts.applyDesignEdits` `insert` takes
`beforeSrc` ([artifacts.md › Direct edits](../pages/artifacts.md#direct-edits)).

**Blocks**: Make a block confirms with a toast (Show opens Assets) and refuses a name another block
has; each block in Assets has a menu (Rename, Stop being a block, Select original) and a note that an
inserted block is a copy; images show a thumbnail of themselves. See
[screen-artifacts.md › Insert and Assets](../pages/screen-artifacts.md#insert-and-assets). Telemetry:
`design_layers_action` gains show_all, filter and range_select; `design_insert` gains rename_block,
unblock and a `place` ([telemetry.md](../pages/telemetry.md)).
