## [2026-12-27] build | Web mode knows which browser tabs are connected and which one was used last

The orchestrator needs a window to show its countdowns and to drive, and the web server had none (`ctx.getWindow()` is
always null there, `ctx.emitActive` was not set). Now:

- Each page load has a random tab id, sent with the event stream and, on focus and input, with `POST /_oide/tab`. It is a
  route of the web server, not an IPC command: only a browser tab has something to report. The server knows the connected
  tab used last; the next most recent takes over when it disconnects.
- `ctx.emitActive` on the server reaches only that tab. `MainContext.hasWindow()` is answered by the desktop from its
  windows and by the server from its tabs; `ConfirmationService` and `showWindow` use it.
- A countdown checks again when it runs out, on the desktop too: with no window and no voice session left it ends
  `denied-no-ui`, not `allowed`.

The orchestrator itself is still unavailable in web mode. Pages: [web-mode](../pages/web-mode.md),
[orchestrator](../pages/orchestrator.md), [desktop-shell](../pages/desktop-shell.md).
