## [2026-12-22] build | The orchestrator is told which settings changed since its last message

The person switches Autopilot or changes a limit in the window, and the orchestrator's conversation, resumed for days,
kept the old value. The new `OrchestratorLiveState` keeps what it was last told (`ui_state` key `orchestrator-told`,
typed values and ids only) and `OrchestratorService.flush` puts one block with what changed before the person's next
words. A change alone never starts a turn; values are compared, not clicks; the state counts as told only once the
message was sent; a change made before a restart counts too. The panel hides the block.

`lineChangesBetween` now compares two sets of typed values (`lineValuesOf`, `lineChangesOf`), so stored values and the
settings now go through the same code. `LINE_CHANGE_LABELS` and `changeValueText` moved from the renderer to
`packages/protocol/src/line-changes.ts`. The person's words are capped before oIDE's own lines are added, so those never
cut a long request short. No telemetry was added.

Pages: [orchestrator](../pages/orchestrator.md#what-changed-since-its-last-message-mainservicesorchestrator-live-statets),
[storage](../pages/storage.md).
