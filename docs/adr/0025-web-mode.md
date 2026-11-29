# ADR 0025: Web mode: oIDE in a web browser, and a docker-compose setup

- Status: accepted
- Date: 2026-11-29
- Departs from: the build brief, which ships oIDE only as an Electron desktop app whose renderer
  reaches main only through the preload bridge, and has native dialogs for pickers and confirmations

## Context
People want to run oIDE on a server (a home lab, a cloud VM) and use it from any browser, started with
one `docker compose up`, behind a simple user and password.

## Decision
- **A plain-Node web server** (`apps/desktop/src/server`) runs the same domain services and IPC handlers
  as Electron main. That layer was already Electron-free (it runs in plain Node in `test/integration`);
  the server gives it a web `Platform` (`server/platform.ts`) instead of `electron-platform.ts`. No
  Electron, no Xvfb, no remote desktop.
- **Same contract, other transport.** `window.oide` in the browser is a web bridge
  (`renderer/src/lib/web/bridge.ts`): `invoke` is a POST to `/_oide/invoke` that goes through the same
  `IpcRouter.dispatch` (Zod input and output checks), events come on one Server-Sent Events stream
  (`/_oide/events`). The renderer bundle is the desktop one; it picks the web bridge only when the page
  carries the server's `<meta name="oide-web">` marker.
- **Dialogs move to the browser.** Main sends `web.dialog` and waits for `web.dialogAnswer` with that
  exact id (folder and file pickers over `web.browse`, "Trust this project?", and every confirmation of
  `security/confirm.ts`). No tab, a timeout or a closed dialog all mean Cancel. Answers are checked
  against what was asked (kind, count, existing folder or file, inside `OIDE_WEB_BROWSE_ROOT`).
- **Frames keep their CSPs.** `oide-artifact://` and `oide-ext://` pages are served under
  `/_frame/<key>/artifact/…` and `/_frame/<key>/ext/…` (a random per-run key other sites cannot guess) with the same no-network CSPs plus `sandbox allow-scripts`
  (opaque origin even as a top-level page) and `frame-ancestors 'self'`.
- **Authentication is in front, not inside.** docker-compose runs nginx with HTTP basic auth from
  `OIDE_WEB_USER` / `OIDE_WEB_PASSWORD` (`OIDE_WEB_AUTH=false` turns it off; with auth on and no password
  the proxy refuses to start). The Node server has no login; it adds a per-run session token (only in the
  app page, so other sites cannot call `/_oide/*`), an Origin and fetch-metadata check, a Host allow-list
  (loopback names by default on loopback, `OIDE_WEB_ALLOWED_HOSTS` otherwise; `X-Forwarded-Host` is never
  trusted), and body caps.
- **Claude Code stays the user's own.** The image installs `@anthropic-ai/claude-code` from npm,
  unmodified, when the user builds it (`INSTALL_CLAUDE_CLI`, default on; we publish no image). Sign-in is
  `claude` in an oIDE terminal (Anthropic's own flow); the credentials stay in the CLI's folder in the
  home volume, which oIDE never reads.
- **What web mode leaves out:** desktop notifications, the file manager (`shell.revealPath`,
  `app.openLogsFolder`), drag-and-drop of files from the user's computer (the browser has no server
  paths), grid thumbnails of designs, auto-update (rebuild the image), and telemetry and crash reports
  (no service is started, so nothing is asked or sent). Secrets use AES-256-GCM with a key file in the
  profile (`web-secrets.key`) instead of the OS keychain.

## Consequences
- One server is one profile: every browser tab is a window on it, as in the desktop app. Events go to
  every tab; a dialog shows in every tab and the first answer wins.
- In web mode the confirmations of `security/confirm.ts` and the "picked in the native dialog" rules
  (SEC-08, SEC-29, attachments, imports) are answered by renderer code, so they protect against
  mistakes, not against a compromised renderer (which they do on the desktop, where main draws the
  dialog). That is why docker-compose limits the pickers to `/workspace` by default, symlinks are
  resolved before the check, and the session token and CSPs keep other origins out of the renderer.
- Anyone who passes the proxy controls oIDE and can run commands in the container, as the desktop user
  can on their machine. Basic auth over plain HTTP sends the password with every request: the docs say to
  put HTTPS in front for anything beyond a trusted network.
- All artifact frames share the server's origin for CSP `'self'`, so one artifact's page could load
  another artifact's files by path (in the desktop app each artifact is its own origin). The frames have
  no network, no storage and an opaque origin either way.
- Absolute (root-relative) URLs inside an artifact or extension page resolve against the server root;
  oIDE's own `/__oide/picker.js` and `/__oide/react-runtime.js` are served there for that reason.
