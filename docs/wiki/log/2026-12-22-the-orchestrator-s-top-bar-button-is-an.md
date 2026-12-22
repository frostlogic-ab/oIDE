## [2026-12-22] build | The orchestrator's top bar button is an animated circle

The labelled pill read as one more header control. The button is now a round 30 px one with no visible text that holds
`OrchestratorOrb`: three thin rings in the accent colour that turn in 3D, open into one circle that grows with the
microphone level while listening, twist faster while thinking and ripple outward while speaking. The driving and paused
rings and the amber and red badges stay. When each look applies (`orchestratorLook`) did not change.

It moves only by CSS keyframes on `transform` and `opacity` (`--animate-orch-*`; `orch-wave` is gone), all `motion-safe`:
with reduced motion each look keeps its own still shape. `pnpm dev:web` shows the voice looks with
`?orchestrator=idle&voice=listening|speaking&level=0.6`. No new telemetry: `orchestrator_panel` already counts opening the
panel and holding to talk.

Pages: [orchestrator](../pages/orchestrator.md#the-top-bar-button),
[desktop-shell](../pages/desktop-shell.md#screens-and-the-frame), [voice-in](../pages/voice-in.md).
