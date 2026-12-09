## [2026-12-09] build | Plan the build: Changes since, defaulting to the version last planned

Plan with an agent gets a **Changes since** select per design in its context (`Board/DesignSinceField.tsx`,
model `Board/designSince.ts`): Nothing or an earlier version, defaulting to the design's last plan
(`artifacts.designPlanned`), else the version current when the board's newest card linking it was made,
else Nothing. The counts from `artifacts.designChanges` show under it, the untouched goal follows it
(`planBuildGoal(title, { from, to })`), and Start sends `designSince`. Telemetry: `board_plan_started`
gains `design_since` (was the guess kept). Pages: [screen-artifacts › Plan the build](../pages/screen-artifacts.md#plan-the-build),
[kanban-boards › Plan with an agent](../pages/kanban-boards.md#plan-with-an-agent), [telemetry](../pages/telemetry.md).
