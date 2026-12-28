## [2026-12-28] build | The orchestrator opens no save dialog in the background

Native pickers were refused in background mode, but `artifacts.export` and `artifacts.exportVideo` still opened their save or
folder dialog over what the person was doing. Now an export that asks where to save (`exportOpensDialog`) is refused there
before anything runs (`EXPORT_BACKGROUND_REFUSAL`), and the orchestrator is told what to do instead: the person exports it in
the window, or it says what they need to choose and runs it in drive mode. Drive mode, the clipboard, a PNG or PDF a browser
downloads, and the `window-taken` answer are unchanged. Page:
[orchestrator](../pages/orchestrator.md#drive-or-background).
