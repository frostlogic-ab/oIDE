## [2026-12-14] decision | Autopilot keeps a running slot free for work in the gate

Finishing work waited behind starting work: a builder's submit freed its slot, Autopilot started the next card in it,
and minutes later the gate's reviewer or the builder's fix waited for a builder in a long turn to stop. Autopilot now
has its own line `gate_reserve` (ADR 0039 amendment 2026-12-14): while the reviewer is on and Max running is 3 or more,
it keeps `min(agents.autopilot.gateReserve, n)` running slots free, `n` being the idle builders whose gate is checking
(not waiting for a machine retry or for a person to accept the checks list). The setting is 0 to 4, default 1, local
only (Settings › Agents › Autopilot › Keep running slots free for work being verified). The fixer of a failing main
starts past it; the batch planner does not count held cards as about to start. Max running is never exceeded.

Pages: [autopilot](../pages/autopilot.md), [screen-settings](../pages/screen-settings.md),
[telemetry](../pages/telemetry.md) (`autopilot_start.reason` gains `gate_reserve`; setting key
`agents.autopilot.gateReserve`), [verification](../pages/verification.md).
