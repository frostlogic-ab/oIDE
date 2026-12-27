## [2026-12-27] build | Agents opens on the line

The Agents screen opens on the Line. The view picked last, Line or Tiles, is kept in `settings.ui.agentsView`; Archived never
is ([screen-wall › Views](../pages/screen-wall.md#views), [ADR 0067](../../adr/0067-the-line-is-a-view-of-the-agents.md)).

- New command "Show agents as tiles" / "Show agents on the line" (`oide.wall.switchView`).
- On the Line a new request or question shows its toast; on Tiles the tile shows it, as before.
- `perf_summary` has `wall_view`, and never mixes the render times of the two views ([telemetry](../pages/telemetry.md)).
- A change to one of 60 agents renders one row (`LineView.test.tsx`); nothing had to change for that.
- The shortcuts overlay calls the group Agents, not Wall.
- E2E: `line.spec.ts`; specs that need a tile call `openTiles` ([testing](../pages/testing.md)).
- The mock (`dev:web`) opens on the Line too; `&view=tiles` picks the tiles.
