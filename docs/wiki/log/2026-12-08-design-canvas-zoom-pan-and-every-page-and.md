## [2026-12-08] build | Design canvas: zoom, pan and every page and size side by side as frames

A design's View switch gains **Canvas** (Preview | Canvas | Code | Compare): every page of the design at
each chosen size (Desktop 1440 and Mobile 390 at first; Tablet 768 and custom widths through Add frame)
as live frames on a pannable, zoomable surface, at most 12, with frames off screen paused (unmounted).
Space / middle-drag / scroll pans, Ctrl/Cmd+scroll or pinch zooms, Shift+1 fits, Shift+0 is 100%, and a
zoom % menu. Frames move by their label; a double-click opens that page and size in Preview. The layout
is kept per artifact in localStorage, never in the design's files. Select, the Design panel, Comment and
measuring work in whichever frame is clicked, with the picker's coordinates mapped through the zoom.
`artifacts.previewUrl` takes an optional `page` (checked in main to be a page of the current version).
New telemetry event `design_canvas_opened`. Updated [screen-artifacts](../pages/screen-artifacts.md),
[artifacts](../pages/artifacts.md) and [telemetry](../pages/telemetry.md).
