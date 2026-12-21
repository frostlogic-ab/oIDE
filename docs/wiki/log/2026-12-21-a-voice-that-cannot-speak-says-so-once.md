## [2026-12-21] build | A voice that cannot speak says so once in plain words

A line that could not be spoken showed the engine's own text ("TTS settlement failed") and came back for every line (10
times in 8 minutes in one log). `VoiceOutService` now sends one fixed message that says replies are still in the
orchestrator's panel, for the first failed line only; it is sent again only when a line fails after one that was
synthesized to its end. Every failed line is still logged with the engine's reason and tracked as `voice_out_line`
`failed`, so telemetry is unchanged.
Page: [voice-out](../pages/voice-out.md).
