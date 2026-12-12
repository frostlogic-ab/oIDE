## [2026-12-12] build | Export video dialog, voice picker and take toasts

A design's More actions › Export now ends with **Export video…** (desktop only). Its dialog takes the goal, length,
format and an optional voice-over; the voice picker plays the bundled Kokoro samples one at a time and remembers the
last voice and pace. Make video names unsaved edits first, then sends `artifacts.exportVideo` and toasts with Open
to the agent on the Wall. Take and failure toasts are raised app-wide from agent summaries. The app CSP gains an
explicit `media-src 'self'`. The hint gives the real voice model download, about 90 MB (the `q8` weights), not the
300 MB the card guessed.

Pages: [screen-artifacts](../pages/screen-artifacts.md), [video-export](../pages/video-export.md).
