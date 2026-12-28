## [2026-12-28] build | The Agents screen works on a phone

On a phone the Projects sidebar took 200px of 360 and nothing else had room. It is now a sheet, opened by a button in the bar that names
the chosen project; Line, Tiles and Archived have the whole width ([screen-wall › On a phone](../pages/screen-wall.md#on-a-phone)). Each project has a visible
··· by touch, tiles are one column, and an archived agent's actions are under its title.

- Choosing in the sheet always chooses: a tap on the chosen project keeps it, where a click beside main lets it go.
- The dialogs of a project's menu are drawn beside the sidebar, not in it: Back closes the sheet and hides all in it.
- No key is named on the buttons of a tile by touch.
- No new telemetry event: `context_menu_opened` already says `wall_project` and `wall_archived` with `via: touch` for the ··· buttons.
