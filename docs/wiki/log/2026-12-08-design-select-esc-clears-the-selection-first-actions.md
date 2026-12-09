## [2026-12-08] build | Design Select: Esc clears the selection first; actions work on a multiple selection

Design usability review, selecting. In Preview and Canvas, the first Esc with a selection (one element
or several) now clears it and keeps Select on, so the Design panel's Styles is one key away; the next Esc
leaves Select. A click on the empty page (or the empty Canvas) clears it too. The picker posts the new
`oide-deselected`, and takes `oide-select-clear` from the screen's own Esc.

With several selected, arrow nudges move all of them in one step (`oide-canvas-edit` gained `also`), and
Ctrl/Cmd+D, Del, Ctrl/Cmd+G and Shift+Ctrl/Cmd+G act on every selected layer as one step
(`layersModel.ts` `planMulti`, `useDesignEditing.ts` `onStructures`). Group wraps siblings next to each
other; other cases, and moving several up or down, toast why instead of acting on one.

Pages: [screen-artifacts](../pages/screen-artifacts.md) (Select and Design panel, Move and resize on the
canvas, Tests), [artifacts](../pages/artifacts.md) (the picker).
