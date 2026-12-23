## [2026-12-23] build | Pause before sending: how long a tapped request waits

After a tap, 900 ms of quiet sent the request, which cut people off while they were thinking. Settings › Orchestrator ›
Listening › Pause before sending (`tapPauseMs`, 0.9 to 10 seconds, default 0.9) now sets that wait for a tap in oIDE and a
press from another app. A held key, the wake word (900 ms) and the 8 s limit on a tap with no speech did not change.

The row shows for local voice only, since a cloud provider decides when a turn ends. An utterance still ends at 28 s in
all, pauses included.

Pages: [voice-in](../pages/voice-in.md), [screen-settings](../pages/screen-settings.md),
[orchestrator](../pages/orchestrator.md), [telemetry](../pages/telemetry.md).
