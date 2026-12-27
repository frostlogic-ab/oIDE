## [2026-12-27] build | The orchestrator drives one browser tab in web mode

- The drive banner shows in the browser, with the person's own input pausing the drive, Go on, Stop and Esc twice.
- One tab is held per drive (`DriveWindow` in `main/services/drive-window.ts`, on `ctx.activeTab`): only it routes, shows the
  banner and pulses, and `orchestrator.drive` from any other tab is ignored. Desktop windows behave as before.
- The driven tab disconnecting ends the drive. The rest of the request runs in the background rather than taking over
  somebody else's tab; after a pause it stays refused until the person's next request.
- The driven tab is the one the request was asked in, not the one used last when the model first drives: with two people
  at work, the other one's click meanwhile would have moved their tab instead.
- Input in the server's folder, file and confirmation dialogs does not pause a drive: they stand in for native windows.

Checked in Chromium against the built server with the fake CLI: two tabs, pause, Go on, Esc twice, a folder picker, the
driven tab closed, background. Pages: [orchestrator](../pages/orchestrator.md), [web-mode](../pages/web-mode.md).
