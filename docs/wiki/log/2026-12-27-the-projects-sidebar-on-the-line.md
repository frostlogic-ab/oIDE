## [2026-12-27] build | The Projects sidebar on the Line

Agents opens on the Line, which had no Projects sidebar, so nobody saw where to add a project. The sidebar is now beside
all three views ([screen-wall](../pages/screen-wall.md#the-line-view), [ADR 0067](../../adr/0067-the-line-is-a-view-of-the-agents.md),
amendment).

- The Line's box has the 360px minimum of Tiles, so the sidebar shrinks first; at 200% zoom in a 1100px window the Line
  goes below that instead of being cut off ([narrow windows](../pages/screen-wall.md#the-line-in-narrow-and-zoomed-windows)).
- `ResizableAside` took the box around the Line's `<main>` for another sidebar, so the sidebar could not be widened there.
- A click on an agent in the sidebar also clears a search that hides it, and a reviewer selects its builder's row.
- No new usage event: the sidebar's own events and `wall_view_changed` cover it.
