## [2026-12-08] build | Back and Forward step through an open artifact

Back (Alt+Left) skipped an open artifact: whether the Viewer was open was local state on the Artifacts screen, and
the `open` flag was dropped from the route once used. Now `open` (and a board's `cardId`) stays in the route while
the Viewer is open. Opening a Viewer is a `navigate`, and the router puts that artifact's grid before it
(`historyStepsFor`), so Back from a Viewer shows the grid with its card selected; closing the Viewer
(`closeArtifactViewer`) is a step back to that grid, so Forward reopens it; Back to an artifact left for Focus or
Settings reopens it (a board on the same card). Clicking cards stays a `replace`. The draft resume adds no step when
the route already opens the artifact; a deleted artifact in history falls back to the grid. Pages:
[screen-artifacts](../pages/screen-artifacts.md), [desktop-shell](../pages/desktop-shell.md).
