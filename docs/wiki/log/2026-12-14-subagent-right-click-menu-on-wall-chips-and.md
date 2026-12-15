## [2026-12-14] build | Subagent right-click menu on Wall chips and Focus rows

A subagent chip on a Wall tile and a subagent row in the Focus agent list now open a right-click menu (Menu key /
Shift+F10 too): Open subagent, Stop subagent while it is active (the Focus header's `agents.stopSubagent` call and
toast, now `stopSubagent` in `screens/Focus/actions.ts`), Copy name. Items come from `lib/subagentMenu.ts`. A chip's
right-click never opens the tile's agent menu as well. New `context_menu_opened` surface `subagent`. Pages:
[screen-wall](../pages/screen-wall.md), [screen-focus](../pages/screen-focus.md), [subagents](../pages/subagents.md),
[design-system](../pages/design-system.md), [telemetry](../pages/telemetry.md).
