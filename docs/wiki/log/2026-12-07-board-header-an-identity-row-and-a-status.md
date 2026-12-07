## [2026-12-07] build | Board header: an identity row and a status strip

The open board's header was one wrapping row (Back, title with two meta lines, Autopilot, Sync now,
Search, Columns and properties, Plan with an agent…, New card, ⋯): at normal widths the buttons fell to a
ragged second line and the header grew three lines high, differently for each width and each optional
piece. It is now two fixed rows in a shared `ArtifactHeader` (docs and designs use it too, so every
open artifact has the same header height and the same Back and title position):

- Row 1, one line: Back, title over one meta line, Search cards (200px; `/`, new action `board.search`),
  Plan with an agent…, New card, a gear icon button for Columns and properties, ⋯.
- Row 2, a 32px status strip: Autopilot (switch, state line, its fix, Ready: x of y) on the left; the
  sync line, Sync now and the flow line on the right, which give way first. No strip for a board with
  no project, no source and nothing shipped.
- Container queries (the header's width, not the window's) turn the flow line into an info icon, Plan
  with an agent… into its icon, hide the sync line (Sync now's tooltip says it, amber for a warning)
  and collapse search to an icon button, in that order.

The design canvas draws no open-artifact header, so nothing departs from it (no ADR). No telemetry
change: the header's controls and their events are the same.

Pages: [screen-artifacts](../pages/screen-artifacts.md), [kanban-boards](../pages/kanban-boards.md),
[screen-usage](../pages/screen-usage.md).
