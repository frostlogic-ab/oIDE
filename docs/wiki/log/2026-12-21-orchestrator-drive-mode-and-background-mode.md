## [2026-12-21] build | Orchestrator drive mode and background mode

The orchestrator now works in drive mode (it takes the window where the person would act before each `oide_invoke` or
`ui_open`, rests at the drive speed, and pulses what changed) or in the background (the window never moves). The mode
of a call is its own `mode`, else the request's (`set_presentation`), else Settings › Orchestrator's default. The
person's own click, key or scroll pauses a drive: the orchestrator is told at once and its next change is refused until
they answer or press Go on; Stop or Esc twice ends it. In drive mode the native pickers it cannot answer are opened for
the person after a countdown. See [orchestrator](../pages/orchestrator.md#drive-or-background) and
[telemetry](../pages/telemetry.md) (`orchestrator_drive`, `orchestrator_invoke`'s `mode`).
