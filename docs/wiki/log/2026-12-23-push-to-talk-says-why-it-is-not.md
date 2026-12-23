## [2026-12-23] build | Push to talk says why it is not listening and logs each press

A press that did not start left nothing on screen and nothing in `main.log`, so a report could not be explained.

- The pill shows "Opening the microphone…" from the press until it listens, and one line for each reason it does not
  (`VOICE_PRESS_LINES`); it also shows over a model download now.
- Every press has one typed outcome, reported with the new `voice.pressed`: one `[voice]` info line and one
  `voice_press` event, enums only. A press in another app that fails shows a desktop notification, also while
  notifications are paused; the global shortcut with no window open is found and logged in main.
- `voice.event`'s `error` and `final` name their session, so what comes after the key was let go is shown (a failed
  transcription, "Nothing was heard.") and another window's is not. Main now sends an empty `final` for a push or a tap
  with no speech in it.

Pages: [voice-in](../pages/voice-in.md), [telemetry](../pages/telemetry.md).
