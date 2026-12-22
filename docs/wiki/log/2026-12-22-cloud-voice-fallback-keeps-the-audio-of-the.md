## [2026-12-22] build | Cloud voice fallback keeps the audio of the model check

`toLocal()` in `main/voice/voice-in.ts` cleared the cloud link, then waited for the speech model check, and only then
took the audio the provider never got. A microphone chunk that arrived in between was overwritten, or ended the request
without its start (and, for a push or a tap, with "No speech engine for this session."). Such audio is now held
(`Session.held`) and fed to the session after the audio handed back; letting go of the key during the check waits for it
too, and a cancel during it sends nothing. Tests hold `isInstalled()` open in `voice-in.test.ts`.
See [realtime-voice](../pages/realtime-voice.md).
