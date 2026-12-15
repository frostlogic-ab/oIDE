## [2026-12-14] build | Agent menu on the Wall sidebar rows, the Focus agent list and Archived rows

The Wall tile's right-click menu (`agentMenuItems` in `lib/agentMenu.ts`) now opens on the other three lists that
show an agent, through `useContextMenu` (right click, or the Menu key / Shift+F10): the Wall sidebar agent rows
(surface `wall_sidebar_agent`; Compact… asks first through the Wall's dialog, like the tile), the Focus agent list
(`focus_agent_list`; the current agent's card is now a focusable `<div>`, and archiving another agent leaves Focus on
the one on screen) and Wall › Archived rows (`wall_archived`, focusable; the archived item set: Unarchive and Delete
permanently…, never Stop or Archive). Archive from the sidebar or Focus list asks first for a video export session
(`useArchiveAgent`). The three surfaces were added to `CONTEXT_MENU_SURFACES` for `context_menu_opened`.
Pages: [screen-wall](../pages/screen-wall.md), [screen-focus](../pages/screen-focus.md),
[telemetry](../pages/telemetry.md), [design-system](../pages/design-system.md).
