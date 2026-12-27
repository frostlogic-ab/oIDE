## [2026-12-27] build | The Line shows agents stopped by a plan limit as waiting

A `rate-limited` agent had the green dot and the "running" chip on the Line, though oIDE never resumes it on its own.

- Its own mark, `limit` (an amber ring with a pause sign), chip "plan limit" and text "Waits for the plan limit" with the reset
  time ([the line](../pages/screen-wall.md#the-line)). In the river it counts as waiting for the person.
- [What clears the most](../pages/screen-wall.md#what-clears-the-most) has cards for it: when it resets, or that this is not
  known, with Open; after the reset, Resume for exactly the agents on the card. Nothing resumes without that click.
- The reducer drops `rateLimitResetAt` when an agent leaves `rate-limited`, and takes no plan window that has already reset:
  else a second limit without a time would have shown an old one, and offered Resume at once.
- With the sixth chip the river's labels give way at larger widths, only while it is there. Measured in Chrome with two-digit
  counts from 1900 to 580px.
- Telemetry: `limit` is a new value of `wall_line_chip_pinned` and `wall_line_answered`.
