## [2026-12-08] build | Preview sizes: Custom, Landscape, shortcuts, kept across restarts, Size in Compare

A design's Preview **Size** gains **Custom** (a width, "1440", or width × height, "375×667") and a
**Landscape** toggle (the page laid out at the device's height), with shortcuts 0-4 and Shift+R. The
choice is kept per artifact across restarts like the Canvas layout (`previewSizeStore.ts`,
localStorage), no longer in memory only (`feedbackStore.ts` drops `size`). A custom-width Canvas frame
opened in Preview keeps its width (Custom) instead of falling back to Fit. Compare › Visual shows the
same Size switch in its toolbar and remembers Side by side / Overlay. `artifact_preview_size` gains
`custom`, `landscape`, `where` and `via`. Pages: [screen-artifacts](../pages/screen-artifacts.md),
[telemetry](../pages/telemetry.md).
