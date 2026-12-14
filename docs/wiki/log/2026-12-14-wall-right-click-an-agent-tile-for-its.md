## [2026-12-14] build | Wall: right-click an agent tile for its actions (shared agent menu)

A right-click on a Wall tile (or the Menu key / Shift+F10 on the focused tile) opens "Actions for *title*": the
Focus header's actions (Open, Review, Rename…, Pause / Resume / Stop, Compact…, Open pull request, Run again, the
copy and worktree items, Archive) without opening Focus. The items come from `agentMenuItems` in
`lib/agentMenu.ts`, one list of agent actions for every surface that shows an agent (sidebar rows, Focus agent list
and Archived list next); each item calls the existing action, no new IPC. The Focus header's status sets moved next
to the builder, and `useRenameRequest` gained `take` so a rename asked before Focus opens is picked up once. New
`context_menu_opened` surface `wall_tile`. Pages: [screen-wall](../pages/screen-wall.md#tile),
[telemetry](../pages/telemetry.md), [design-system](../pages/design-system.md#right-click-menus).
