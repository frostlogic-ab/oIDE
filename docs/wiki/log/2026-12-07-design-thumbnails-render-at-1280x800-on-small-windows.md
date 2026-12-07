## [2026-12-07] build | Design thumbnails render at 1280x800 on small Windows screens

`snapshotArtifactPage` (the hidden window behind design card thumbnails) asked for a 1280x800 window,
but Windows shrinks a new window to fit the display (`enableLargerThanScreen` is macOS only), so on a
1024x768 or 1366x768 screen designs were rendered at the wrong page size. The window now asks for a
1280x800 content size and is resized to it right after creation, which is not clamped: the same fix the
page capture window got. See [artifacts](../pages/artifacts.md).
