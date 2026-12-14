## [2026-12-14] build | Right-click menus share useContextMenu, with context_menu_opened

The Files tabs, the Files tree (rows and project headers) and the Wall project rows each copied the
same right-click code: `preventDefault`, the Menu key / Shift+F10 opening the menu under the row,
`bg-selected` while open, and `onClose`. They now use `useContextMenu` from `@oide/ui`, which returns
`{ open, target, bind, close, menu }` and takes `onOpen(via, target)`. Behaviour is unchanged. Each
opening sends `context_menu_opened` (`surface` files_tab / files_tree / wall_project, `via` pointer / key)
when usage analytics is on. The right-click menu convention (keyboard too, `bg-selected` while open,
same items as the row's `···` menu) is in [design-system](../pages/design-system.md#right-click-menus);
the event is in [telemetry](../pages/telemetry.md).
