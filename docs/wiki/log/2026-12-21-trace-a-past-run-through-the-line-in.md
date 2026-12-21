## [2026-12-21] build | Trace a past run through the line in the Autopilot screen's Runs tab

The Autopilot inspector's Runs tab now lists the runs `autopilot.runs` returned (newest first, title, outcome, lead
time, send-backs by step, start, who started them under Anyone), with a title search and filters from the graph
(a stage's run count or a loop's count in Overview, an edge's count on the graph). Selecting a run (route `runId`,
pushed so Back and Forward step through runs) traces it on the line, ×2 on a loop taken twice, and shows its timeline
with Open agent, Open card (off when the board was deleted) and Review changes. New renderer event
`autopilot_run_opened { outcome, rounds }`. Pages: [screen-autopilot](../pages/screen-autopilot.md#runs),
[telemetry](../pages/telemetry.md).
