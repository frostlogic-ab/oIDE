# Web mode (oIDE in a web browser, Docker)

oIDE can run on a server and be used from a web browser. Decision: [ADR 0025](../../adr/0025-web-mode.md).
Related: [desktop-shell](desktop-shell.md) (the preload bridge this replaces), [architecture](architecture.md),
[security](security.md), [protocol](protocol.md), [telemetry](telemetry.md).

## Quick start (docker-compose)

```sh
cp .env.example .env            # set OIDE_WEB_PASSWORD, or OIDE_WEB_AUTH=false
docker compose up -d --build
# open http://localhost:8080 and sign in with OIDE_WEB_USER / OIDE_WEB_PASSWORD
```

Needs Docker Compose 2.17 or later (`depends_on.restart`). Then open a terminal in oIDE and run `claude` once to sign in to Claude Code (Anthropic's own flow), and
set your git identity (`git config --global user.name …`, `user.email …`). Clone or create projects
under `/workspace`.

| Service | Image | What it does |
| --- | --- | --- |
| `web` | `docker/nginx/Dockerfile` (nginx alpine + openssl) | The only published port (8080). HTTP basic auth, reverse proxy to `oide`, no buffering on the event stream. |
| `oide` | `docker/Dockerfile` (Node 24 slim + git, ripgrep, the Claude Code CLI) | The oIDE web server on 8317, inside the compose network only. Runs as `node` (uid 1000). |

Volumes: `oide-home` (`/home/node`: Claude Code sign-in, git and ssh config, oIDE's profile in
`~/.oide-web`, the speech and voice models included: `~/.oide-web/voice`) and `oide-workspace` (`/workspace`, your projects).

The build stage ends with `node tools/watcher-check/run.mjs /app/apps/desktop/out/server/watch-worker.js`: it starts the image's own
[file watcher process](reliability.md#the-file-watcher-process), watches a temporary folder and writes a file. An image where
`@parcel/watcher` does not load, or reports no change, does not build. The runtime stage is the same Debian (bookworm), so what loads in
the build stage loads there. Without Docker, run it on `apps/desktop/out/server/watch-worker.js` after `build:web`.

### Settings (`.env` next to `docker-compose.yml`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `OIDE_WEB_AUTH` | `true` | HTTP basic auth on or off (`false`, `0`, `no`, `off`). Off: anyone who reaches the port controls oIDE. |
| `OIDE_WEB_USER` | `oide` | Basic auth user name (no `:`). |
| `OIDE_WEB_PASSWORD` | (empty) | Basic auth password (single-quote it in `.env` if it contains `$`; `docker inspect` shows it in the `web` container). Required while auth is on: `web` exits with a message when it is empty. Hashed (SHA-512 crypt) into a file only nginx reads. |
| `OIDE_WEB_BIND` / `OIDE_WEB_PORT` | `0.0.0.0` / `8080` | Where the host publishes `web`. Use `127.0.0.1` to keep it local. |
| `OIDE_WEB_ALLOWED_HOSTS` | (empty) | Comma-separated `host[:port]` the browser may use; others get 421. With auth off and this empty, only `localhost`, `127.0.0.1` and `[::1]` are accepted (DNS rebinding); set it to reach oIDE from another machine without auth. |
| `OIDE_WEB_BROWSE_ROOT` | `/workspace` | Folder the server-side pickers may not leave (symlinks resolved). `/` opens the whole container, including the home folder with the Claude Code sign-in. |
| `OIDE_INSTALL_CLAUDE_CLI` / `OIDE_CLAUDE_CLI_VERSION` | `true` / `latest` | Build args: install `@anthropic-ai/claude-code` from npm, unmodified. |
| `OIDE_INSTALL_GH` | `false` | Build arg: install the GitHub CLI (pull requests). |
| `OIDE_INSTALL_CHROMIUM` | `true` | Build arg: install Debian's `chromium` (and fonts, about 300 MB) so a design's Export downloads a PNG or PDF ([Design export](#design-export)). `false`: Export stays hidden. |
| `OIDE_WEB_CHROMIUM_SANDBOX` | `off` | `off` runs that Chromium with `--no-sandbox`: Docker's default seccomp profile refuses the user namespaces its sandbox needs. Set `on` when the container runs with a profile that allows them; only then can research agents [open web pages](#web-pages-for-a-research). |

Basic auth sends the password with every request. Over the internet, put HTTPS in front of `web` (a
TLS-terminating proxy, which must pass the `Host` header through; for the Vault also [the protocol](#https-or-localhost-for-the-vault)).

## Without Docker

`pnpm --filter @oide/desktop web` builds the renderer, the React preview runtime and the server
(`vite.server.config.ts` → `out/server/index.js`) and starts it on `http://127.0.0.1:8317`. It has no
login of its own: keep it on loopback, or put an authenticating proxy in front. On Windows the
default browse root is the home drive (`C:\`): set `OIDE_WEB_BROWSE_ROOT` for folders on another drive;
network shares (and links or mapped drives that lead to one) are never browsed or picked.

Server environment: `OIDE_WEB_HOST` (default `127.0.0.1`), `OIDE_WEB_PORT` (8317), `OIDE_USER_DATA`
(default `~/.oide-web`), `OIDE_WEB_BROWSE_ROOT`, `OIDE_WEB_START_PATH` (where pickers open),
`OIDE_WEB_ALLOWED_HOSTS` (default on loopback: `localhost`, `127.0.0.1`, `[::1]` with the port),
`OIDE_WEB_LANGUAGE_SERVERS`, `OIDE_WEB_APP_ROOT`, `OIDE_CLAUDE_PATH`, `OIDE_AGY_PATH`, `OIDE_CODEX_PATH`
(the CLIs' paths; they win over Settings), `OIDE_LOG_LEVEL`,
`OIDE_WEB_CHROMIUM` (an absolute path to Chrome, Chromium or Edge, or `off`; default: the first usual
install path that exists) and `OIDE_WEB_CHROMIUM_SANDBOX` (`off` adds `--no-sandbox`; default on).

## Design export

A design's More actions › **Download PNG**, **Download full page PNG** and **Download PDF** work in web mode
when the server has a headless Chromium ([ADR 0025](../../adr/0025-web-mode.md), amendment 2026-12-08). The
server renders the design there (`server/design-render.ts`, `server/chromium.ts`) and the browser downloads
the file; nothing is written on the server. Each export launches a fresh Chromium over
`--remote-debugging-pipe` with a temporary profile. The design opens on a private origin whose files are
answered in-process with the artifact's own CSP; any other request fails, except subresources from hosts
the user allowed that artifact, and every other connection (loopback included) goes to a dead proxy. So
a design never reaches the server's ports or network. Copy as image and Save files to a folder stay
desktop-only. Without Chromium the Export items are hidden. Details:
[artifacts › Export](artifacts.md#export).

**Time limits.** Chromium has 60 s to start (to answer its first command), then the design has 30 s to load
and render, as on the desktop. They are separate because the first start on a machine reads Chromium from a
cold disk: with one 30 s limit, that first export could fail with "The design did not load and render".

**Chromium's sandbox on Linux.** Chromium sandboxes itself with unprivileged user namespaces. Ubuntu
23.10 and later (24.04 included) restrict those with AppArmor, Docker's default seccomp profile refuses
them, and Chromium will not sandbox as root. There it exits at start ("No usable sandbox!") and Export
says so: *the server's Chromium could not start its sandbox… Set `OIDE_WEB_CHROMIUM_SANDBOX=off`*,
with a warning in the server log (`design-render.ts` reads Chromium's stderr for that line; any
other failure keeps the general message, and Chromium's stderr stays at debug level). Fix it on the
server: set `OIDE_WEB_CHROMIUM_SANDBOX=off` (the Docker image's default; the design page is still
locked down by its CSP, the dead proxy and the request rules above), or allow user namespaces for that
Chromium (an AppArmor profile with `userns`, or Chrome's own `chrome-sandbox` set-uid helper). With it off, a
research has no browser ([next](#web-pages-for-a-research)).

## Web pages for a research

A research agent's subagents can open a page drawn by script ([`web_capture`](research.md#the-browser-web_capture)) in the same Chromium
([ADR 0025](../../adr/0025-web-mode.md) and [ADR 0062](../../adr/0062-research-agents-open-public-web-pages-in-a.md), amendments
2026-12-31), **only while its sandbox is on**. `webPageCapturer(config, log)` (`server/web-capture.ts`) returns nothing without a Chromium or with
`OIDE_WEB_CHROMIUM_SANDBOX=off`; `index.ts` then passes no `capturePublicPage`, so the tool is not listed and no prompt names it. The log says which it
is at start. `capture_page` stays desktop only.

- **Rules and network:** [security › On a web server](security.md#on-a-web-server).
- **Time limits:** 60 s for Chromium to start, then 20 s for the page, as on the desktop. One page at a time.
- **In Docker** the sandbox is off by default. [The guide](../../site/guide/run-on-a-server.md#let-research-agents-open-web-pages) turns it on with
  Docker's own seccomp profile plus `clone`, `setns` and `unshare`.
- **On but unusable** (the cases above): each call fails with a sentence that sends the agent to WebFetch and names the guide, and the log has a warning.

## Speech and voice helpers

Whisper ([voice in](voice-in.md)) and Kokoro ([voice out](voice-out.md)) run on the server as they do on the desktop:
each in its own helper process, so a crash of the native engine never stops the server and its agents. The orchestrator
**speaks** in the browser ([voice out › Web mode](voice-out.md#web-mode)) and **listens** through its microphone
([below](#the-microphone)).

- `server/platform.ts` sets `forkStt` and `forkTts` to `nodeSttHelper` / `nodeTtsHelper`: `child_process.fork`
  (`main/voice/node-helper.ts`) of `out/server/stt-worker.js` and `tts-worker.js`, the same worker sources as on the
  desktop. The `advanced` serialization carries audio as a `Float32Array`. A helper gets only `SystemRoot` and
  `LD_LIBRARY_PATH` of the server's environment, and its output is dropped (the engine names words it cannot say).
- A helper that exits, crashes (a signal) or cannot start fails the request it had; the next request starts another.
- Stopping the server ends them (`services.dispose()`); if the server is killed, they exit when their channel closes.
- The Docker image installs `sherpa-onnx-node` at the lockfile's version, and npm adds the prebuild for the image's
  architecture (`sherpa-onnx-linux-x64` or `sherpa-onnx-linux-arm64`; none for others). The prebuild brings ONNX
  Runtime; it needs glibc and `libstdc++`, which the slim Debian image has, so nothing is added with apt.
- Where the engine cannot load, only voice fails, with one line that says why (`loadSherpa`): *The speech engine
  (sherpa-onnx) does not load on linux-x64: Cannot find module 'sherpa-onnx-linux-x64'*.
- The models download into `<userData>/voice`, in the `oide-home` volume: both with one Set up voice (about 315 MB), or each
  from Settings › Orchestrator or its first-use offer.

## The microphone

The person holds or taps the shortcut, holds the orchestrator button, presses the [microphone button](voice-in.md#the-microphone-button) (a phone has no shortcut), or says "Hey oIDE", as on the desktop; the browser records and
the server turns it into text. How it works, and what happens on a bad connection: [voice in › Web mode](voice-in.md#web-mode).

- **It needs HTTPS or localhost.** Browsers give no microphone to any other page. On `http://my-server:8080` a press and Settings
  say "The browser allows the microphone only over HTTPS or on localhost. Open oIDE at an https:// address to talk to it."; typing and spoken replies still work. Put a
  proxy with a certificate in front of `web`, or reach it as localhost through an SSH tunnel (`ssh -L 8080:localhost:8080
  my-server`). Steps: [the guide](../../site/guide/run-on-a-server.md#use-the-microphone-https).
- **Permission** is the browser's own, per site. A refused one is changed in the browser's site settings.
- **One microphone per server.** A press in another tab, also another person's, takes over. The wake word listens only in the
  tab used last; while it is on, that tab streams the microphone to the server all the time (32 KB a second, a third more as
  base64).
- **Nothing is stored**: the audio is in the server's memory until it is text.

## HTTPS or localhost for the Vault

`isSecure` (`server/http.ts`) tells main for each command whether the page's traffic can be read on the way (`InvokeMeta.secure`).
Only the [Vault](vault.md#is-it-the-person) uses it: over plain HTTP it refuses everything but its status.

| The request | Secure |
| --- | --- |
| `Host` is `localhost`, `127.0.0.1` or `[::1]`: opened on the server itself or through an SSH tunnel | yes, whatever the proxy says |
| `X-Forwarded-Proto: https`; with several values, all of them | yes |
| `X-Forwarded-Proto: http`, or no such header | no |

nginx sends the header with its own `$scheme`. **It listens on plain HTTP, so behind another proxy that ends TLS it says `http`
and the Vault stays closed** until the line in `docker/nginx/default.conf.template` passes the other proxy's value on:
[the guide](../../site/guide/run-on-a-server.md#open-the-vault-over-https).

## Notifications

Settings › Notifications, in web mode only ([ADR 0069](../../adr/0069-push-notifications-from-the-web-server-with-node.md)): a phone or
computer gets notifications from the server also while oIDE is closed: [alerts about the Vault](vault.md#on-your-phone) and a test. `platform.notify`
still does nothing here.

- **Sending**: `server/push.ts` (`PushService`). `send(kind, agents?)` goes to every device that wants the kind, `test(id)` to one. A kind is an entry of `PUSH_MESSAGES`
  (`packages/protocol/src/push.ts`): title, words, the screen a tap opens and a `tag`, all fixed; only a number of agents is filled in. **A new
  notification** is a new entry there, a `PushScreen` when it opens another screen, and a call of `send`; never pass it a title or a name.
- **Taken away**: `clear(tag)` closes the notification with that tag, except on Apple's devices, whose rules forbid it ([why](vault.md#on-your-phone)).
  A device shows one per tag; a newer one takes its place and makes itself heard (`renotify`).
- **The way**: encrypted for one device (RFC 8291) and signed with the server's key (`push:vapid` in `SecretStore`), through the
  push service of the browser's maker. Kept there for an hour when the device is off; a newer message with the same tag replaces the older.
- **Held**: nothing goes out during [Do not disturb](desktop-shell.md) (`notificationsPausedUntil`), nor afterwards, and at most 10 of a kind
  an hour (`PUSH_PER_HOUR`; the times are in `ui_state`, `push:sent`). The test is held too, and Settings says why.
- **The address** comes from the page, so the server calls only port 443 of a host name whose addresses are all public, checks that at
  each send, and connects to the addresses it checked. No redirects, 10 s, one try. An address is never shown or logged.
- **Devices** (`push_devices`, at most 20): name, turned on, last sent, Vault alerts on or off (`push.setVaultAlerts`). An answer of 404 or 410 removes the device; other failures
  keep it. If the key can no longer be read (`web-secrets.key` was replaced), a new one is made and every device must be turned on again.
- **In the browser**: `renderer/src/lib/web/push.ts`. `pushSupport()` says what is missing: HTTPS, a refused permission, the home screen
  (iPhone, iPad), or push itself. Turn on asks for the permission, registers the worker and subscribes; Turn off undoes it.
- **The web app**: `server/web-app.ts` has the manifest, icons and `push-worker.js`, bundled into the server only; `webIndexHtml` adds
  the links to the page. The worker has no `fetch` listener and keeps nothing. A tap brings the page used last forward
  (`postMessage`), or opens `/#open=<screen>`; both take only a `PushScreen`. A page from before a server restart offers a reload that keeps the screen ([why](vault.md#on-your-phone)).
- **Commands**: `push.status`, `push.subscribe`, `push.remove`, `push.setVaultAlerts`, `push.test`. The desktop app registers none of them. The
  orchestrator can read the list, send a test, and remove a device or switch its Vault alerts (countdown), but not turn one on.
- **Telemetry**: none, as in all of web mode.

Tests: `server/push.test.ts` (the RFC's example, a message read with the device's key from a stand-in push service, addresses, limits),
`server/web-app.test.ts` (the worker), `renderer/src/lib/web/pushAlerts.test.ts` (where a tap leads, alerts that are over), and `e2e/phone-push.spec.ts` with the real worker and a stand-in for the browser's own
subscription. No test reaches a real push service: after a change here, send a test to a real phone.

## How it works

- `apps/desktop/src/server/index.ts`: opens the store, builds `MainContext`, creates the core services
  with the web platform, registers `registerDomainHandlers` plus `server/handlers.ts`
  (`web.dialogAnswer`, `web.browse`, [`push.*`](#notifications), and web versions of `shell.openExternal` / `shell.revealPath`),
  listens, and runs the quit hooks on SIGTERM/SIGINT (agents stop, sessions stay resumable).
- `server/http.ts`: `/` (index.html with the session token meta, CSP header with `frame-src 'self'` and
  `frame-ancestors 'none'`), `/_oide/invoke` (POST, token header, Origin and `Sec-Fetch-Site` checks,
  48 MB cap), `/_oide/events` (SSE: a `hello` with the server instance, then `{ event, payload }`
  messages, 20 s heartbeats; a stream more than 32 MB behind is dropped), `/_frame/<key>/artifact/…`,
  `/_frame/<key>/ext/…` (`<key>`: a random per-run frame key, so other sites cannot embed frame files;
  frame responses have no CORP header because a sandboxed frame's own files are cross-origin to it; artifact frames carry that artifact's CSP, `artifactCsp` from `ArtifactNetwork`, with the sites the user allowed, ADR 0032), `/__oide/net.js`, `/__oide/picker.js`, `/__oide/react-runtime.js`, `/_oide/health`, static files.
  Only `artifacts.previewUrl` and `extensions.uiUrl` outputs are rewritten (`oide-artifact://x` →
  `/_frame/<key>/artifact/x`).
- Browser tabs: each page load makes a random tab id (`lib/web/bridge.ts`) and sends it with the event stream
  (`/_oide/events?…&tab=<id>`) and, when the tab gets focus or the person's input (input at most every 5 s), with
  `POST /_oide/tab` (header `x-oide-tab`; token and same-origin checks as for invoke). `http.ts` keeps the id per
  stream and when each id was last used, so `activeTarget()` is the connected tab used last: when it disconnects, the
  most recently used one still connected takes over, and a tab that reconnects with the same id keeps its place. A
  missing or malformed id (not 8 to 64 of `A-Z a-z 0-9 _ -`) only means the tab ranks after the used ones.
  `ctx.emit` reaches every tab; `ctx.emitActive` (events for one window) reaches only that tab and returns false when
  none is connected. `ctx.activeTab(prefer?)` gives that tab, or the one with the id `prefer` while connected, to keep (`BrowserTab`: its id, its own `emit`, `onGone`), one object per
  open stream, for what must stay in one tab: the orchestrator's [drive](orchestrator.md#drive-or-background) and each [spoken line](voice-out.md#web-mode). Each command
  carries its tab's id too (`x-oide-tab` on `/_oide/invoke`, `InvokeMeta.tab`; `vault.*` commands also the tab's [proof](vault.md#is-it-the-person)), and `orchestrator.send` and a press to talk
  (`voice.open`, not the wake word's) count as a use of the tab. A tab that connects again while its old stream still looks open ends the old one. `onTab(id, connected)` tells the Vault when a tab's stream starts and ends. `ctx.hasWindow()` is true while a tab is connected; `ctx.getWindow()` is always null here.
- `server/dialogs.ts` (`WebDialogBroker`): `web.dialog` to every tab, first valid `web.dialogAnswer`
  wins, `web.dialogClosed` to the rest. No tab, 15 minutes without an answer, or quitting = Cancel.
  `setConfirmOverride` routes every `confirmNative` (already sanitized, SEC-31) through it.
- `server/platform.ts`: pickers and trust via the broker; `openExternal` sends `web.openUrl` (the tab
  opens it); `trashItem` moves into `<userData>/trash`; extension host code runs under
  `child_process.fork` (`nodeFork`, `out/server/host-process.js`), and so do the
  [file watcher](reliability.md#the-file-watcher-process) (`nodeWatcherHelper`, `out/server/watch-worker.js`: a freeze of the
  native watcher no longer stops the server) the [speech and voice helpers](#speech-and-voice-helpers)
  and the [PDF reader](security.md#pdfs) (`nodePdfHelper`, `out/server/pdf-worker.js`, one process for each PDF); `cipher.ts` keeps secrets with
  AES-256-GCM and a 0600 key file.
- Renderer: `main.tsx` calls `installWebBridge()` first; with the marker it sets `window.oide` to the
  web bridge and `App` renders `components/WebDialogs.tsx` (confirmations, and a server folder/file
  browser). The bridge opens `shell.openExternal` links and `app.newWindow` as new tabs, keeps open
  `web.dialog`s for a listener that subscribes late (the server re-sends them when a tab connects), and
  reports its connection state to `components/WebConnectionBanner.tsx`. The page never reloads by
  itself (unsaved editor buffers, drafts and prompts would be lost): the banner says "Reconnecting…"
  after 3 s of a dropped stream, "Reconnected, some updates may have been missed" with Reload when it
  returns, and, when the browser closed the stream for good (a restart changes the token; a proxy
  error), polls `/_oide/health` every 2 s and then says "The oIDE server restarted" with Reload (a 401
  counts too: the reload asks for the password). `onWebResumed` runs when a dropped stream is back.
- The [orchestrator](orchestrator.md#web-mode) runs on the server, one for all tabs: you type or [talk](#the-microphone), and it [speaks its replies](voice-out.md#web-mode). `server/index.ts` makes the
  router and sets `ctx.invoke` before the services, as it can start inside `createCoreServices`. When a dropped stream is
  back, its status, plans and thread are loaded again, so a missed reply shows without a reload. Drive mode moves only the
  tab the person asked in, and only input there takes the window from it; closing that tab ends the drive. Anyone who passes the
  proxy can use it, including its Bypass all permissions.

## Dialogs on a phone

`components/WebDialogs.tsx` under 700px ([phone](phone.md)) and by touch. In a wide window with a mouse nothing differs.

- **The folder and file picker** is the only way to open a project from a phone. It fills the visible window, so the rows and
  Select this folder stay where they are from folder to folder, with the keyboard open too; only the list scrolls. Rows are 44px
  and long names wrap. The path field shows a part of a long path: the whole one stands under it. Each folder starts at the top of
  its list (on the desktop too). At every width the path row and the list stand 20px from the dialog's sides: a `position="top"`
  `Dialog` has no padding in its body, so the picker brings its own.
- **A question** (trust, accept checks, every `confirmNative`) scrolls as one text. While its end was not on screen yet, the
  button that says yes is disabled and **Read on** scrolls one window further; Cancel always works. A question that fits is
  answered at once. An `IntersectionObserver` on the end of the text decides (`useUnread`). This is there so the person sees what they accept;
  main checks nothing of it.

Tests: `components/WebDialogs.test.tsx`, and `e2e/phone-dialogs.spec.ts` for the layout.

## End-to-end tests

`launchWebApp()` (`apps/desktop/e2e/web-app.ts`) is the web counterpart of `launchApp`
([testing](testing.md#e2e-playwright-for-electron-appsdesktope2e)): it runs the built server in plain Node and opens
its page in a real browser. From `apps/desktop`:

```sh
pnpm run build:web          # `build` makes no out/server
pnpm exec playwright test e2e/web-orchestrator.spec.ts
pnpm exec playwright test e2e/web-voice.spec.ts
pnpm exec playwright test e2e/web-watcher.spec.ts
```

- **Server**: `out/server/index.js` on a free loopback port with a temporary `OIDE_USER_DATA`, the fake Claude CLI, no
  agy or Codex, no telemetry or npm lookups; `OIDE_WEB_*` of your shell is dropped. It counts as started once
  `/_oide/health` answers; a server that ends first or takes over 60 s fails the test with its last output.
- **Browser**: the machine's own Chrome, Chromium or Edge, headless (`findChromium`, as for the
  [design export](#design-export); `OIDE_WEB_CHROMIUM` names another), so nothing is downloaded, in CI either.
  `OIDE_E2E_HEADED=1` shows it. The page is handed over once its event stream is connected.
- **What it returns**: `page`, `url`, `serverPid` (to find the server's child processes), `consoleErrors` (console errors and uncaught exceptions of every page),
  `restart()` (closes the tab, stops the server, starts it on the same profile and opens a new tab) and `close()`
  (stops the browser and the server and deletes the profile). Read `page` from the object each time: a restart replaces it.
- **Stopping**: SIGTERM, and an error if the server has not ended after 20 s. Windows cannot send it, so there the
  server and its children are ended at once: a restart there also covers a crash.
- **Options**: extra environment for the server, `phone` (390 × 844 with touch, [phone](phone.md#testing-at-phone-size)), `browserArgs`, `hosts` (more names the server answers to) and `openTab()` (a second tab).
- Of the desktop app's `OIDE_E2E_*` switches only `OIDE_E2E_STT` (the scripted transcript), `OIDE_E2E_SETUP` ([testing](testing.md)) and `OIDE_E2E_CPU_LOAD` work here,
  read only from a source checkout and on loopback (`server/config.ts`). `launchWebApp` sets the load to 0, as `launchApp`
  does, so a check run never sits in "waiting for the machine" on a busy one, and `OIDE_E2E_SETUP=left`, so a tab opens on Agents. The teaching tips are marked seen through
  `settings.update` before the tab opens, and a test answers the server's dialogs in the page. To open a project, set
  `OIDE_WEB_BROWSE_ROOT` and `OIDE_WEB_START_PATH` to its folder, call `projects.open` and click through the folder
  picker and "Trust project".

`web-orchestrator.spec.ts` covers the [orchestrator](orchestrator.md#web-mode): switched on in Settings, a typed request
and its reply, switched off and on again by a typed message, a countdown cancelled and one that runs out, a
change that asks in its own dialog instead ([one question](orchestrator.md#one-question-not-two)), a drive that moves the tab, a click after which one goes on in the background, the
conversation after a restart, and no console errors.

`web-watcher.spec.ts` covers the [file watcher process](reliability.md#the-file-watcher-process) of the server, frozen with
SIGSTOP (not on Windows) and killed with SIGKILL: every `/_oide/health` request from before the signal until the end answers
200 within 2 s, a `watch-worker.js` with another pid runs under the same server, the old one is gone, and the page shows an
agent's new diff counts and finds a new file in quick open.

`server/realtime-tabs.test.ts` covers [the cloud voice](#the-cloud-voice) with two tabs and a fake provider.

`setup.spec.ts` covers [setup opening by itself](setup.md#opening-by-itself): on a new profile one browser tab gets it, another starts on Agents, and
a reload does not open it again. A tab whose event stream ends counts as having left setup.

`setup-voice.spec.ts` covers [trying voice in first-run setup](setup.md#trying-it), with the same fake microphone.

`web-voice.spec.ts` covers [the microphone](#the-microphone), with a recorded request as Chromium's fake microphone: held and
tapped, by button and shortcut, Esc, a tab closed while it listens, two tabs with the wake word on, and a plain HTTP address
(a made-up host name mapped to loopback), where a cloud voice's key field shows its warning, and a cloud voice without a key. With a phone's window (390 × 844, touch) it covers the microphone button: in view on
every screen down to 360 px, a tap ended by a pause, Send or a second tap, Cancel also while the microphone opens, the page hidden,
the chat's button, a refused permission, plain HTTP, and the orchestrator off.

## The cloud voice

OpenAI Realtime and Gemini Live work as on the desktop ([realtime voice](realtime-voice.md#in-web-mode); ADR 0059, amendment
2026-12-27). The server connects to the provider, so it needs outgoing access to it; the browser never does. Only the tab that
talked hears the answer, and the connection closes when that tab goes. The API key is kept encrypted in the server's profile
(`web-secrets.key`, as every secret here) and everyone who can sign in uses it. The page sends it to the server when it is saved:
over plain HTTP to an address that is not localhost, Settings warns first.

## Proxy details

nginx waits up to 20 minutes on a call (a call can wait on a browser dialog for 15), streams events
unbuffered without logging their URL (it carries the session token), answers the unauthenticated health
check from a fixed upstream path, and is restarted with `oide` (it resolves the service name once).
`oide` gets 20 s to stop agents and save sessions. Keyboard shortcuts follow the browser's OS, not the
server's.

## Not in web mode

Push to talk from another app or inside a preview, desktop notifications (a phone or computer can get [push notifications](#notifications)), links opened by the server itself (`web.openUrl` opens in every tab and popup
blockers usually stop it; links you click work), Reveal in file manager and Open logs folder, dropping files other than
images from your computer onto a prompt (Attach file picks on the server; images can be dropped, pasted or picked with
[Photo from this device](screen-focus.md#attachments)), grid thumbnails of designs, auto-update
(rebuild the image), telemetry and crash reports (nothing is started, asked or sent), and loopback dev
servers in the Browser preview extension (they would be the browser's localhost, not the server's).
