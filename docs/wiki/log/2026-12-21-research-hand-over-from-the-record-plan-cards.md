## [2026-12-21] build | Research hand-over from the record: Plan cards…, Create design…, Write doc…

A research record now hands itself over from its header, its More actions and the details pane
(`Research/handoff.tsx`, `useResearchHandoff`): **Plan cards…** opens the board's Plan with an agent dialog with the
record as context and `researchPlanGoal` (`source: 'research'`, the board in `research.from` preselected);
**Create design…** and **Write doc…** (with a Type) create the artifact from research in the record's folder and start
its agent with the brief and the record as context. Unsaved edits are saved first. Main's telemetry observer now
sends `research_handoff` (via button) and `artifact_created { from: research }`, which it used to count as blank.
Pages: [screen-artifacts](../pages/screen-artifacts.md#research-hand-over), [kanban-boards](../pages/kanban-boards.md),
[research](../pages/research.md#hand-over), [telemetry](../pages/telemetry.md).
