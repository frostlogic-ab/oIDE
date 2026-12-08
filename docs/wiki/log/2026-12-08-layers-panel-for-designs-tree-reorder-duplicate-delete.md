## [2026-12-08] build | Layers panel for designs: tree, reorder, duplicate, delete, group and hide

A design's Preview gets a **Layers** panel (toolbar toggle, Alt+1): the page's elements as a tree from
the frame (`oide-tree`, at most 2000 nodes, 30 deep), selection synced both ways with the Select tool,
arrow keys, F2 rename (`data-name`), drag and drop with an accent drop line, Duplicate, Delete, Group
into a flex-column frame, Ungroup, Move up / down (also from the preview's keys while an element is
selected), and Hide in preview (frame only, never saved). See
[screen-artifacts.md › Layers panel](../pages/screen-artifacts.md#layers-panel).

`artifacts.applyDesignEdits` gains structural kinds (`duplicate`, `delete`, `move`, `wrap`, `unwrap`,
`rename`) and now applies a call's edits in order on one text per file, following every element's
reference (and the call's new elements, `<path>:n1` / `<ref>+n2`) through each change; the rest of the
file stays byte-identical ([artifacts.md › Direct edits](../pages/artifacts.md#direct-edits)). In the
renderer they are pending, undoable steps like the Design panel's; Undo of one reloads the frame,
which replays the steps left. React designs get the actions as requests for the agent (JSX
restructuring is a gap). Telemetry: `design_layers_action`, and section `layers` on `design_edit`
([telemetry.md](../pages/telemetry.md)).
