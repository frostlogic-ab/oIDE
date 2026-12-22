## [2026-12-21] build | Every release speaks with the real Kokoro voice in Electron first

Release 1.10.0 shipped a voice that could not speak: the only test with the real engine was skipped without a model
folder and ran in plain Node, where the bug does not appear. New `apps/desktop/e2e/voice-engine.spec.ts` starts the
built `tts-worker.js` in an Electron `utilityProcess` and checks that a line comes back as 24 kHz samples that are not
silent (skipped without `OIDE_TTS_MODEL_DIR`). `tools/voice-check/run.mjs` downloads the pinned model with the app's own
`TtsModelStore`, checks every file against `KOKORO_MODEL`, runs the spec, and fails on a wrong checksum, a failed spec
and a skipped spec. `release.yml` runs it in each build job (Windows, macOS, Linux) between "Build app" and "Package".
With `enableExternalBuffer: false` taken out of `kokoro.ts`, the spec fails with "TTS settlement failed", as 1.10.0 did.

Pages: [release-pipeline](../pages/release-pipeline.md), [testing](../pages/testing.md),
[voice-out](../pages/voice-out.md).
