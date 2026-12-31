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

## Amendment (2026-12-08): a design's Export › PNG / PDF renders in a headless Chromium on the server

A design's Export ([artifacts](../wiki/pages/artifacts.md) › Export) renders the page in a hidden window,
which the plain-Node server did not have. The browser cannot help either: the preview frame is sandboxed
with an opaque origin, so the app page cannot read its pixels, and having the design redraw its own DOM
into a canvas (SVG `foreignObject`) loses canvases, video, cross-origin images and some fonts, needs CORS
on frame files, and cannot make a PDF. So web mode gains an optional renderer: a **headless Chromium on
the server**, the same engine as the desktop's hidden window.

- **The operator's own Chromium; oIDE bundles none and adds no npm dependency.** `OIDE_WEB_CHROMIUM` (an
  absolute path, or `off`), else the first usual install path that exists (`server/chromium.ts`
  `findChromium`; no PATH lookup). The Docker image installs Debian's `chromium` (build arg
  `INSTALL_CHROMIUM`, default on, about 300 MB). Without one, Export stays hidden as before. Still no
  Electron and no Xvfb.
- **A fresh browser per export, driven over a pipe.** `--headless --remote-debugging-pipe` (never a
  debugging port another local process could reach), a new temporary profile deleted afterwards, an
  allow-listed environment, downloads and permission prompts denied. A small DevTools-protocol client
  over fds 3 and 4 (`CdpPipe`). One export at a time; 30 seconds overall
  (since 2026-12-11: 60 seconds for Chromium to start, then 30 for the design).
- **The design never touches the network.** The page opens on `https://design.oide.invalid/<page>`;
  every request to that origin is answered in-process with what `oide-artifact://<id>/…` answers
  (`resolveArtifactRequest`) and the artifact's own CSP (`cspFor(id)`, `sandbox allow-scripts`), so
  root-relative URLs resolve inside the design, as on the desktop. Every other request fails
  (`design-render.ts` `routeRequest`), except subresources from `https://<host>` for hosts the user
  allowed that artifact ([ADR 0032](0032-artifact-previews-ask-before-loading-from-a-site.md)). As a backstop for what
  the protocol does not see (WebSocket, WebRTC), all connections, loopback included (`<-loopback>`), go
  to a proxy that does not exist, bypassed only for those hosts; WebRTC may use only the proxy. A design
  cannot reach the server's own ports or its network.
- **A download, not a file on the server.** With no save dialog, `artifacts.export` answers
  `{ status: 'download', name, mime, data }` (base64, at most `ARTIFACT_EXPORT_LIMITS.downloadBytes`)
  for PNG, full-page PNG and PDF; the browser saves it (`downloadExport`). Copy as image and Save files
  to a folder stay desktop-only. The app page's marker says whether the server renders
  (`data-export="1"`), and the More actions menu shows *Download PNG / full page PNG / PDF* only then.

### Consequences
- **Sandbox.** Chromium's own sandbox needs user namespaces, which Docker's default seccomp profile
  refuses, so the image sets `OIDE_WEB_CHROMIUM_SANDBOX=off` (`--no-sandbox`). A design page that broke
  out of Chromium's renderer would then run as the container's `node` user, the same user that anyone
  past the proxy can already run commands as (see above); it still has no network beyond the hosts the
  user allowed. Outside Docker the sandbox stays on. Run the container with a seccomp profile that
  allows user namespaces and set it to `on` to keep it.
- The image grows by Chromium and its fonts. Build with `INSTALL_CHROMIUM=false` to leave it out.
- The same renderer could later give web mode grid thumbnails and `artifact_capture`; this amendment
  does not turn them on.

## Amendment (2026-12-27): the orchestrator runs on the server

[ADR 0059](0059-an-orchestrator-agent-the-person-talks-to.md)'s orchestrator is no longer desktop only (its amendment of the
same day). There is **one orchestrator per server**, shared by every tab, as the profile is. Its `oide_invoke` runs commands
through the server's own router, the one the tabs use, as `ORCHESTRATOR_SENDER`.

### Consequences
- **Anyone who passes the proxy can use it**, read its whole conversation, answer its countdowns and turn on Bypass all
  permissions, with which it merges, pushes and deletes without asking. They could already do all of that by hand.
- Its countdowns are answered by renderer code, like the other confirmations here: they guard against mistakes, not against
  a compromised renderer.
- It uses the plan of the CLI signed in on the server, for everyone who types to it.
- It speaks and listens there too (ADR 0061 and ADR 0060, amendments of the same day). Drive mode moves one tab, the one the person asked in, for the length of a drive; only
  that tab shows the banner and can pause, resume or stop it from there.

## Amendment (2026-12-31): the server's Chromium opens web pages for a research

A research agent's `web_capture` (ADR 0062, amendment of the same day) runs in the Chromium of the 2026-12-08 amendment, **only while its
sandbox is on**. A design's Export keeps its dead proxy and still renders with the sandbox off: its page is the project's own and has no
network. A page of the open web has neither excuse.

### Consequences
- The Docker image keeps `OIDE_WEB_CHROMIUM_SANDBOX=off`, so research agents there have no browser until the operator allows user
  namespaces and sets it to `on` (guide, Run on a server). Not made the default: it needs a seccomp profile of its own, which loosens Docker's for
  everything in the container, the agents' commands included.
- The server makes outgoing HTTPS connections to whatever public site a research opens, through the research proxy.
- `capture_page` and `artifact_capture` stay desktop only.
