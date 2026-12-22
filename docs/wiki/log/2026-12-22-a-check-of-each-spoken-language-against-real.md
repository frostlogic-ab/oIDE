## [2026-12-22] build | A check of each spoken language against real recordings, and a token limit per language

The speech engine stops after 6 tokens per second of audio by default, which can cut a transcript short in some
languages. `apps/desktop/src/main/voice/languages.eval.test.ts` decodes recordings of people, kept outside the
repository, at that limit and at 20, and says per recording and per language whether the default was cut short. An
offered language can now carry its own limit (`maxTokensPerSecond` in `STT_LANGUAGES`), sent with each `transcribe`
request. No recordings were supplied yet: only English was tried, on the two synthetic fixtures (not cut), so no limit
is set. Updated [voice-in](../pages/voice-in.md).
