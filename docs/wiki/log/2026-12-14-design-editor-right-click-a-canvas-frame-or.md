## [2026-12-14] build | Design editor: right-click a Canvas frame or an Assets block

Design Canvas frame labels and Assets rows gained right-click menus through `useContextMenu`. A frame
label's menu is Open in Preview, then the `···` items, built once in `frameItems`. A block's menu is
Insert at selection, then `blockItems`. An image's menu is Insert at selection only. Rows blocked from
inserting are now `aria-disabled`, not `disabled`, so they keep focus and the menu, which gives the
reason. New `context_menu_opened` surfaces: `design_frame` and `design_asset`. Pages:
[screen-artifacts](../pages/screen-artifacts.md), [telemetry](../pages/telemetry.md),
[design-system](../pages/design-system.md).
