## [2026-12-27] build | The line: one place says which step and mark an agent has

The oIDE Design shows every agent in one of five steps (Queued, Working, Checking, Ready to merge, Landed) with a small
status mark. `apps/desktop/src/renderer/src/lib/line.ts` now decides both, for the line, the river, the answer cards and
Focus that later cards build. No screen uses it yet, so nothing a person sees changed, and it needs no telemetry event.

- The table of statuses to steps and marks: [screen-wall › The line](../pages/screen-wall.md#the-line).
- The status decides first; the verification gate only on submitted work ([verification](../pages/verification.md)).
  "Ready for review" without a gate result never says that checks passed.
- J and K walk the line's columns left to right, as they are drawn. The design's Focus list groups by what needs the
  person first; that order comes with Focus's own card.
