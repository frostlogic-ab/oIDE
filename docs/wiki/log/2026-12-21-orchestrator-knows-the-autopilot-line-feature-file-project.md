## [2026-12-21] build | Orchestrator knows the Autopilot line: feature file, project_status line part, eval

The Autopilot screen gets its own feature file, `features/autopilot-line.md` (id `autopilot-line`, the `autopilot`
screen): what the line is and is best for (finding the bottleneck, changing how agents work), when not to use it,
`flow_events` in and changed settings out, the commands by stage (`lineStageOfSetting`), and the changes to say out
loud first. `autopilot.md` keeps the switch and readiness and points to it. `project_status` gains a `line` part
(`lineSummary` of the screen's own `autopilot.runs`, 7 days; [screen-autopilot](../pages/screen-autopilot.md)). `examples.md` adds "Autopilot feels slow". The manual eval
in [orchestrator](../pages/orchestrator.md#manual-eval) gains three requests (13–15) and their first results.
