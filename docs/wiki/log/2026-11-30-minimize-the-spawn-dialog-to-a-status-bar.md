## [2026-11-30] build | Minimize the Spawn dialog to a status bar tab

The Spawn dialog gets a Minimize button next to its ×: users asked to leave it while writing a goal
(take screenshots, copy code, open artifacts) without losing the draft. Minimizing docks it as a tab
in the status bar after the CLI status; clicking the tab brings it back as it was, its × discards the
draft (asking first when there is work to lose). AppFrame now renders the Spawn screen in a
`SpawnHost` outside the per-route subtree, so it stays mounted while docked. `Dialog` gained a
`headerActions` slot and the icon set `minimize` / `restore`. New telemetry event `spawn_dock_used`.
Pages: [../pages/screen-spawn.md](../pages/screen-spawn.md), [../pages/desktop-shell.md](../pages/desktop-shell.md),
[../pages/telemetry.md](../pages/telemetry.md).
