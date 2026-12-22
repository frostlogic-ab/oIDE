## [2026-12-21] build | Spoken language for the orchestrator, English by default

People who speak another language can choose it in Settings › Orchestrator › Listening › Spoken language
(`orchestrator.sttLanguage`, default `en`, local voice only). The offered languages are one list, `STT_LANGUAGES`
(`packages/protocol/src/stt-languages.ts`): all of multilingual Whisper's except Russian, and no automatic choice,
because guessing is what made the language switch (decided 2026-12-22). An utterance keeps the language it started
with; the wake word is always checked in English, and "Hey oIDE, …" in one breath is decoded again in the chosen
language before it is sent. The real Whisper small engine reported every offered code back. Updated
[voice-in](../pages/voice-in.md), [screen-settings](../pages/screen-settings.md),
[orchestrator](../pages/orchestrator.md) and [telemetry](../pages/telemetry.md).
