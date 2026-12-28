## [2026-12-28] build | Sketch opens with the pen by touch

By touch a new sketch opens with Excalidraw's pen, so a finger's first stroke draws; with a mouse, and for an existing sketch, it still
opens with the selection tool. Esc in the canvas closes (or asks) with that pen active, as the person did not pick it. On a phone by touch
the buttons of the toolbar share the canvas's width: at 390px the last one was cut off. No new telemetry: `sketch_attached` and
`sketch_discarded` with the element count already answer whether people draw. Updated [screen-artifacts](../pages/screen-artifacts.md)
and [phone](../pages/phone.md).
