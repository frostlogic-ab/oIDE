## [2026-12-21] build | Orchestrator opens the Autopilot screen and drives line changes there

`ui_open` gets a target `autopilot` (`node`, `edge`, `runId`, `range`, `tab`, `projectId`), checked in main (unknown
project, run not on the line in the range) and routed with the Autopilot screen's own route params; `projectId`
switches the window's scope. Drive mode routes a `settings.update` that touches only the Autopilot inspector's settings
to the stage that holds them and pulses the row by its new `data-setting` (`lineStageOfSetting` in
`autopilot-line.ts`); `autopilot.runs` shows the screen on the same numbers, `autopilot.setEnabled` and
`autopilot.pause` go to Approved and Dispatch. The transcript names the stage. `LineNode` moved to `line-nodes.ts`
(re-exported) so `ui-open.ts` can use it without an import cycle through `settings.ts`. Pages:
[orchestrator](../pages/orchestrator.md#the-autopilot-line), [screen-autopilot](../pages/screen-autopilot.md),
[telemetry](../pages/telemetry.md).
