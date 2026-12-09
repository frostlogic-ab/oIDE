## [2026-12-08] build | Autopilot account pool setting and picker

Added `agents.autopilot.pool` (which agent CLIs and Claude Code accounts Autopilot may use) and
`agents.autopilot.pick` (`spawn_default`, `round_robin`, `least_usage`; default `spawn_default`, so existing
settings keep today's behaviour) to the settings schema, and the pure picker `packages/protocol/src/autopilot-pool.ts`
(`poolMembers`, `chooseAccount`, `poolMemberKey`, `poolMemberAccount`, `spawnDefaultMember`) with its tests. Not
wired into `AutopilotService` or any UI yet. Pages: [autopilot](../pages/autopilot.md#account-pool-setting-and-picker-not-wired-yet).
