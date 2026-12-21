## [2026-12-21] build | Local speech works in Electron: Kokoro returns a copied audio buffer

With local voice, every line the orchestrator spoke failed with "The voice could not speak: TTS settlement failed".
`sherpa-onnx-node` returns its samples in an external buffer by default, and Electron's V8 memory cage (since
version 21) forbids those; loading the voice worked, only making audio failed, and plain Node (the unit tests) did
not show it. `main/voice/kokoro.ts` now passes `enableExternalBuffer: false` to `generateAsync`, and the request type
requires that literal, so leaving it out fails the typecheck.
Page: [voice-out](../pages/voice-out.md).
