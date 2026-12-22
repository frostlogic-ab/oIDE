## [2026-12-22] build | Extensions show their status, progress and errors

Work an extension did in the background was invisible: an outcome after a command's 15 seconds went to a log.
Host code now reports it with `ctx.status.set` / `clear` (API 1.1.0). Main keeps the latest status per extension
and project in memory, checks it, and runs only the actions it offers, with the project's path from its own list.

It shows in Settings › Extensions, as an icon in the Projects sidebar, and as one toast when it turns to an error.
Host code that failed for good is now such an error with Restart; the old toast said it stayed off until oIDE
restarts. Telemetry: `builtin_extension_status` (built-in id, state, scope), when the state changes.

Pages: [extensions](../pages/extensions.md), [telemetry](../pages/telemetry.md),
[screen-settings](../pages/screen-settings.md), [screen-wall](../pages/screen-wall.md),
[reliability](../pages/reliability.md).
