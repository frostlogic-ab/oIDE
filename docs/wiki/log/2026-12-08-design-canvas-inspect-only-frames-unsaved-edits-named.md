## [2026-12-08] build | Design Canvas: inspect-only frames, unsaved edits named, full height, frame sizes, undo removal, keyboard zoom

From the design usability review (Canvas card). A resize, delete or text edit made in a Canvas frame
showed in the frame and was then lost: the Canvas never kept edits. Canvas frames are now inspect only
(the picker's `oide-canvas-frame` mode turns off handles, gestures, in-place text and edit keys), and the
Design panel and status line say to open Preview to edit. Unsaved edits (Design panel, Code) are named
above the canvas with Save. Frames get a menu (Desktop / Tablet / Mobile / Custom width, Full height
measured by the picker, Duplicate, Zoom to frame, Remove), a draggable right edge, Undo on removal, and
an empty canvas offers Add frame and Add all pages (Reset layout in the zoom menu). Zoom works by
Ctrl/Cmd+= / -, Shift+2 (to a frame), the arrow keys pan, and a frame passes Ctrl+wheel and the zoom
keys on to the Canvas. New telemetry event `design_canvas_frame`.

Pages: [screen-artifacts](../pages/screen-artifacts.md#canvas), [artifacts](../pages/artifacts.md),
[telemetry](../pages/telemetry.md).
