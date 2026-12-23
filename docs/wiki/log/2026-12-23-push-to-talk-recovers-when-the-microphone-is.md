## [2026-12-23] build | Push to talk recovers when the microphone is slow, hangs or goes away

Push to talk waited for the microphone with no time limit and no message, could leave it open after a quick release, and
kept using a stream whose device was gone.

- A microphone that does not open within 8 s is given up on with a message; a stream that comes later is closed, and the
  next press asks again.
- A session that ends while the microphone opens leaves none open. Letting go of a held key too early says so; Esc says
  nothing; a tap keeps waiting.
- `MicrophoneStream.onEnded` reports a device that went away: the session ends with a message, what was heard is dropped,
  and the next press opens a new stream. With the wake word on it reopens once, at most once a minute.
- A suspended `AudioContext` is resumed.
- The pill shows an error in full instead of cutting it at one line: the end says what to do.

No telemetry change: `voice_utterance` counts utterances in main, and these presses never reach one.

Page: [voice-in](../pages/voice-in.md).
