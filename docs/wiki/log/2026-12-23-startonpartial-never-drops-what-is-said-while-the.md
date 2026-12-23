## [2026-12-23] build | startOnPartial never drops what is said while the early check is decoded

With "start working before I finish talking" on, a request could lose its end: "Open the board." and a short quiet started the early
check, "and create a card" and another short quiet came while it was decoded, and then the older text was sent and all the audio cleared.

`VoiceInService.partial` now sends early only when no speech started since the audio it decoded was taken (`Session.speechStarts`, counted
from the voice activity detector, so quiet does not count). Otherwise the text is only shown as a partial, and the next short quiet, the pause
or the key let go decodes the whole utterance.

No new telemetry: `track` already says whether a request was sent early.

Pages: [voice in](../pages/voice-in.md).
