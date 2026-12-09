## [2026-12-09] build | Plan with an agent: the planner covers every design change since the last plan

Planning a design again produced cards that missed small edits made since the previous plan. Now
`artifacts.planBoard` takes `designSince: [{ id, version }]` (per design in the context): main lists
what changed from that version to the current one (`designChanges` / `formatDesignChanges`) and the
planning brief gets a `## What changed in the design` section that asks for every change to end up in a
card or be named as already in the code, and a last step mapping each change to its card. Up to 30,000
characters the lists go inline; past that main writes the full list to `design-changes-<id>.md` in the
planning agent's scratch folder and the brief gives the outline and names the file. Every plan with a
design in its context records `ui_state` `design-planned:<id>` (`artifacts.designPlanned`), the starting
point of the next plan. Telemetry `board_plan_started` gains `design_changes` (a count bucket of the
changed files).

Pages: [kanban-boards](../pages/kanban-boards.md) (Plan with an agent › From a design),
[telemetry](../pages/telemetry.md).
