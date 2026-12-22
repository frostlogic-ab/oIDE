## [2026-12-22] build | The Dispatch stage says why cards waited

`autopilot.runs` now carries why cards waited on Dispatch: `LineRun.dispatch` (milliseconds per `DispatchWaitReason`,
slot waits after the start under `no_slot`) and a total over every run of the range, with the time no reason was recorded
for beside it, so the parts add up to the stage's time. On the Autopilot screen Dispatch reads "82 runs · median 45m ·
90th 2.5 d", its inspector has **Why cards waited** (Blocked by another card, Held by reason, Waiting for a slot, Not
recorded), and an opened run's Dispatch step lists its own reasons. The orchestrator's `autopilot-line` feature names
them. No telemetry: local numbers only. Updated: [autopilot](../pages/autopilot.md#past-runs),
[screen-autopilot](../pages/screen-autopilot.md#past-runs).
