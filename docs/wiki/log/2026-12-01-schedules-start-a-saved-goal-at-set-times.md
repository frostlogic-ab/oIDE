## [2026-12-01] build | Schedules: start a saved goal at set times

Built Schedules ([ADR 0039, amendment](../../adr/0039-autopilot-dispatch.md#amendment-2026-12-01-schedules-unattended-starts-by-time)):
a saved Spawn plus a time rule (daily, chosen weekdays, every N hours; local time) that main's
`ScheduleService` starts while oIDE is open. One timer for the soonest due schedule (at most a minute);
missed times (oIDE closed, asleep, the clock jumped) are recorded as "Missed" and never caught up; one live
run per schedule; the governor's account lines moved out of `AutopilotService` into a shared
`AccountGovernor` (`services/governor.ts`) and a held run is skipped 30 minutes after its time. The next
time is written before the spawn, so nothing starts twice. Stored in a `schedules` table (migration 6),
never in a repository; trusted projects only; never Bypass; `AgentSpec.schedule` is main-only and such an
agent cannot start agents. IPC `schedules.*`; UI: Spawn › Save as schedule…, Settings › Agents ›
Schedules, "Started by schedule" on the tile and in Focus, a native dialog the first time one is switched
on. Telemetry `schedule_saved`, `schedule_run`.

Pages: new [schedules](../pages/schedules.md); updated [autopilot](../pages/autopilot.md),
[screen-spawn](../pages/screen-spawn.md), [screen-settings](../pages/screen-settings.md),
[storage](../pages/storage.md), [security](../pages/security.md), [telemetry](../pages/telemetry.md), the
index; docs site `guide/using-oide.md`.
