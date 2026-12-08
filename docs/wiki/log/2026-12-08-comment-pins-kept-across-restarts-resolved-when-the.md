## [2026-12-08] build | Comment pins kept across restarts, resolved when the agent's next version lands

Point and comment pins used to live in memory only and vanished once sent. Now each artifact's pins are
kept in oIDE's database (`ui_state` key `artifact-pins:<id>`, at most 100, `ArtifactPin` in
`@oide/protocol`, `ArtifactPinsRepo` in `@oide/store`) through the new `artifacts.pins` /
`artifacts.setPins` commands, read when the artifact opens and deleted with it. Sent pins stay in the
Feedback tray as **Sent · v5** (collapsed per version); when the agent they went to saves a newer version
they ask **Addressed in v6?** with **Resolve** and **Reopen** (back to not sent); resolved ones hide behind
**Show N resolved**. New telemetry event `artifact_pin_review` (resolve or reopen).

Pages: [screen-artifacts](../pages/screen-artifacts.md) (Point and comment, Protocol additions, Tests,
Gaps), [telemetry](../pages/telemetry.md).
