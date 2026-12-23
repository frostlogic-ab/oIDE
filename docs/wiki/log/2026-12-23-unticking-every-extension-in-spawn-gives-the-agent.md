## [2026-12-23] build | Unticking every extension in Spawn gives the agent none

Spawn sent only the ticked ids, and an empty `extensions` means every extension on for the project, so an agent spawned
with every box unticked got them all. `buildSpec` now adds `extensionsOnly: true` when extensions were offered and none is
ticked. With none offered, or the list not known, the spec is as before. Save as schedule keeps the field
(`ScheduleSpec`); schedules saved earlier run as they did.

`AgentsService.spawn` accepts `extensionsOnly` from the window's Spawn, a schedule and Autopilot, and still refuses it on
every other path. It can only narrow what an agent gets. No telemetry change: `agent_spawned` already counts the
extensions picked.

Pages: [screen-spawn](../pages/screen-spawn.md), [schedules](../pages/schedules.md), [protocol](../pages/protocol.md),
[security](../pages/security.md).
