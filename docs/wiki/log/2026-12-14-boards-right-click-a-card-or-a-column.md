## [2026-12-14] build | Boards: right-click a card or a column header for its actions menu

A board card's actions were only in a `···` button shown on hover. Now a right click on a card, or the
Menu key / Shift+F10 on its focused title, opens "Actions for <title>" with exactly the same items
(`useContextMenu`); a card main has not saved yet opens none. A right click on a column header (or a
collapsed strip) opens the column menu. Both ignore events bubbling up from React portals below them (the
`···` popup, the Delete column dialog). Opening sends `context_menu_opened` with the new surfaces
`board_card` / `board_column`. Pages: [screen-artifacts](../pages/screen-artifacts.md) (Boards),
[telemetry](../pages/telemetry.md), [design-system](../pages/design-system.md#right-click-menus).
