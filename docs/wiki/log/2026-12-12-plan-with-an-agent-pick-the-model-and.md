## [2026-12-12] build | Plan with an agent: pick the model and effort

The Plan with an agent dialog (`Board/PlanDialog.tsx`) gets a **Model:** row with the shared `ModelPickers`
(Claude Code models only), preselected to the project's lead slot (`defaultLeadSlot` with the preset from
`settings.forProject`). Only a pick that differs from that slot goes to `artifacts.planBoard` as `model`, so
a multi-model project strategy is unchanged when the row is left alone. It applies wherever the dialog
opens (board header, the Agent panel's empty state, a design's Plan the build…). `board_plan_started`
gains `model` (`default` or the family picked). Pages: [kanban-boards](../pages/kanban-boards.md#plan-with-an-agent),
[telemetry](../pages/telemetry.md); site guide `docs/site/guide/screens/artifacts.md` gets a Plan with an agent section.
