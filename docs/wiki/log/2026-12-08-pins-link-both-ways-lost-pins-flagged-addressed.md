## [2026-12-08] build | Pins link both ways, lost pins flagged, Addressed opens Compare, Esc closes the Design check list

Design usability review, Comments and Design checks card. Comment markers and Feedback tray rows now
link both ways: a click on a marker's number in the frame (`oide-pin-clicked`) opens its comment in the
tray, and a tray row's where-button outlines and scrolls to its element (`oide-highlight`), bringing the
Preview forward on the pin's page from Code, Canvas or Compare (feedbackStore `focus`). Once the page
settles the picker reports the pins it could not place (`oide-pins-placed`); the tray flags them
"Element not found on this version." with Re-pin (the next Comment pick moves the pin) and Remove.
Addressed pins get Compare (Visual on the sent version against the new one) and, two or more, Resolve
all. The Design check list has its own Esc scope, so Esc closes it instead of leaving the artifact, and
Check again / Reload and check again. `artifact_pin_review` gains `resolve_all`, `compare` and `repin`.

Pages: [screen-artifacts](../pages/screen-artifacts.md), [artifacts](../pages/artifacts.md),
[telemetry](../pages/telemetry.md).
