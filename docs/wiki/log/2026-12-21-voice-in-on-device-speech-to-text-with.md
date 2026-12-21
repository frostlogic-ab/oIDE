## [2026-12-21] build | Voice in: on-device speech-to-text with push-to-talk and an optional wake word

The person can talk to the orchestrator with nothing leaving the computer ([ADR 0060](../../adr/0060-on-device-speech-to-text-for-the-orchestrator.md)).
The renderer's microphone module gives one 16 kHz stream; main finds the speech in it (an energy voice activity
detector), shows partial transcripts and sends each utterance's text once with `orchestrator.send(text, 'voice')`.
Whisper (tiny, base or small, downloaded on first use from a pinned revision and checked by SHA-256) runs through
`sherpa-onnx-node` in its own utility process. Push-to-talk is Ctrl+Space (held: record; tapped: until a pause; Esc
cancels; a global shortcut while no oIDE window has focus); the wake word "Hey oIDE" is off by default. The media
permission is granted to the app page for audio only; macOS builds get the microphone usage string and entitlement.
New page [voice-in](../pages/voice-in.md) (with the manual microphone checklist); updated
[orchestrator](../pages/orchestrator.md), [telemetry](../pages/telemetry.md) (`voice_utterance`,
`voice_model_download`) and [packaging](../pages/packaging.md).
