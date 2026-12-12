## [2026-12-12] build | Voices for video export: Kokoro catalogue, speak helper, voice samples

The voice-over of an exported video comes from Kokoro-82M (Apache-2.0 weights, checked on Hugging Face today) through
`kokoro-js` 1.2.1, on the user's CPU. New: `VIDEO_VOICES` (ten English voices, US/UK, female/male) and friends in
`@oide/protocol`; `apps/desktop/resources/video/speak.mjs`, the helper oIDE ships and copies to the video agent but
never runs (one WAV per scene line plus `timings.json`); `pnpm voice-samples`, which renders the ten bundled Ogg Opus
samples (108 KB) the export dialog will play; a Kokoro credit in the third-party notices. A test fails if oIDE's own
code ever imports the model. See [video-voices](../pages/video-voices.md) and [packaging](../pages/packaging.md).
