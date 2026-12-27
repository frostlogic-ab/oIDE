## [2026-12-27] build | Web mode listens through the browser's microphone

Push to talk, tap to talk, the wake word and voice setup now work in web mode ([voice in › Web mode](../pages/voice-in.md#web-mode),
ADR 0060 amendment 2026-12-27). The browser records, Whisper runs on the server. A session's commands go out one at a time,
so the audio stays in order; a dropped or slow connection, or a closed tab, ends the session and sends nothing. The wake
word listens only in the tab used last. The microphone needs HTTPS or localhost, and every text says where the audio goes.
Found on the way: a tab that is closed gets its `blur` after `pagehide`, which counted as letting go of the key and sent what
had been said so far.
