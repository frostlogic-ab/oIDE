## [2026-12-14] build | Artifacts screen: right-click menus and Move to folder

The Artifacts grid gets right-click menus (also the Menu key and Shift+F10) on artifact cards, folder tiles and empty
grid space, so artifacts and folders can be managed without the detail pane or dragging. New `MoveToFolderDialog`
(a searchable folder tree, root first, New folder, the current folder and a moving folder's subtree disabled) and
`FolderDeleteDialog` (says what moves to the parent; never deletes an artifact). F2 and Delete work on the focused
card or tile. `context_menu_opened` gains the `artifacts_card`, `artifacts_folder` and `artifacts_grid` surfaces.
Pages: [screen-artifacts](../pages/screen-artifacts.md) › Folders › Context menus, [telemetry](../pages/telemetry.md).
