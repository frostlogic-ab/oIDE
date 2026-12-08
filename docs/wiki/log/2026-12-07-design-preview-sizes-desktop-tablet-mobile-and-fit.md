## [2026-12-07] build | Design preview sizes: Desktop, Tablet, Mobile and Fit

A design's Preview now has a **Size** switch next to the View switch: Fit (the pane's width, as
before), Desktop 1440, Tablet 768 and Mobile 390, with the width the page is laid out at. A fixed
size renders the frame at that CSS width, centred, scaled down with a "Scaled to N%" note when the
pane is narrower. Point and comment maps picks through the scale, and a pin made at a fixed size
says "(at 390px)" in the feedback message. The choice is remembered per artifact in memory. New
telemetry event `artifact_preview_size`. Updated [screen-artifacts](../pages/screen-artifacts.md)
and [telemetry](../pages/telemetry.md).
