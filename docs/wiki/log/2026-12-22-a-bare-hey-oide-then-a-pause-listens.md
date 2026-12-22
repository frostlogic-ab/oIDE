## [2026-12-22] build | A bare "Hey oIDE" then a pause listens for the request

"Hey oIDE", a pause, then the request was ignored whenever the wake word was matched before the 900 ms pause had
passed: the utterance ended with no words and the session went back to waiting for the wake word. `VoiceInService`
now listens up to 8 s for the request there too (`awaitRequest`), locally or streaming to a cloud voice, and keeps
speech that starts while the wake word is still being transcribed. With another spoken language, a transcript with no
recognizable wake word is checked in English before it is sent. Updated: [voice in](../pages/voice-in.md). No
telemetry change: a bare wake word is not an utterance, so it no longer counts as an `empty` one.
