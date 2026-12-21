## [2026-12-21] build | Voice setup in one step: one offer, both models in the background

Turning the orchestrator on is now the only voice setup step. With local voice and a model missing, one offer shows in
its panel and under the switch in Settings › Orchestrator ("Set up voice: speech recognition and speech, about 315 MB,
downloaded once. Typing works now."); Set up downloads the speech model and then the Kokoro voice in main
(`VoiceSetupService`, `main/voice/voice-setup.ts`) through their existing stores, with one combined progress line,
Cancel, Retry on failure, both engines prewarmed and "Voice is ready" at the end. A push-to-talk recording made during
the download is kept and sent once the model is in; a reply that could not be spoken while Kokoro downloaded is spoken
when it finishes unless a newer turn started. Settings shows each model as Downloaded (Remove) or Not downloaded ·
Download (size). New IPC `voiceSetup.*`, `voice.removeModel`, `voiceOut.removeModel`, `voice.event { waiting }`;
telemetry `voice_model_download` / `voice_out_model_download` gain `source`.

Pages: [voice in](../pages/voice-in.md#setting-up-voice), [voice out](../pages/voice-out.md),
[telemetry](../pages/telemetry.md).
