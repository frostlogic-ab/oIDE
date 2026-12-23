## [2026-12-23] build | Push to talk during transcription starts a new request

A tapped request stays open in the window until main has transcribed and sent it. A press in that time only ended the
old session, so what the person said next was not heard; after five idle minutes, when the engine loads its model
again, that could last seconds. Every press from another app is a tap, so the global shortcut had it too.

`VoiceInController` now remembers main's `transcribing` state for its session: a press or a global toggle then closes
that session without `cancel` and opens a new one. Main needed no change: `finish()` holds its own audio and sends the
earlier request once, also after its session was replaced; a test now covers it. Late events of the earlier session
are ignored, also before `voice.open` has answered, so the pill's state for a new session is set when that answer
comes. The cloud voice is unchanged: it reports no `transcribing` state.

Found by reading the code and covered by tests; not tried by hand with a real microphone. No telemetry change: each
request already sends its own voice event with its outcome.

Pages: [voice-in](../pages/voice-in.md).
