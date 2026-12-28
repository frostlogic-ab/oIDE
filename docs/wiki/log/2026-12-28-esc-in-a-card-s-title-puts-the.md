## [2026-12-28] build | Esc in a card's title puts the old title back

Esc in the open card's title saved what was typed: it takes the focus from the field, and that blur saved before React had
rendered the old title again. `TitleField` (`CardPanel.tsx`) now tells its save that Esc is cancelling. Enter and leaving the
field save as before. Test: "Esc in the open card's title" in `Board.test.tsx`. No telemetry: a fix, no new action. Updated
[kanban-boards](../pages/kanban-boards.md#ui).
