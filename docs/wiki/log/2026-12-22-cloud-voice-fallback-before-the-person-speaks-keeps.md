## [2026-12-22] build | Cloud voice fallback before the person speaks keeps listening

With a cloud voice that turned out not to be available, a request after a bare "Hey oIDE" (or a tap) was dropped when
the fallback came before the person spoke. The provider gets every chunk, quiet included, and `toLocal()` in
`voice-in.ts` took any audio handed back for speech: the next chunk then looked like the pause at the end of a request,
and the session went back to spotting or closed. It now keeps what the voice activity detector found. That is enough for
audio handed over at open too: `awaitRequest()` hands some over only when speech was already heard. Tests with a stand-in
provider cover a fallback before the request, with nothing said, in the middle of the request and after its pause, for
a wake and a tapped session. No new telemetry: `orchestrator_realtime_fallback` already counts each fallback
([realtime voice](../pages/realtime-voice.md)).
