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

After review: Full height keeps only a height measured while the frame is at its device height
(`oide-page-height` carries the viewport height), so 100vh content cannot feed back through a tall
frame; a new width makes the Canvas ask the frame to measure again (the picker posts only changes);
heights are tied to the saved version; Reset layout has Undo.

Pages: [screen-artifacts](../pages/screen-artifacts.md#canvas), [artifacts](../pages/artifacts.md),
[telemetry](../pages/telemetry.md).

Second review: a height measured before the page finished loading (a React render, an image) was kept
and every later report, made inside the tall frame, dropped. Now a disagreeing report puts the frame back
at its device height to measure again; a recheck that gives the same height settles it (100vh content),
at most 5 per page load.

Third review: a recheck now waits 800 ms for the page to rest and is called off by a report that agrees,
so a Full height frame reopened on a React design no longer jumps to its device height and back.
