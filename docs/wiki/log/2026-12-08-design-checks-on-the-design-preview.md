## [2026-12-08] build | Design checks on the design preview

A **Check** button on a design's Preview toolbar runs mechanical design checks in the preview frame,
through the picker script every served page already loads (no new script, no network): text contrast
below 4.5:1 (3:1 for large text), `<img>` without alt, controls without an accessible name, tap
targets under 24×24 px and horizontal overflow, at the frame's current width, at most 100 findings.
New picker messages `oide-check` / `oide-check-result` / `oide-highlight`; the result is
`PreviewCheckResult` in `PreviewPickerMessage`, accepted only from the frame's window for the pending
check's id, and carries numbers rather than prose (the renderer words each finding). A findings list
over the preview outlines each element on hover and turns findings into Feedback tray pins (Add to
feedback, Add all), so Send N to agent reuses the point-and-comment flow. Telemetry
`artifact_design_check` (count bucket per rule, whether the cap was hit).

Pages: [artifacts](../pages/artifacts.md) (the picker's check messages and rules),
[screen-artifacts](../pages/screen-artifacts.md) (Check, the findings list, tests, limits),
[telemetry](../pages/telemetry.md).
