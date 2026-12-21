## [2026-12-21] build | Whisper decodes every utterance in English instead of guessing the language

Whisper was loaded with an empty language, so it guessed the language again on every decode (about every 0.8 s while
the person speaks, and for the final text), and noisy English came out as fluent text in another language. The language
is now a parameter of each `transcribe` request, set on that utterance's stream with no second model load, and
`VoiceInService` passes `en` for partials, final text and wake word checks. The speech helper decodes a request with no
code Whisper knows in English, since the engine answers an unknown code with empty text and no error. Updated
[voice-in](../pages/voice-in.md).
