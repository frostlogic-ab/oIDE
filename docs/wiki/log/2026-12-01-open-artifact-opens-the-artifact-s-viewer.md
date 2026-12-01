## [2026-12-01] build | Open artifact opens the artifact's Viewer

The Open artifact buttons for an artifact agent (Wall tile, Focus suggestions, the Review screen)
navigated to Artifacts with the artifact's id, which only selected its card in the grid. They now
pass `open: true` on the `artifacts` route; the screen opens that artifact's Viewer once the list has
loaded and replaces the route without the flag, so closing the Viewer stays on the grid. Other links
to an artifact (the Wall's artifacts aside, Focus Inspector, Files) still only select the card. See
[screen-artifacts](../pages/screen-artifacts.md) and [screen-wall](../pages/screen-wall.md).
