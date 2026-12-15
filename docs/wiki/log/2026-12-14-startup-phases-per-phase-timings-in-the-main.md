## [2026-12-14] build | Startup phases: per-phase timings in the main log and app_started

oIDE felt slow to start and nothing measured why. `StartupTimer` (`reliability/startup-timing.ts`) now marks
each start-up phase in `main/index.ts` and in the startup block of `services/core.ts` (cleanup queue, the
per-project worktree prune/orphans loop, agent restore, …), and one `startup phases` line (names and ms only)
goes to the main log when the first window has loaded. `app_started` gains `services_ms` and `window_ms`.
Pages: [reliability](../pages/reliability.md) (Startup phases), [telemetry](../pages/telemetry.md).
