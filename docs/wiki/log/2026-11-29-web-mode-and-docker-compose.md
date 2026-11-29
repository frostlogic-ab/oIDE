## [2026-11-29] build | Web mode and docker-compose

oIDE now also runs in a web browser. A plain-Node web server (`apps/desktop/src/server`) runs the same
Electron-free domain services and IPC contract as main and serves the desktop renderer; the browser's
`window.oide` posts commands to `/_oide/invoke` and reads events from one SSE stream. Native dialogs
(pickers, trust, security confirmations) become browser dialogs answered by id (`web.dialog` /
`web.dialogAnswer`, `web.browse`). `docker-compose.yml` runs it behind nginx with HTTP basic auth from
`OIDE_WEB_USER` / `OIDE_WEB_PASSWORD`; `OIDE_WEB_AUTH=false` turns auth off. Decision:
[ADR 0024](../../adr/0024-web-mode.md). Pages: [web-mode](../pages/web-mode.md) (new),
[telemetry](../pages/telemetry.md) (web mode sends nothing).
