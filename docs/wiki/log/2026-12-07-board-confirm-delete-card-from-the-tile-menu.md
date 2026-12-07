## [2026-12-07] build | Board: confirm Delete card from the tile menu, collapsible columns

- **Delete card** in a tile's ⋯ menu deleted at once, one item below the Move to … items. It now asks
  with the same dialog as the open card's Delete (`DeleteCardDialog.tsx`, shared by `CardPanel` and
  `BoardView`); focus goes to the neighbouring card or the column's New card button.
  [kanban-boards](../pages/kanban-boards.md#deleting-cards).
- **Columns collapse** to a 40px strip (name, count, colour, search matches, Expand) from the column menu
  or a chevron in the header. A view preference on this computer (`collapsedColumns.ts`, localStorage,
  board id → column ids), never in the board file, so board versions and agents are unaffected. Drops,
  Alt+←/→ and Move to … still move cards into a collapsed column.
  [kanban-boards](../pages/kanban-boards.md#collapsing-columns), [screen-artifacts](../pages/screen-artifacts.md).
- Telemetry: `board_column_collapsed { role, cards }` (renderer), to learn whether long done columns
  crowd boards. [telemetry](../pages/telemetry.md).
