## [2026-12-21] build | Voice setup makes a short piece of audio before it says ready

In 1.10.0 voice setup said "Voice is ready" on a voice that loaded but could not speak, and `VoiceOutService.prewarm`
only logs a failed load, so setup never heard of either. Setup now asks `VoiceOutService.check()` after the prewarm: it
synthesizes one short word with the picked voice and speed, plays nothing, sends no event and tracks no line, and does
nothing with no voice picked. When it fails, the setup line says "Voice is downloaded, but it could not speak on this
computer. Typing to the orchestrator still works." with Retry (no new download); the engine's reason goes to the log only.
Pages: [voice-in](../pages/voice-in.md#setting-up-voice), [voice-out](../pages/voice-out.md).
