## [2026-12-21] build | Compare the Autopilot line before and after a settings change

Main now records the Autopilot line's setting changes. Each save in the person's path compares what shapes the line
before and after, and records each change as `{ at, setting, from, to, projectId? }`. Values are typed only (numbers,
booleans, enum values, counts) and the newest 200 are kept, in `ui_state` under `line-changes`.
`autopilot.lineChanges` lists them, and `autopilot.runs` also takes a `{ from, to }` window: the runs that began in it.
The Autopilot screen's new Changes tab compares equal spans before and after a chosen change: "median 14m → 9m",
"Sent back · 7 → 2", the changed stage outlined, and a note when a side has fewer than 5 runs. The orchestrator's
Autopilot feature file names `autopilot.lineChanges` and how to compare. New telemetry `autopilot_line_compared`
carries only the stage and whether there were enough runs.
Pages: [screen-autopilot](../pages/screen-autopilot.md), [storage](../pages/storage.md),
[autopilot](../pages/autopilot.md), [telemetry](../pages/telemetry.md).
