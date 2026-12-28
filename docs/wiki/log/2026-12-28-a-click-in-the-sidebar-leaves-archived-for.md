## [2026-12-28] build | A click in the sidebar leaves Archived for the agent

Card c_36zjwk9cpn. In Agents › Archived, a click on an agent in the Projects sidebar selected nothing on screen and set the
scope to All projects: Archived has no tile or row for a live agent, and the click took that for "hidden".

- The click now leaves Archived for the live view used last (`showLive`) and selects the agent's tile or row there; on the
  Line a reviewer selects its builder's row ([screen-wall](../pages/screen-wall.md)).
- From Archived, the search, the filter chip and the scope are each reset only when that one hides the agent. On the Line and
  on Tiles a click does what it did.
- No telemetry event: `wall_view_changed` counts picks of a view, and this is not one.
