## [2026-12-12] build | Plan with an agent: pick several artifacts at once in the Context row

The Context row's **+ Artifact or file** panel (`ContextChips`' `AddContext`, shared by Spawn and Plan
with an agent) replaced its one-artifact `<select>` with the shared multi-select `ArtifactPicker`, inline
(new `inline`, `verb`, `limitNote`, `allTakenNote` props): tick several, **Add N** adds them in the order
ticked, keeps duplicates out and returns focus to the trigger. Artifacts already in the row and an
`exclude` list (Plan with an agent: the board itself) are not offered. A `max` prop (Plan with an agent:
`BOARD_PLAN_LIMITS.context`) disables the trigger at the limit with "Up to 10 items of context", so
`PlanDialog.start` no longer slices the context: every chip shown is sent. File and URL entry are
unchanged. No new telemetry: `board_plan_started.context` already counts chips.

Pages: [kanban-boards](../pages/kanban-boards.md), [screen-spawn](../pages/screen-spawn.md),
[screen-focus](../pages/screen-focus.md).
