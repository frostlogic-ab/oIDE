## [2026-12-27] build | The line: a view of the Agents screen

The Agents screen's switch now reads Line, Tiles, Archived; Tiles stays the default. The Line shows every agent as a 26px
row in five columns, from Queued to Landed today ([ADR 0067](../../adr/0067-the-line-is-a-view-of-the-agents.md)).

- The view, its rows, tooltip and keys: [screen-wall › The line](../pages/screen-wall.md#the-line).
- `Tooltip` (portal mode) now goes above its trigger when there is no room below, and stays open through the scroll with
  which keyboard focus brings its trigger into view ([design-system](../pages/design-system.md)).
- New event `wall_view_changed` and context-menu surface `wall_line` ([telemetry](../pages/telemetry.md)).
- Mock walls: `?wall=line` (32 agents in every state), `?wall=line-held` (both banners), `&view=line`.
- Landed today is only its heading until its own card fills it.
