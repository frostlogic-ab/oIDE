## [2026-12-27] build | The orchestrator drives one browser tab in web mode

- The drive banner shows in the browser, with the person's own input pausing the drive, Go on, Stop and Esc twice.
- One tab is held per drive (`DriveWindow` in `main/services/drive-window.ts`, on `ctx.activeTab`): only it routes, shows the
  banner and pulses, and `orchestrator.drive` from any other tab is ignored. Desktop windows behave as before.
- The driven tab disconnecting ends the drive. The rest of the request runs in the background rather than taking over
  somebody else's tab; after a pause it stays refused until the person's next request.
- Found on the way: tabs report input at most every 5 seconds, so with two people at work the drive could go to the tab of
  the one who had not asked. Sending the orchestrator words now counts as using that tab.
- Input in the server's folder, file and confirmation dialogs does not pause a drive: they stand in for native windows.

Checked in Chromium against the built server with the fake CLI: two tabs, pause, Go on, Esc twice, a folder picker, the
driven tab closed, background. Pages: [orchestrator](../pages/orchestrator.md), [web-mode](../pages/web-mode.md).
