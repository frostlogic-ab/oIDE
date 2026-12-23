## [2026-12-23] build | The wake word starts listening at launch

With the wake word on, "Hey oIDE" could stay off after a start until a voice setting changed: when settings loaded
before `voice.status` answered, nothing opened the wake session afterwards. `VoiceInController.connect()` now calls
`syncWake()` once that answer has set the model, unless the controller was stopped while it waited. Found by reading the
code and covered by unit tests; not reproduced in the running app.

Telemetry: nothing new (the wake word is not a press, and its setting is already counted).

Pages: [voice-in](../pages/voice-in.md).
