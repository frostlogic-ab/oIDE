## [2026-12-09] build | Autopilot starts each agent on the pool member the pick chooses

`AutopilotService` now uses the account pool (`agents.autopilot.pool` and `pick`): for every start it checks the
governor's lines and its own pace for each member of the effective pool (`poolMembers`), picks one with
`chooseAccount` (round robin from the saved `lastPicked`, or least usage from Claude Code's tightest window and
Codex's usage windows), and starts on that member's CLI and account with Spawn's mode and model for that CLI. A
held member is skipped; the board holds only when every member holds. `spawn_default` (the default) behaves as
before. `AutopilotBoardStatus` gains `nextAccount` and `poolSize`: the board's Autopilot bar and the status bar's
popover name the account of the next start, and a hold of the whole pool says so. The first switch-on dialog
lists the pool and the pick. `autopilot_start` gains `pick` and a pool size bucket. Schedules keep the account in
their spec. ADR 0039 amendment 2026-12-09.

Pages: [autopilot](../pages/autopilot.md#which-account-a-start-uses), [claude-accounts](../pages/claude-accounts.md),
[schedules](../pages/schedules.md), [telemetry](../pages/telemetry.md).
