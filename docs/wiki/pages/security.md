# Security model (as implemented)

oIDE runs agents that execute shell commands, so the main risks are a malicious repo or extension
reaching the user's machine, and an agent going further than the user allowed. This page describes
what the code does today. Requirements: [build brief, Security](../raw/build-brief.md) and the hard
rules in [constraints](constraints.md). Where things live: [desktop-shell](desktop-shell.md),
[mcp-server](mcp-server.md), [extensions](extensions.md), [marketplace](marketplace.md),
[storage](storage.md), [git-worktrees](git-worktrees.md).

## Window hardening

- One `BrowserWindow`: `contextIsolation`, `sandbox`, `nodeIntegration: false` (also in workers and
  subframes), `webSecurity`, no `<webview>`, `app.enableSandbox()`.
- Every webContents refuses navigation away from the app and `window.open`; allow-listed `https` hosts
  open in the system browser (`security/external.ts`). A link the user clicks in the chat, or taps in a terminal,
  (`shell.openLink`, `security/open-link.ts`) may go to any `http`/`https` site: allow-listed ones open
  at once, any other only after main's own native "Open link?" confirmation, which shows the site and
  the whole URL with hidden characters escaped (Cancel is the default; web mode asks the browser).
  Other schemes and URLs with a user name or password are refused ([ADR 0044](../../adr/0044-chat-links-open-any-http-s-site-after.md)). Permissions are denied except `clipboard-sanitized-write` (every frame) and `clipboard-read` for the app's own top-level page only (`security/permissions.ts`; the editor's right-click Paste reads through `navigator.clipboard`; artifact previews and extension panels are iframes and are refused).
- The native edit menu (`edit-context-menu.ts`, [desktop shell](desktop-shell.md)) offers Open link only for
  an `http`/`https` link without credentials (`isOpenableLink`) and opens it through the same `openLink`
  rule (allow-listed at once, others after the native "Open link?" confirmation), in the system browser,
  never by navigating the window; `javascript:`, `file:` and other schemes get only Copy link address. The
  menu is shown only for the app's own top-level page: right-clicks in subframes (sandboxed artifact and
  extension iframes) or a non-app page (the page-capture windows, which are separate windows anyway) get no
  menu and can open nothing.
- CSP (`security/csp.ts`, injected as `<meta>` at build and as a header for the dev server):
  `script-src 'self'` (no inline, no eval), `object-src 'none'`, `base-uri 'none'`,
  `form-action 'none'`, `frame-src oide-artifact: oide-ext:` (artifact previews and extension panels only,
  so no frame the app embeds can navigate to remote content).
  `media-src 'self' oide-video:`: bundled voice samples and saved video takes ([Video take protocol](#video-take-protocol)),
  no `blob:`, `data:` or web media.
  The Excalidraw whiteboard editor needed no CSP change: its fonts are bundled and served from `'self'`, its esm.sh
  font fallback is stripped, and export (WebAssembly font subsetting), AI and embeds are off
  ([screen-artifacts](screen-artifacts.md#excalidraw-csp-and-bundle)).
- Electron fuses in packaged builds: `RunAsNode` off, `NODE_OPTIONS` and `--inspect` off, asar
  integrity, load only from asar (`electron-builder.yml`). `grantFileProtocolExtraPrivileges` stays
  on until the renderer moves to an `app://` protocol (accepted risk, SEC-25).
- WebRTC and other non-CSP traffic: every webContents uses `disable_non_proxied_udp`, and the
  default session (app window, artifact previews, extension panels) has a fixed proxy that does not
  exist (`NO_NETWORK_PROXY` in `security/hardening.ts`, no direct fallback), so a preview or panel
  cannot reach a STUN or TURN host over UDP or TCP (CSP does not cover WebRTC; SEC-18, SEC-33).
  Loopback stays direct (Chromium bypasses it implicitly), so the dev server and Browser preview's
  localhost frames work. The updater uses electron-updater's own session. The only other hosts let
  past it are the ones the user allowed artifact previews to load from (`setPreviewHosts`,
  `previewProxy` in `security/proxy.ts`: exact host names in `proxyBypassRules`,
  [ADR 0032](../../adr/0032-artifact-previews-ask-before-loading-from-a-site.md)).
- `githubusercontent.com` is not on the external-link allow-list (anyone can host there); hosts
  are `github.com`, `gitlab.com`, `bitbucket.org`, `claude.ai`, `anthropic.com`, `claude.com`,
  `npmjs.com`, `modelcontextprotocol.io`, `oide.dev`, `getoide.com`, and project remotes added at runtime.
  `www.figma.com` is allowed as an exact host only (no subdomains, no other port), for Open in Figma on a
  design imported from a Figma frame ([ADR 0047](../../adr/0047-figma-links-retrieved-by-agents.md)); oIDE
  never calls Figma's API or holds a Figma token, and `test/no-credentials.test.ts` fails on the token
  header, the usual token env names or the API host in source.
  Single pages on otherwise-blocked hosts are allowed by exact host and path (any query): only
  `git-scm.com/downloads` (New project without git), `antigravity.google/docs/cli` (Settings › Antigravity without `agy`), `producthunt.com/products/oide` and the invite `discord.gg/CNJC7vt9K5` (the Wall promo card), never
  the rest of Product Hunt (user content, `/r/...` redirect links) or other servers' Discord invites.

## Capture window (screenshots of the running app)

[ADR 0041](../../adr/0041-evidence-screenshots-of-the-running-app.md). `capture_page` renders a page of the project's dev server, which may be code the agent just
wrote, in a hidden window (`services/page-capture-window.ts`), treated as hostile:

- Loopback only (`http://localhost|127.0.0.1|[::1]:<port>`), checked in the MCP server and in main. A
  navigation or redirect of the top page to another origin cuts the capture off (reported as refused);
  frames load only from the first origin; other requests only from loopback (`captureRequestAllowed`),
  and the session's proxy is the dead SEC-33 proxy, so nothing leaves the machine.
- Offscreen, never shown; `contextIsolation`, `sandbox`, no Node (workers and subframes too),
  `webSecurity`, no preload, no devtools, no `<webview>`.
- Its own in-memory session (`oide-capture`, no `persist:`, cache off), used by nothing else and wiped
  before and after every capture (storage, cache, auth, host cache, open connections); captures run one
  at a time, so no cookies, storage or permissions are shared with the app or another capture. Every permission request and check is
  denied; downloads are cancelled.
- Every response gets a second CSP, `sandbox allow-scripts allow-same-origin`: no dialogs, popups,
  downloads or forms. Dialogs are also off in the window (`disableDialogs`), and service workers cannot
  register (their `Service-Worker: script` requests are cancelled), so every document passes webRequest.
  At most 100 screenshots are kept per agent. `window.open` is refused, and hardening.ts lets the window navigate only within
  its first origin and never opens the system browser (`allowCaptureOrigin`).
- 15 seconds to load and settle, at most 2000 x 8000 pixels, 20 captures per agent turn.
- The PNG is checked (magic bytes, IHDR, size) and stored under the agent's folder in app data, never
  the worktree; it goes with the agent. `submit_for_review` refuses evidence ids the agent did not
  capture; `review.evidence` serves only an id on that agent's own review. Nothing is uploaded; URLs,
  captions and images never reach telemetry or logs. Test: `test/security/capture-window.test.ts`.
- **Design captures** (`artifact_capture`, ADR 0041 amendment 2026-12-08): a design's artifact agent
  names only a page path (`isSafeArtifactPath` in the MCP server); main builds `oide-artifact://<own id>/<page>`
  from the agent's spec, for an `.html`/`.svg` file of the current version only, so no agent captures another
  artifact, a past version or `artifact.json`. `captureArtifactPage` uses the same hidden-window preferences on
  the default session (the artifact's own `cspFor(id)` CSP, as in the preview: no new network), refuses any other
  scheme, and blocks navigation, redirects, `window.open`, webviews and the system browser. `agents.capture`
  serves a capture only from the named agent's own evidence folder (checked as PNG) for its transcript.

## Research browser (public pages for research agents)

[ADR 0062](../../adr/0062-research-agents-open-public-web-pages-in-a.md). `web_capture` opens a page of the open
web for a research agent ([research](research.md#the-browser-web_capture)). The page is a stranger's code; the rule
is the opposite of the capture window's: public pages only, nothing local reachable.

- **Where:** the desktop, and a web server whose Chromium runs in its own sandbox ([below](#on-a-web-server)).
- **Who:** listed only for a research agent (`CaptureBackend.research(ctx)`, and main's
  `PageCaptureService.mayCaptureWeb` checks `purpose: 'research'` again), and accepted only from [its subagents](#web-pages-in-a-research). Every other
  agent's call is refused.
- **What:** `publicPageUrl` (`@oide/protocol`): https, the default port, no credentials, a DNS host name of two labels
  at least (no IP literal, `localhost`, `.local`, `.internal`, `.lan`, `.home.arpa`, `.localdomain`), at most 2000
  characters. Checked in the MCP server, in main, in `capturePublicPage`, on every top-level navigation and redirect
  (`guardResearchContents`, and hardening.ts's `allowPublicPages`), and for every main-frame request
  (`researchRequestAllowed`). Frames load over https only; subresources over https or wss, or `data:`/`blob:`.
- **The window:** the same hidden window (`HIDDEN_PAGE_PREFERENCES`: `contextIsolation`, `sandbox`, no Node,
  `webSecurity`, no preload, no devtools, no `<webview>`, no dialogs), `window.open`, webviews and the system
  browser refused, no client certificate ever sent (`select-client-certificate` answered with none).
- **The session:** `oide-research` (in memory, cache off), used by nothing else, wiped before and after every
  capture; every permission denied, downloads cancelled, service workers refused, `CAPTURE_SANDBOX_CSP` added to
  every page and frame. Its proxy is the research proxy with loopback **not** bypassed (`<-loopback>`), and WebRTC
  is limited to proxied traffic (`disable_non_proxied_udp`). Nothing in the session routes around the proxy.
- **The research proxy** (`security/research-proxy.ts`, `ResearchProxy`): a forward proxy in main on 127.0.0.1, a
  random port. Only `CONNECT <host>:443`; a plain http request, another port or a malformed target is refused (403).
  It resolves the host itself (`dns.lookup`, all addresses) and refuses unless **every** address is public
  (`isPublicAddress`: not 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.168/16, documentation and
  benchmarking ranges, multicast, reserved; IPv6 global unicast only, not documentation or Teredo; an IPv4-mapped,
  NAT64 or 6to4 address judged by its IPv4 address). It connects to the very address it checked (no second
  lookup, so no DNS rebinding), refuses everything while no web capture runs, and drops its tunnels when one ends.
  It reaches only public addresses on 443, so another program on this computer gains nothing from finding it.
- **Limits:** 20 seconds to load and settle, one capture at a time on the shared capture chain, 20 captures per
  agent turn (shared with `capture_page` and `artifact_capture`). Text and links are read in an isolated world,
  bounded, and cut by main (`cleanWebPage`). The tool output marks them as data between `<page>` tags; the page
  cannot close that block (`</page>` in its text is blanked).
- **Telemetry and logs:** `page_captured { source: 'web' }` with the outcome only; never a URL or a host.

Tests: `apps/desktop/src/main/security/research-proxy.test.ts` (public address connected to as checked; loopback,
10/8, metadata, `::1`, IPv4-mapped private and a mixed public/private name refused; port 80/8443 and plain http
refused; nothing reaches the network), `packages/protocol/src/evidence.test.ts`,
`apps/desktop/src/main/services/page-capture.test.ts`, `packages/mcp-server/src/server.test.ts`.

### On a web server

`server/web-capture.ts` keeps the same rules in a headless Chromium ([ADR 0062](../../adr/0062-research-agents-open-public-web-pages-in-a.md),
amendment 2026-12-31; the shared ones are in `services/research-page.ts`):

- **Only with Chromium's own sandbox.** `webPageCapturer` gives nothing with `OIDE_WEB_CHROMIUM_SANDBOX=off` or without a Chromium, and never passes
  `--no-sandbox`: a page that broke out would run as oIDE's user.
- **Nothing is kept:** a new browser and temporary profile per capture, driven over a pipe, with an allow-listed environment. Both are gone after a
  capture, a timeout, a cancel and the server's stop.
- **Its network** is the research proxy and nothing else: loopback is not bypassed, WebRTC is held to the proxy
  (`--webrtc-ip-handling-policy`; Chrome ignores the older name with `force-`), and Chromium resolves no name itself (`--host-resolver-rules`). The
  proxy answers only from the navigation to the end of the capture.
- **Every request** of the page, its frames and workers is paused at browser level and checked with `researchRequestAllowed`; the top page also with
  `publicPageUrl` when it goes somewhere without a request (`about:`, `blob:`). A service worker's script never loads.
- **Every document** gets `CAPTURE_SANDBOX_CSP`. Downloads and permission prompts are denied, a site's password prompt is cancelled, another tab is closed.
- **Logs** say that a capture failed, never the page; Chromium's own output is not logged.

Tests: `server/web-capture.test.ts`, with a real Chromium and a local site: a page that tries loopback, private addresses and the metadata address by
link, redirect, script, frame, WebSocket, WebRTC and WebTransport; what is left after each end.

## Web reader (the words of a page)

[ADR 0072](../../adr/0072-research-agents-read-web-pages-word-for-word.md). `web_read` gives a subagent of a research agent the words of a
public web page ([research](research.md#the-reader-web_read)). Main asks for the page itself, on the desktop and in web mode.

- **Who:** by the same rule as `web_capture` ([below](#web-pages-in-a-research)). The server checks it, and main checks `purpose: 'research'` again.
- **Where:** `publicPageUrl` (https, the default port, a public host name), in the MCP server, in main and for each redirect (at most 10).
  Main resolves the name and refuses unless **every** address is public (`isPublicAddress`, as in the research proxy). The connection gets the
  checked addresses instead of a second lookup, so DNS rebinding gains nothing, and the certificate is checked for the host.
- **What is sent:** a GET with fixed headers. No cookie, sign-in or client certificate of the person, no proxy from the environment, no header from the
  agent. Cookies a site sets live in memory until the call ends and go back only to the host or domain that set them.
- **What comes back:** Markdown between `<page>` tags after a line that says it is data. Any `<page` or `</page` in it, also with spaces or invisible
  characters in between, loses its `<` (`&lt;`). Control and format characters are removed: some of them can carry text only a model sees. Everything
  outside the tags is oIDE's own; an error never repeats words or addresses of the page.
- **Limits:** 5 MB after unpacking (so no compression bomb), 1,000,000 characters, 30 seconds in all, 200 calls per turn of the agent with its
  subagents, 8 pages at once. The parser stops at 512 levels, 300,000 elements or 3 seconds, and writing the Markdown at 3 seconds.
  Both work in short pieces with a pause after each, where the 30 seconds and a cancel take effect. Every regular expression used on a page takes linear
  time, since nothing can stop one. A page built to be costly can hold oIDE up for about half a second at worst (measured, ADR 0072). A title is cut at
  300 characters, one match of `find` at 1,000.
- **Telemetry and logs:** `web_page_read { outcome, how, kind }` only.

### PDFs

A PDF is a stranger's file in a complicated format, so main only downloads it (the same checks as above, at most 25 MB) and never parses it.

- **A process of its own for each PDF** (`main/pdf/pdf-worker.ts`), started with an environment of at most two variables (`helperEnv`) and killed with SIGKILL when it has answered, after
  30 seconds or when the call is cancelled. Main checks its answer with Zod. It is the only place pdf.js is loaded; a test holds that.
- **No files, network, programs or threads:** `lockDown()` closes them in Node's modules, in the socket classes and on `process` before the process says it is ready, and main sends the PDF only
  then. The parser and its character maps are loaded before.
- **No code from the file:** pdf.js runs no script of a PDF here and opens no attachment, and V8 runs with `--disallow-code-generation-from-strings`. On the server Node's `--permission` also limits
  the process to reading the folder of its code. Electron's utility process ignores that flag.
- **Limits:** 1000 pages, 3,000,000 characters, 512 MB of V8 heap, and 1 GB of memory in all, watched by a thread of its own that also ends the process when oIDE is gone. Two PDFs at once.
- **What comes out** is treated as a page's words: invisible characters removed, between `<page>` tags. Errors and notes name page numbers only, never words of the file.

The closing is done in JavaScript, not by the operating system: a flaw in V8 that gives a PDF machine code would get past it, with the rights of the person's own programs.

**Limits of this:** text hidden by a stylesheet, or by its colour, comes through. An agent can put text into the address it asks for, as with WebFetch;
`fact-checker`, which reads project files, could be tricked into that.

Tests: `apps/desktop/src/main/services/web-read.test.ts`, `web-read-pdf.test.ts` and `e2e/pdf-reader.spec.ts` (code in the PDF process that tries to get out), `packages/mcp-server/src/server.test.ts`, `test/integration/research.test.ts`.

## Web pages in a research

A web page can hold text written to give an agent orders, and a [research agent](research.md) may use the Vault and SSH. The contract says that a page
is data; that is a request to the model. The barrier is that **whoever reads raw page text has no secret, no shell and, where possible, no project files**:

- **`web-researcher` and `fact-checker` have a fixed `tools` list** (`RESEARCH_PAGE_TOOLS`): search, fetch, `web_read` and `web_capture`, and Read, Grep and Glob for
  `fact-checker` only. No shell, so no SSH key either, no edits, no Agent, none of the Vault's tools. The CLI enforces the list ([recorded](cli-integration.md#the-tools-of-the-research-subagents)).
- **Main refuses the Vault's tools to every subagent of a research agent**, before a request is opened, also when the research agent has access.
- **Main refuses `web_read` and `web_capture` to the lead**: raw pages go to subagents only, which report back.
- For both, a call whose origin main cannot tell (`ToolUseOrigins.originOf` answers `unknown`) is refused.

**Limits:**

- **A subagent's report can carry a planted instruction to the lead**, which has a shell and the Vault. What stands behind that is the person's yes for each
  entry, so **Allow once** is the safest answer in a research. **This session** and **Always** remove that question.
- **`code-researcher` keeps its shell**, for read-only git, so SSH access given for the session serves it too. It gets no web task.
- **`fact-checker` reads both project files and pages**, so a page could trick it into putting project text into a URL.
- **Claude Code's built-in subagents**, such as `general-purpose`, still have the lead's tools, and so have the routed ones (`simple-task`, …). The contract says to give
  them no web page. Main refuses them the Vault's tools, not a shell, `web_read` or `web_capture`.
- **The lead still has WebSearch, and WebFetch where the CLI gives it that.** WebFetch answers with what a model of the CLI says about the page, which a page can influence too.
  Where the CLI has no WebFetch for the lead, its built-in [`web-fetch`](research.md#reading-a-page-with-and-without-webfetch) subagent reads the page; the CLI gives it WebFetch only.

## Board sources (GitHub issues)

Issues reach cards through the user's own `gh` (no token, no call to GitHub's API from oIDE;
[kanban-boards](kanban-boards.md#sources-github-issues)). Their text is written by strangers and treated as untrusted:

- Only the user sets a source (`set_sources`: refused by `applyBoardOps` for any other author, by
  `mcpArtifacts.updateBoard` for agents, and dropped from boards agents create). A label is required: only people
  with triage rights can label an issue on a public repository.
- Imported cards never land in the queue column; an agent starts on one only after a person acts (Start an agent,
  or approving that exact text into the queue, ADR 0037). Refreshing an approved card's body voids the approval.
- gh runs only in trusted projects, never offline, with `--label=<label>` (a label is never read as a flag) and the
  issue URL checked before `gh issue view`. Bodies render as Markdown with no HTML trusted.
- `Closes #<n>` goes into a pull request only for the card oIDE made for the issue (bound by card id on this
  machine) and only when `gh repo view` names the same repository as the issue: an agent editing an Issue link
  cannot choose which issue that line names. A closing keyword an agent writes into its own PR draft stays as
  written (the person reviews the PR before merging it).

## Web mode

The web server ([web-mode](web-mode.md), ADR 0025) has no login: docker-compose puts nginx with HTTP
basic auth in front (`OIDE_WEB_AUTH`, `OIDE_WEB_USER`, `OIDE_WEB_PASSWORD`; no password = the proxy does
not start). The server itself requires the per-run session token from the app page on every `/_oide`
request, refuses cross-site requests (Origin and `Sec-Fetch-Site`), checks `Host` against an allow-list
(loopback names by default on loopback; `X-Forwarded-Host` is ignored) against DNS rebinding, caps
bodies, and serves artifact and extension frames with their desktop CSPs plus `sandbox allow-scripts`
and `frame-ancestors 'self'`. Native confirmations become browser dialogs answered only by their exact
id, checked against what was asked (picked paths realpath-resolved inside `OIDE_WEB_BROWSE_ROOT`,
`/workspace` in docker-compose); no tab or no answer is Cancel. Because the browser page answers them,
these confirmations guard against mistakes, not against a compromised renderer as they do on the
desktop (ADR 0025). So the [Vault](#the-vault) does not use them.

A design's Export renders in a headless Chromium on the server (ADR 0025 amendment 2026-12-08,
`server/chromium.ts`, `server/design-render.ts`), treated like the desktop's hidden window: a fresh
browser and temporary profile per export, driven over `--remote-debugging-pipe` (no debugging port), an
allow-listed environment (no tokens or keys), an absolute path (no PATH lookup), downloads and
permission prompts denied. The design's files are answered in-process with the artifact's CSP on a
`.invalid` origin; every other request fails unless it is a subresource from a host the user allowed
that artifact, and every connection, loopback included (`<-loopback>`), goes to a dead proxy otherwise,
so a design cannot reach the server's ports or its network. In Docker it runs with `--no-sandbox`
(`OIDE_WEB_CHROMIUM_SANDBOX=off`: the default seccomp profile refuses user namespaces); a page that
escaped the renderer would run as the container's `node` user, which anyone past the proxy already
controls.

**Push notifications** ([web-mode](web-mode.md#notifications), ADR 0069): the page names the address the server then calls, so
`server/push.ts` takes only HTTPS on port 443 of a host name, refuses it when any of its addresses is not public
(`isPublicAddress`, as the research proxy), checks again at each send and connects to the checked addresses only, without
redirects. Messages are fixed words and a number of agents (`PUSH_MESSAGES`), encrypted for the device, and nothing can be answered from one; the push service of the browser's maker sees
who, when and how large. The service worker handles no request. An agent that reads the server's files can read the key and the
addresses, so a notification proves nothing.

## Programs oIDE runs (Windows planting)

- `security/early-env.ts`, the first import of main, sets `NoDefaultCurrentDirectoryInExePath=1`, so
  no bare program name is looked up in the current folder by main or anything it starts (agents,
  extension hosts, MCP servers inherit it). `buildLaunch` also sets it in the agent env on Windows,
  covering the CLI's own git and shell spawns in the worktree.
- `git`, `gh` and `node` are resolved to absolute paths from PATH (`@oide/git` `resolveTool`,
  agent-core `findOnPath`/`nodeBinary`); relative and empty PATH entries are skipped. The login
  shell's PATH, which packaged macOS and Linux builds read at startup (`shell-path.ts`, see
  [desktop-shell](desktop-shell.md), ADR 0028), is merged without its relative and empty entries,
  and only PATH is taken from that shell: no other variable (tokens, keys) enters oIDE. The shell runs
  from the home folder, never a project, so no repository's files are involved. The terminal
  shell (`powershell.exe`), `taskkill.exe` and the `cmd.exe` that runs a language server's `.cmd`
  shim use absolute `%SystemRoot%` paths (never `%ComSpec%`).

## IPC

- Preload exposes exactly `window.oide` (`invoke`, `on`, `platform`) and refuses names outside the contract.
- `IpcRouter` (main) Zod-validates every input against `packages/protocol/src/ipc.ts`, checks outputs
  against the contract, and refuses senders whose frame is not the app's own page (`forbidden`).
- Error codes cross IPC as `[code] message`: `invalid_input`, `not_found`, `forbidden`,
  `forbidden_path`, `conflict`, `unavailable`, `not_a_repo`, `git_failed`, `consent_required`,
  `install_failed`, `secure_storage_unavailable`, `internal`. The [Vault](vault.md#commands) adds its own.

## Path guards

- `ctx.roots` (`AllowedRoots`) holds every folder the renderer may name: project folders (on open and
  at startup), agent worktrees (on create and on restore), the app-data artifact folder, userData.
  An artifact agent's own folder (`<userData>/artifact-agents/<id>`) is never a `worktree` root, not
  on spawn, restore or unarchive (2026-11-29).
- `files.*`, `terminal.create`, `shell.revealPath` resolve the path (`..`, symlinks via realpath of the
  longest existing prefix, case-insensitive on Windows/macOS) and require it inside an allowed root of
  the right kind. A dangling symlink in the path is followed to its target (writing through it would
  create that file), so a link to a missing file outside the checkout is refused; its relative
  target is resolved from the link's real folder, as the kernel does (2026-11-29).
  `files.*` also refuse anything inside `.git` (`isGitDirName`: case-insensitive on Windows/macOS;
  on Windows also `.git.`, `.git::$INDEX_ALLOCATION` and an 8.3 short name such as `GIT~1`), and
  the tree hides symlinks pointing out of the checkout. On Windows a UNC or device path (`\\host\share`, `\\?\…`) under a local root
  is refused before it is resolved, since resolving it would connect to that host (SEC-39).
- A file opened from outside the app while it is in no project (file manager, command line, Files ›
  Open file…) is a `file` root: it matches that exact file only, never its folder, a neighbour or a
  path under it, and only `files.read` / `files.write` / `shell.revealPath` accept it. The `.git`
  refusal is measured from the registered checkout root, so naming `<project>/.git` as the root fails. Only main adds
  one, from the OS or the native picker ([file associations](file-associations.md), ADR 0023).
- `terminal.create` takes no command (interactive shell only) and only a `project` or `worktree`
  root as cwd. The sign-in terminal (`cli.openSignIn`) is started by main itself.
- `terminal.runScript` (Files › Run) takes a script **id**, not a command: main re-reads the
  checkout's manifests (`services/scripts.ts`), finds the script, and builds the command line from
  its own fixed templates (`pnpm run <name>`, `make <target>`…); names that are not plain words are
  never listed. Same cwd rule as `terminal.create`. Running a script is the user's click, like
  typing it in a terminal, so it is not gated by workspace trust.
- Paths that would be dangerous to take from the renderer are only accepted when the user picked
  them in a native dialog this session (`services.picked`): `artifacts.import({ filePath })`,
  `extensions.addFromFolder({ path })`, and `projects.open({ path })`, which also accepts an already
  known project. The integration harness (`h.allowOpen`) and unpackaged e2e builds
  (`OIDE_E2E_OPEN_PATHS`) have a test-only list (`Platform.openablePaths`); packaged builds have none.

### Git colours and Discard changes (Files)

`files.changes` and `files.discardChanges` ([screen-files](screen-files.md#git-colours-changesstorets))
take a `project` or `worktree` root only (`ctx.roots.assertAllowed`). Discard refuses empty, absolute,
`..` and `.git` paths, then touches only paths git itself reports as changed in that checkout, with
`--literal-pathspecs` so `*` or `:(top)` in a name is never a pattern. The source commit is HEAD or
the merge-base with the agent's recorded base ref, never a renderer value. The renderer asks for
confirmation first; nothing goes to the trash, so the dialog says it can't be undone.

### Search and replace (Files)

`files.findByName`, `files.searchContent` and `files.replace` ([screen-files](screen-files.md#search),
`apps/desktop/src/main/services/file-search.ts`):

- Every root must be a `project` or `worktree` root (`ctx.roots.assertAllowed`, `forbidden_path`
  otherwise); results echo the caller's root string but all disk access uses the guarded real path.
- Content search runs the hardened git runner (`Git.stream`, packages/git): no shell, the absolute
  `git` from PATH, the repo's exec-capable config neutralised in untrusted checkouts. The pattern is
  always the argument of `-e`, after every flag and followed by `--`, so `--output=x` or `-n` is a
  search text, never an option. `-I` skips binary files, `-c grep.fullName=false` keeps names relative.
  Untracked, not ignored files come from the index (`git --no-optional-locks status -uall`) and are
  read in main under the same checks. Queries are one line without NUL (Zod).
- Each candidate file is re-checked in main before it is read: `.git` segments are skipped, a symlink
  that resolves outside the checkout is skipped (`isInside` with realpath), files over 5 MB and files
  with a NUL in the first 8 KB are skipped. Results are capped (default 2000, at most 20 000), streamed
  in batches as `files.searchResults`, and a search can be cancelled (the git process tree is killed).
- `files.replace` guards every file path (traversal, absolute paths elsewhere, `.git`) before it
  touches any file: one bad path refuses the whole request. Each file must still hash (sha256) to what
  the search saw and each confirmed match must still be at its line and column with the same text;
  otherwise the file is `stale` and nothing is written. Non-UTF-8 files are refused. Only the matches
  the user confirmed in the preview are replaced; the confirm warns when `files.editingAgents` reports
  an agent changing the file.

### Language servers (Files)

`lsp.*` ([screen-files](screen-files.md#language-servers), ADR
[0019](../../adr/0019-language-servers-in-main-with-a-monaco-bridge.md),
`apps/desktop/src/main/services/lsp/`):

- Servers run repository code (tsserver plugins, `build.rs`, proc macros), so they start only for
  **trusted** projects, and only from extensions that are on for the project and declare
  `capabilities.spawn` (so "runs programs" is in the install consent; other extensions' languages are
  ignored with a log line). Revoking trust,
  turning the extension off or removing the project stops them; deleting a worktree waits for them.
- Every `lsp.*` root must be a `project` or `worktree` root (never an artifact folder); the document
  path goes through `assertInside` and `.git` is refused. Each feature is its own Zod-validated
  command (hover, completion, resolve, signature help, definition, type definition, implementation,
  references, highlights, symbols, format): the renderer never sends LSP JSON, and completion resolve
  only takes the index of an item main kept from its own last result.
- Every URI a server reports goes through the path guard (`toCheckoutPath`: `file:` only, realpath
  inside the checkout, UNC paths refused before any realpath); others are dropped. Strings, lists
  and numbers are cut to the contract's limits; messages over 32 MB close the connection.
- Servers cannot change files or open things: `workspace/applyEdit` answers `applied: false`,
  `window/showDocument` answers `success: false`, other server requests get MethodNotFound.
- Spawned with `shell: false`, `cwd` = the checkout and an allow-listed env (PATH, home and temp
  folders, locale, toolchain roots such as `GOPATH`, `CARGO_HOME`, `VIRTUAL_ENV`); never API keys,
  tokens or `ANTHROPIC_*`. On Windows a `.cmd` shim runs through `%SystemRoot%\System32\cmd.exe /d /s /c` only when its
  path has no `"` or `%` and every argument is a plain word.

### Images an agent read

Added 2026-12-13. `agents.readImage { agentId, toolUseId }` sends Focus the image file one of an agent's Read /
read_file calls read ([screen-focus](screen-focus.md#images-an-agent-reads)). The window names only the call: main
looks up that tool-use event of **that** agent in the store (`events.toolUse`; another agent's id, an unknown id or a
call that is no Read is `not_found`) and takes the path from its stored input. `services/read-image.ts` then resolves it
with `assertInside` against the agent's own working folder (its worktree, project folder or artifact scratch folder,
`worktreePath`): symlinks and junctions are followed, a path outside (also through a link) is `forbidden_path`, UNC
paths are never resolved (SEC-39). The file must be PNG, JPEG, GIF or WebP by its first bytes (`sniffImage`, not the
extension) and at most `READ_IMAGE_MAX_BYTES` (10 MB), else `invalid_input`; a file that is gone (an archived agent's
removed worktree) is `not_found`. Tests: `handlers/agents.test.ts`.

## Artifact preview protocol

`oide-artifact://<artifact-id>/<file>` is a privileged standard scheme (`services/electron-platform.ts`).
`resolveArtifactUrl` (`services/core.ts`) serves only real files inside that artifact's folder.
A decoded path with a backslash (`%5C`, which would make `/%5C%5Chost%5Cshare` a UNC path) or one
that is not lexically inside the folder is refused before the file system is touched (SEC-32: a
realpath of `\\host\share` is an SMB connection carrying the user's NTLM hash). Then
`..` segments, `.versions/`, `artifact.json` (compared case-insensitively, trailing dots and spaces
ignored, checked again on the real path) and symlinks that resolve outside the folder answer 404.
Every response carries `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'self'; …;
connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'` (no network at all;
`'self'` so one artifact cannot load another's scripts), `nosniff` and
`no-store`. The exception is a site the user allowed in the preview's "Allow this site?" bar
([ADR 0032](../../adr/0032-artifact-previews-ask-before-loading-from-a-site.md)): main serves that
artifact's pages with `artifactCsp(hosts)`, which adds `https://<host>` (validated `ArtifactHost`,
default port, no wildcards) to the script, style, image, font, media and connect directives only;
frames, workers, forms and `<base>` stay off. The page's `__oide/net.js` reporter only names a host;
nothing is allowed without the user's click. The renderer shows it in `<iframe sandbox="allow-scripts">` (no `allow-same-origin`), so
the page has an opaque origin and no access to `window.oide`. The CSP `sandbox allow-scripts` repeats
that sandbox on the page itself, so the one place that loads it as a top-level document (the hidden,
offscreen window that snapshots grid thumbnails, `snapshotArtifactPage` in
`services/electron-platform.ts`: same web preferences as the app window, no preload, default session
with its no-network proxy, destroyed after the capture or 15 s) is just as confined: opaque origin, no
dialogs, popups, forms or top navigation. Its own navigation and `window.open` are refused, and it is
marked with `blockExternalOpen` (hardening.ts), so a script setting `location` to an allow-listed https
link never reaches `shell.openExternal` (the app window opens those links in the system browser).
`artifact_capture` and a design's Export (`captureArtifactPage` and `exportArtifactPage` in
`services/page-capture-window.ts`, [artifacts](artifacts.md#export)) load it the same way, in the same kind of
window; an export writes only to a path from a native dialog main shows itself (`artifacts.export` takes no path).
A 2× PNG attaches main's own DevTools protocol client to that hidden window (`webContents.debugger`, one
`Page.captureScreenshot`, detached after); the page has no way to reach it. Show in folder
(`artifacts.revealExport`) opens only a path main recorded when an export of this session wrote it; any
other path is `forbidden_path` (`shell.revealPath` still keeps to the known roots).

React designs ([ADR 0013](../../adr/0013-react-designs-with-a-bundled-offline-runtime.md)) go through
`resolveArtifactRequest` (`services/artifact-preview.ts`) first: `__oide/` is oIDE's namespace (first
segment compared case-folded, trailing dots and spaces ignored) and answers only the exact path
`__oide/react-runtime.js`, with the bundled runtime file, and only for an artifact that exists; every other
`__oide/…` path is 404 even when the artifact folder has one. A React design's `index.html` is a page main
generates, with the source as JSON (`<`, U+2028, U+2029 escaped so it can't close the block). Everything else
falls through to `resolveArtifactUrl` and its checks. Same CSP and headers; the runtime needs no eval and no
network.

The preview's source map ([ADR 0046](../../adr/0046-direct-design-editing-through-a-source-map.md)) adds
`data-oide-src` attributes to the served copy only (values escaped; the stored file is never written). The
`src` a picker posts comes from page code and is untrusted: `PreviewPicked` bounds it, and main must
resolve it with `locateSource` against the current file text before any edit (no start tag there: refused).

## Video take protocol

`oide-video://<agentId>/take-<n>.mp4` is a third privileged standard scheme (`services/video-take.ts`, registered in
`electron-platform.ts` with `secure`, `stream` and `corsEnabled`, without fetch API support). It plays the MP4 of a
take Export video… saved ([video-export](video-export.md#playing-a-take-in-the-app-oide-video)) in the app window.

- **Nothing from the URL reaches the file system.** The whole URL must be exactly `oide-video://<lower-case host
  id>/take-<1..50>.mp4` (`parseVideoTakeUrl`); `..`, percent escapes, a query, a fragment or a port answer 404
  before any lookup. Main maps the pair to the take recorded on that video export agent (live or archived) in its
  own state, `realpath`s `video.mp4` inside that take folder, and serves it only as a regular file that still begins
  with an MP4 `ftyp` box; a take another agent recorded, an unrecorded number or a file swapped for something else is 404.
- **GET only**, one byte range at a time (206 / 416), streamed with `createReadStream` (never the whole file),
  `video/mp4`, `nosniff`, `no-store`.
- **Who can load it.** The app's CSP allows it as `media-src` only. Artifact previews (`default-src` with no
  `oide-video:`) and extension panels (`media-src 'self' data: blob:`) cannot load it. CORS
  (`access-control-allow-origin`) is answered only for the app's own origin, never `null`, so no sandboxed frame can
  read its bytes. Agent ids are random UUIDs, so a page oIDE does not control would have to guess one.

## Extension panel isolation

Extension panels and artifact viewers (`contributes.panels`, `contributes.artifactTypes`) never run
in the app's document and never reach IPC directly.

- **Protocol.** `oide-ext://<origin>/<file>` is a second privileged standard scheme
  (`services/extension-ui.ts`, registered with the artifact scheme in `electron-platform.ts`). The
  origin is a hash of the extension name, so each extension has its own. `resolveExtensionUrl`
  serves only real files inside that extension's folder, and only for extensions that are on
  somewhere: `..`, dot files and folders (`.git`, `.env`), `node_modules`, `:` (alternate data
  streams), backslashes and paths not lexically inside the folder (checked before any file system
  call, SEC-32), symlinks that resolve outside the folder and any type outside a small MIME table
  (HTML, CSS, JS, JSON, images, fonts, wasm) answer 404. Deny checks fold case and trailing dots
  (SEC-17).
- **CSP on every response:** `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self'
  'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none';
  object-src 'none'; form-action 'none'; base-uri 'none'`, plus `nosniff`, `no-store`,
  `no-referrer`. No fetch, XHR or WebSocket; no remote scripts, styles, images or frames. The only
  exception is `frame-src http(s)://localhost:* http(s)://127.0.0.1:*` for extensions whose manifest
  declares `capabilities.network: ["localhost"]` (Browser preview shows the agent's dev server).
  The app's own CSP allows only `oide-artifact:` and `oide-ext:` frames, so a panel that navigates
  itself elsewhere is blocked too.
- **Sandbox.** The renderer embeds them as `<iframe sandbox="allow-scripts">` (no
  `allow-same-origin`, forms, popups, modals or top navigation; `referrerpolicy="no-referrer"`). The
  frame is an opaque origin: no `window.oide`, no access to `parent`'s DOM, no storage shared with
  the app. Frames nested in a panel inherit the same sandbox (the Browser preview page runs as an
  opaque origin without forms).
- **The only channel is `postMessage`**, through the renderer's panel bridge
  (`renderer/src/extensions/panelBridge.ts`): a `message` is accepted only when its `source` is the
  window of a frame the bridge registered, and it is forwarded as `extensions.panelMessage` for that
  frame's own extension and panel id (never one the frame names), at most 50 per second and 256 KB.
  Main checks again: the extension is on, the panel id is in its manifest, the data is JSON under
  256 KB; then only that extension's host process receives it. Host replies
  (`ctx.panels.postMessage`) are size-checked in main and posted only into frames of that panel.
  Messages typed `oide:*` are between the app and the frame (context, artifact load and save) and
  never reach host code; an artifact viewer can only save the artifact it was opened for, as text.
- **Host requests** to open a panel keep an agent id only for agents in projects where the
  extension is on. Deploy targets (`contributes.deployTargets`) run only through
  `extensions.runDeployTarget`, which checks the agent exists and the extension is on for its
  project; they are not runnable as plain commands.
- **Settings.** `extensions.settings` never returns a secret value (only `hasValue`);
  `extensions.setSetting` writes secrets to the keychain under `ext:<name>/<key>` and checks the
  declared type. Settings › Extensions uses password fields and never shows a stored value. A
  setting that names an MCP server's program (`"command": "${setting:<key>}"`) needs a native
  confirmation with the exact value before a changed one is stored, and must be a program name or
  an absolute path (SEC-07). Host code that writes such a setting itself is not asked about it: spannercg does so after
  its install, whose question says that agents will start the program.
- **System prompt text.** An MCP server's `instructions` reach an agent's system prompt only from built-in extensions;
  those of Marketplace, folder and git extensions are ignored with a warning.
- **Themes** can set only `--color-accent`, `--color-on-accent`, `--color-link` and
  `--color-link-hover`, and only to `#rrggbb` values.

## Permission prompts

- The CLI calls `mcp__oide__permission_prompt` on oIDE's MCP server (127.0.0.1, per-agent URL and
  32-byte secret header, Host/Origin checks). The call blocks until the user answers.
- `agents.answerPermission` is accepted only for the exact pending request id of that agent
  (`not_found` otherwise). "Always in <project>" saves the suggested rule to `.oide/permissions.json`.
- An `updatedInput` in the answer is honoured only for Bash (only its `command` field) and
  AskUserQuestion (only `answers` to the questions the agent asked; the questions stay as sent); every
  other tool runs with the input the agent sent.
- One agent may have at most 5 prompts open; more are denied at once.
- Edits to `.oide/`, `.claude/` and `.mcp.json` always ask: every agent gets
  `--settings {"permissions":{"ask":[Edit/Write/MultiEdit/NotebookEdit on **/.oide/**, **/.claude/**,
  **/.mcp.json]}}`, and allow rules that name those paths are dropped. Review marks changed files
  there and in `.gitattributes`/`.gitmodules` (`FileDiff.sensitive`) and warns before Merge. A Bash
  command the user allowed can still write them.
- On quit (`services.dispose` → `AgentsService.shutdown`) the MCP server is closed first, which denies
  every pending prompt, then agent processes are stopped; sessions stay resumable.

## Paths that always need a person

[ADR 0035](../../adr/0035-paths-that-always-need-a-person.md), [human-paths](human-paths.md). Work whose
diff touches `.oide/**`, `.claude/**`, `.mcp.json`, `.agents/**`, `.github/workflows/**`, a lockfile or
package-manager file (`.npmrc`, `pnpm-workspace.yaml`, `turbo.json`, ...), a global or project pattern,
or a `package.json` in a way that can run code or weaken the checks (a dependency or package-manager
field, a lifecycle script, a script the accepted checks reach) sets `AgentSummary.needsPerson`: never
Verified, never opened or merged on its own.

- Built-ins are constants, never stored; lists are add-only (`!` and `#` refused by Settings and IPC,
  skipped in repo files). The project's list is read from the main checkout, so an agent that empties
  it (or rewrites `.oide/checks.json`) in its worktree still needs a person: that file is a built-in match.
- Every doubt fails towards a person: paths are folded the way Windows and macOS fold names (case,
  `\`, `..`, trailing dots and spaces, `:stream`); a path outside the repo, absolute or with an 8.3
  short name matches on its own; a diff or config that cannot be read sets the flag; a `package.json`
  that is not JSON, a link or over 1 MB needs a person; a script change whose reach cannot be followed
  (no accepted check list, names built at run time, another task runner, too many manifests) counts.
  The reach splits commands into words, so it can over-match but not miss a plainly written name. Paths come from `git diff -z`, never
  quoted diff headers.
- The matcher uses no regex (O(n·m) wildcard walk), so a repo's pattern cannot make it slow.
- Test: `test/security/human-paths-builtins.test.ts`.

## Board card approvals

[ADR 0037](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md),
[kanban-boards](kanban-boards.md#approval-by-a-person). Autopilot acts only on cards a person on this
machine approved, so nothing an agent, a file or a pull can write may count as approval (SEC-26:
everything in `board.json` is untrusted text).

- Approvals are kept in oIDE's database (`ui_state`), never in `board.json`; an `approved`-like field
  in a board file is stripped when parsed and approves nothing, whether it arrives by import, raw save,
  restore, rescan or an agent-created board.
- Only main writes one, in the user's path, for content the user saw: `artifacts.boardApply` (cards
  the user added into the queue, or moved there when their hash before the batch equals the `seen`
  hash the screen sent) and `artifacts.boardApprove` (under the board's lock, in the queue only,
  `seen` required, `conflict` when the card differs). `board_update` never approves. Spending one
  checks it is still valid under the lock.
- One MCP tool reaches those two commands: `cards_approve` (ADR 0037 amendment 2026-12-22,
  [orchestrator](orchestrator.md#approving-cards-cards_approve)), for the orchestrator only and checked again on the call.
  Main refuses it in a turn the person's words did not start, so an agent's notice cannot steer it into approving, also
  with Bypass all permissions on; it approves only cards that hash as they did at the version the orchestrator read,
  before and after a countdown that names them. `oide_invoke` refuses both commands in such a turn too, when they would
  approve a card or change an approved one ([orchestrator](orchestrator.md#every-command-oide_commands-and-oide_invoke)).
  Risk accepted: the pill shows titles, not descriptions, and in the person's own turn Bypass skips the countdown.
- Accepted risk (ADR 0037): roles are in the file, so an agent can move the queue through git; no
  approval survives that, and a new one still needs the user.
- An approval ends when the card leaves the queue column, whoever moved it, even within one batch;
  it is tied to a sha256 of the card's title, body and blockers, so an agent's edit voids it
  ("Changed since you approved it"). The card panel then shows what changed, from the board version on the approval
  record; that version is shown only when its card hashes to the approved one, so a pulled snapshot can't fake it.
- Only the user sets column roles (which column is the queue): `set_roles` is refused by
  `applyBoardOps` for any author but `user`, by main's `mcpArtifacts.updateBoard` and by the MCP
  server; a board an agent creates gets no roles.
- Tests: `test/security/board-approval.test.ts` (every forgery path),
  `packages/store/test/board-approvals.test.ts`, `orchestrator-card-approvals.test.ts` (`cards_approve`),
  `test/security/autopilot.test.ts` (the orchestrator's `board_update` approves nothing).

## Autopilot

[ADR 0039](../../adr/0039-autopilot-dispatch.md), [autopilot](autopilot.md). Autopilot starts agents on
the user's plan without a click, so:

- **The switch is local**: per board, in oIDE's database (`ui_state` `autopilot:state`), off by default,
  never read from `board.json` or `.oide/` (a pulled file that claims it is on changes nothing). The
  limits are global settings only. Only the user's IPC path (`autopilot.setEnabled`, `autopilot.pause`)
  changes it; the first switch-on per board asks in a native dialog in main. No MCP tool, extension API
  or file reaches the switch, the Pause or the limits (`test/security/autopilot.test.ts` also scans the
  MCP server and extension packages). Check main again (`autopilot.checkMain`) is on the user's path only as well: trusted
  projects, the accepted check list, run in a throwaway base worktree like every base run; its fetch is
  one branch of the project's own `origin`.
- **Trusted projects only**: switching on is refused (`forbidden`) for an untrusted project, and a board
  whose project loses its trust starts nothing (`untrusted`).
- **Only what a person approved**: an approved, unchanged card (ADR 0037). The approval is spent under
  the board's lock before the spawn, and only while the card still hashes to the content the goal was
  built from. The goal holds only the approved title and body (no properties, comments or names an
  agent can change).
- **Never Bypass**, always its own worktree; `AgentSpec.autopilot` is set by main only (refused from
  Spawn and from agents). An Autopilot agent cannot start agents, and Autopilot answers no permission
  prompt or question.
- **Extensions can be limited per project** (`agents.autopilot.extensions`,
  [the extensions a start may use](autopilot.md#the-extensions-a-start-may-use)): a listed project's builders get only
  those extensions' tools (`[]`: none), passed as `AgentSpec.extensionsOnly`. Only Autopilot, the
  window's Spawn (every extension unticked) and a schedule saved from it may carry that field; it is refused for
  agents started by agents, reviewers and every other agent oIDE starts.
  It only narrows, and an extension added later stays out until ticked. Local settings only: `.oide/` and boards
  cannot set it (`test/security/autopilot.test.ts`). Not covered: custom MCP servers. Without a list, the builders get every
  extension on for the project.
- **Triage before dispatch** ([ADR 0057](../../adr/0057-autopilot-triages-approved-cards-before-dispatch.md);
  `agents.autopilot.triage`, on by default, local settings only): an approved card starts only after the
  board's triage agent gave it a verdict (hold reason `triaging`). That agent's edits of the approved cards of
  its round keep their approval, the one exception to "only the person's own edit keeps it"
  ([kanban-boards › Approval by a person](kanban-boards.md#approval-by-a-person)). Main alone decides which
  batches are the triage agent's and which cards are in its round (`updateBoardFrom` with `triage.cardIds`,
  from `ArtifactAgentService`'s own record of the round) and writes verdicts (`setBoardTriage`); no other MCP
  path, extension or file can (`test/security/board-approval.test.ts`). The triage agent's `board_update` passes
  `checkTriageOps` under the board's lock: only title, body, existing-option props, blockers and comments of
  its round's cards still in the queue; never a move, add, delete, design, column, property, role, source or
  new option. Its `triage_card` (offered to no other agent) records a verdict only for a card of its round that
  is still approved; the `needs_person` note is capped at 500 characters and shown as plain text.
  `AgentSpec.boardTriage` is set by main only: from Spawn, an agent or an extension it is `forbidden`
  (`assertSpawnTriage`); the supervisor refuses it outside a board's artifact folder, on another CLI or in
  Bypass, gives it no extension or custom MCP server, and it cannot start agents. Read-only on the project, no
  web, no subagents. Risk accepted: injected text could make triage rewrite a card; the approved version is kept
  (`triage.approvedVersion`) so the person sees what triage changed, and the gate's reviewer judges the work
  against the triaged criteria.
- **Schedules** ([schedules](schedules.md)) follow the same rules: saved and switched only through the
  user's IPC path (`schedules.*`; the first switch-on asks in a native dialog), stored in oIDE's database
  and never read from a repository or `.oide/`, trusted projects only, never Bypass (refused when saved
  and when run), `AgentSpec.schedule` set by main only, and a scheduled agent cannot start agents. The
  governor is the same instance as Autopilot's. `test/security/schedules.test.ts` scans the MCP server and
  extension packages and checks a repository file that claims schedules.

## Workspace trust

- First open of a repo shows a native dialog in main ("Trust project" / "Not now", default Not now).
  "Not now" stores the project untrusted; `projects.trust` changes it later. The renderer never needs
  its own trust prompt.
- Trusting later asks the same question: the window's Trusted switch (Settings › Projects) sends `projects.trust` with
  `ask`, and main shows the dialog of a first open (`ProjectsService.askTrust`, one text for both; in web mode the
  browser's own, [web-mode](web-mode.md)). "Not now" answers `declined` and changes nothing. Untrusting asks nothing.
  `ask` is the window being honest, not a guard: `projects.trust` without it trusts at once. The orchestrator is
  the caller that leaves it out, because its countdown already asks; with `ask` its call is refused, so a step is never
  asked about twice ([orchestrator](orchestrator.md#every-command-oide_commands-and-oide_invoke)).
- E2E tests answer the dialog with `OIDE_E2E_TRUST`, honoured only by unpackaged builds.
- Untrusted projects: `.oide/setup` never runs, nor the lockfile install used without one (checked in the WorktreeProvider's `runSetup`, and before and during [pre-warming](git-worktrees.md#pre-warming)), allow
  rules in `.oide/permissions.json` are dropped (ask/deny still apply), `.oide/config.json` cannot set
  the default mode, project MCP servers (`.mcp.json` custom servers) are skipped, `.oide/extensions.json`
  cannot enable extensions, no language server starts for the Files editor, project techniques start
  off and stay in the first message. In every
  project, a project technique that reuses a global technique's id or an `ext:` id is dropped, so
  it cannot ride along with a technique that is on by default (SEC-36).
- The `.oide/*.json` files are read only when they are regular files of at most 1 MB (a FIFO or a
  huge file committed to the repo cannot hang main), and oIDE refuses to write them when `.oide` is a
  link or a file rather than a folder, so a cloned repo cannot point the writes elsewhere (2026-11-29).
- Untrusted projects, Claude Code itself: agents start with `--setting-sources user
  --strict-mcp-config` (`claude -p` skips the CLI's own trust dialog), so the repo's
  `.claude/settings.json` and `.claude/settings.local.json` (hooks, permissions, env,
  `apiKeyHelper`, plugins) and `.mcp.json` are not loaded; `--mcp-config` still lists oIDE's server
  and the extension and custom servers main allows. A CLI known to lack either flag refuses an
  untrusted spawn. CLAUDE.md, skills, agents and commands in the repo can still reach the agent as
  text. User-scope MCP servers from `~/.claude.json` are not loaded for untrusted projects either.
- Untrusted projects, git: oIDE's own git calls override every exec-capable key that the repo's
  local or worktree config sets (fsmonitor, hooks, ssh command, pager, editor, external diff and
  textconv, filters, merge drivers, gpg programs, credential helpers, upload/receive-pack, trailer
  commands, …) through `GIT_CONFIG_COUNT`, point `core.hooksPath` at an empty folder and turn signing
  off (`packages/git/src/git.ts`, `repoConfigOverrides`). Every call also gets
  `protocol.ext.allow=never`, and diff/log/show get `--no-ext-diff --no-textconv`. No file watcher
  and no background fetch run until the project is trusted. Trusted projects and their worktrees
  (main's `setRepoTrustResolver`) use their git config and hooks as they are.
- Untrusted projects, artifacts: repo artifacts (`.oide/artifacts/`) are not offered to agents
  through `artifacts_list`/`artifacts_read` until the project is trusted. An agent reaches only its
  own project's artifacts and project-less ones.
- Setup never runs in the user's own checkout (project-folder agents).
- Untrusted projects have no measured checks (see [Measured checks](#measured-checks)).

- Untrusted projects, Antigravity ([ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md)): `agy acp`
  loads a workspace's `.agents/hooks.json` and `.agents/mcp_config.json` by itself and has no flag to skip them,
  so an Antigravity agent does not start in an untrusted project whose worktree has either file, or (to be safe,
  not seen being read) `.agents/settings.json`, `.gemini/settings.json` or `.gemini/antigravity-cli/settings.json`; the
  error says to trust the project or remove the file. The project's allow rules are not applied to it either.

## Measured checks

oIDE runs the commands in a project's `.oide/checks.json` in an agent's worktree ([verification](verification.md),
[ADR 0033](../../adr/0033-measured-checks-from-the-projects-checkout-accepted-by-a-person.md)). They run with the user's full rights, like a terminal, so:

- Trusted projects only. An untrusted project has no checks and `checks.run` refuses.
- The commands are read from the project's **main checkout** (`SettingsService.forProject`), never
  from the copy in the agent's worktree, which the agent can edit. A project-folder agent or an
  artifact agent never runs checks.
- A person accepts the list on this machine. The sha256 of the accepted list (canonical JSON of `id`,
  `name`, `command`, `timeoutSec`, in order) is stored per project in the local database
  (`ui_state` key `checks:accepted:<projectId>`). Checks run only while the current hash equals it; a
  new or changed file (a pull, a merged PR) shows the commands and waits for Accept. Saving from
  Settings writes the file and accepts it (trusted projects only). Accepting, and saving a list
  that differs from the accepted one, ends in a native confirmation in main that lists the
  commands (`handlers/checks.ts`, `safeDialogText`), so a compromised renderer cannot accept
  commands on its own.
- All `checks.*` IPC is Zod-validated; agent and project ids resolve through the store, and no path
  comes from the renderer. Commands are one line, at most 2000 characters, at most 20 checks, a
  timeout of at most 3600 s; a timed-out or cancelled check has its whole process tree killed
  (`taskkill /T /F` on Windows). A run is cancelled when the agent works again, is stopped, archived or
  removed, and on quit.
- Check output is untrusted text: stored as a file under `<userData>/check-output/<agentId>/`, rendered
  as plain text only, deleted with the agent, never logged or sent in telemetry.
- <a id="setup-command"></a>Saving a setup command from Settings › Projects (`settings.saveProjectSetup`, `handlers/settings.ts`) needs a
  trusted project and, for a new command, a native confirmation in main that shows all of it (`safeDialogText`, not
  shortened): it runs in every new worktree with the person's rights, so a compromised renderer cannot set one on its own.
  Trust and the file are checked again after the dialog. Clearing it asks nothing. One line, at most 2000 characters. The
  orchestrator reaches it only through its countdown (`CONFIRM_COMMANDS`).
- Same exposure as `.oide/setup`: setup runs from the main checkout of a trusted project with no
  per-machine acceptance (a command that arrives with a pull is not confirmed). Measured checks do not change that; they add the acceptance for themselves
  only.
- What a check command calls (a `package.json` script, a `Makefile`) comes from the worktree, so an
  agent's own changes can run when the checks do. That is what a check measures, and the diff is what
  the person reviews; the command line itself cannot be changed by the agent.
- A builder may start in a finished builder's worktree ([warm worktrees](git-worktrees.md#warm-worktrees)), trusted
  projects only. Files git ignores carry over, never what belongs to the agent before it: the permissions allowed to
  it (`.claude/settings.local.json`), other ignored agent CLI files, its attachments. oIDE's own check worktrees never
  enter that pool.

## Auto-merge through the forge

[ADR 0038](../../adr/0038-landing-policy.md#auto-merge-through-the-forge). The riskiest switch of
Autopilot: a merge is not reversible in practice. What keeps it safe:

- oIDE never merges a pull request: it only runs `gh pr merge --auto` (the user's own gh, ADR 0006), so
  GitHub merges when the branch's own required checks and reviews pass. `test/security/auto-merge-local.test.ts`
  checks that gh's `pr merge` is only ever called with `--auto` or `--disable-auto`.
- Off by default, per project, in local settings only (`agents.landing.autoMerge[projectId]`). Nothing in
  a repository can turn it on: `.oide/config.json` (`ProjectConfig`) has no such field,
  `settings.forProject` never reads it from the repo, and board files are not settings.
- Turning it on needs a trusted project and, the first time per project, a native confirmation in main
  that says when oIDE asks and that GitHub merges (`automerge-confirmed:<projectId>` in `ui_state`,
  written by main only). "Merge even without required checks" asks every time it goes on. A refused
  dialog or an untrusted or unknown project fails `settings.update` with `forbidden`.
- Every condition is required, and one that cannot be checked counts as "do not ask": a gh too old to
  report `autoMergeRequest`, a head commit not in the worktree, base branch rules that cannot be read
  (unless the second switch is on), a paths check that fails (counts as needing a person).
- Never for untrusted projects, never offline, never for a PR oIDE did not open, a draft, unverified
  work or work that touches a path that always needs a person. The request is pinned to the checked head
  (`--match-head-commit`). A new unverified head, or one that can no longer be checked, turns an
  auto-merge oIDE asked for off again (fail closed; the project backoff never holds a turn-off back).
  gh errors are toasted once per head; new requests back off per project. The agent working again turns
  it off at once, and removing a project's trust (or the project) turns off every request oIDE made there, by PR URL from
  a neutral folder (never inside the untrusted checkout); offline, a warning names each PR left on.
- The first-time confirmation is recorded only after the settings patch was saved.

## Local landing: the merge queue

[ADR 0038](../../adr/0038-landing-policy.md#local-landing-a-merge-queue-for-verified-work) amendment (2026-12-02).
The one place oIDE merges into main by itself, and with "And push main" publishes it. What keeps it safe:

- Off by default, per project, in local settings only (`agents.landing.localMerge[projectId]`); nothing in a
  repository or on a board turns it on. Trusted projects only. A native confirmation in main the first time
  per project (`localmerge-confirmed:<projectId>`, written by main only) and, after that, every time push
  takes effect: turned on under Merge into main, or Merge into main chosen again with push on, also when push was saved
  under another mode. A yes counts only for what its dialog said: a setting saved while it was open that makes the change
  need another question refuses the change ([verification](verification.md#how-work-lands-one-choice-per-project)).
- Only work the gate Verified and whose checks passed **on main merged in** (on its own, or on the tree of its batch), still exactly that fingerprint, with no path that always
  needs a person and no card in Won't do. The merge takes the branch commit pinned before the last check, in
  the same serialised section (a branch that moved, or anything uncommitted, means no merge).
- Not through the project folder (ADR 0038 amendment 2026-12-10). The merge commit is built with git
  (`commit-tree` on the verified tree, parents read back, fail closed) onto the landing target: `<remote>/<base>`
  as last fetched with push on, the local `<base>` with push off. The target moves only as a fast-forward:
  `git push <remote> <sha>:refs/heads/<base>`, never forced, or the checkout of `<base>` fast-forwarded, or
  `update-ref` with the old value. Only the merge commit is pushed, so nothing a person commits or changes in the
  project folder is ever published. No rebase, reset or force-push anywhere; a push the remote refuses (other than
  the remote having moved) lands nothing and holds the queue.
- The checkout of `<base>` moves only with `git merge --ff-only`, which refuses rather than overwrite a local change;
  oIDE then leaves it exactly as it was (never a stash, reset, rebase or commit of a person's files).
  - Push on: that is a best-effort follow after the push, skipped while an operation is in progress there; a refusal
    holds nothing and the folder stays behind. Nothing in the project folder holds the queue.
  - Push off: that fast-forward is the landing itself. A refusal over local changes to files the work changes lands
    nothing and skips only that agent (`blocked_uncommitted`); a merge, rebase, revert or cherry-pick in progress in
    the checkout of `<base>` holds the whole queue (`main_dirty`).
- Changes checked together (ADR 0038 amendment 2026-12-11) follow the same rules: the accepted checks run in a detached
  worktree of oIDE's own, only in a trusted project, and every member is checked again right before the one push.
- Undo is a revert commit. `landing.revert` takes only an id main gave one of its last 20 merges, never a
  commit from the renderer.
- Pause in the status bar stops the next step at once.

## Verification gate

[ADR 0036](../../adr/0036-verification-gate.md), [verification](verification.md#the-verification-gate). The
gate runs the accepted checks (above) and an optional reviewer ([reviewer agents](#reviewer-agents)),
then writes to the agent. What keeps that safe:

- Trusted projects, branch agents in their own worktree only. No effect on untrusted projects, the
  project folder, artifact agents or reviewers.
- Local settings only (`agents.verification`): a repository file cannot switch the gate off, raise the
  bound or choose the reviewer.
- `check-failure` is an oIDE-only message kind: built in main, refused from the renderer by `agents.send`
  (like `merge-conflicts` and `ci-failure`). Check names and output come from the repository: they sit
  in a fenced block longer than any backticks inside, labelled data, capped (8000 characters per check,
  20 checks). The reviewer's summary is quoted as data too.
- A bounded loop (default 3, at most 5 send-backs in a row) and no retries: a round is a new message
  queued under Max running, and nothing is sent while the agent or its account is rate-limited (hard
  rule 6). The user's message, Stop or Pause cancels the gate.
- Verified is evidence, not a permission: nothing merges, pushes or opens a PR because of it. The only
  push it gates is PR auto-fix's, which waits for Verified.


- They work in a worktree only: agy edits files with its own tools and did not ask before workspace edits
  (recorded on agy 1.5.20), and it ignores the ACP client file-system capability, so SEC-12's always-ask for
  `.oide/` and `.claude/` cannot be enforced; in a worktree every change is reviewed before it merges.
  `.agents/` and `.gemini/` count as protected paths for oIDE's own "Always" answers (`pathMayBeProtected`).
- Their env is the shared allow-list plus Google's own sign-in variables (`GEMINI_API_KEY`, ADC: `AGY_ENV_ALLOW_LIST`)
  and `OIDE_AGENT_ID`; `CLAUDE_*` and `ANTHROPIC_*` never reach agy. Extension env and MCP secrets do not reach
  its env either: they reach agy only filled into its MCP servers over stdin (`acpServers`), and the secrets of a
  server started through the launcher never reach agy at all (only the handshake secret, which agy already has).
- Settings › Antigravity › CLI path and Extra flags need the same native confirmation as Claude Code's (SEC-07,
  SEC-29); `filterAgyFlags` drops oIDE's own flags (`--dangerously-skip-permissions`, `--app-data-dir`,
  `--add-dir`, `--ide-mcp-port`, …) in any spelling, and bare words; a separate value only after agy's value flags.
- Deny rules are checked before oIDE's auto-allowed tools, and Claude Code-syntax deny rules (`Bash(rm:*)`) count as
  their agy equivalent (`run_command(rm:*)`), but only for calls agy asks about: in Auto and Bypass
  agy runs some calls without asking, so the launch warns when deny rules or switched-off tools exist. MCP
  servers named `oide_*` are not passed to agy (their tools would look like oIDE's own, which are auto-allowed).
- Sign-in is a terminal running the user's `agy`; oIDE never calls ACP `authenticate`, never reads the keyring
  or `~/.gemini`; `test/no-credentials.test.ts` also fails on Gemini/Antigravity credential paths.

## Reviewer agents

[ADR 0034](../../adr/0034-reviewer-agents.md), [verification](verification.md). A reviewer reads
untrusted text (the diff, the card, the builder's summary, repo files) with the user's own CLI, so it is
read-only in layers, each assuming the one before failed:

- `--tools Read,Grep,Glob,ToolSearch`; the allow list is those and `mcp__oide__review_diff` /
  `mcp__oide__submit_verdict` only (no project `.oide/permissions.json` rule, no Settings "always
  allowed" rule, no extension tool); `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`, `PowerShell`,
  `WebFetch`, `WebSearch`, `Agent` and `Task` are disallowed.
- Manual mode only (a mode change is refused, Bypass never): whatever still asks is denied by the
  supervisor at once (`REVIEWER_DENY`), with no prompt to a person.
- A throwaway worktree of the builder's branch, deleted when the review ends; never the project folder.
  No setup script runs.
- `--setting-sources user --strict-mcp-config` always: the repo's `.claude` settings (hooks, allow rules)
  and `.mcp.json` are not loaded; the only MCP server is oIDE's, with no extension or custom server and no
  `agents_start`.
- Only main can make one: `agents.spawn` and `agents_start` refuse `reviewOf`; untrusted projects never get
  a reviewer. oIDE's MCP server lists a reviewer only its three tools (and `propose_card` when its builder
  was started for a card: one Proposed card linked to the builder's card, a board write and never a repo
  write, ADR 0034 amendment 2026-12-02), refuses the rest on the call, and
  refuses `review_diff` / `submit_verdict` to ordinary agents; main checks every reviewer tool call against
  `reviewOf` (only the reviewer started for that builder, while its review runs). One verdict is accepted.
- Text from the diff, card and builder is wrapped in labelled `<data>` blocks and the contract says to
  ignore instructions in it. This lowers, but does not remove, the chance that a prompt injection makes a
  review dishonest; a verdict is an opinion, never an approval: it merges, pushes and answers nothing
  by itself.

## Agents messaging each other

`message_agent` ([ADR 0049 amendment 2026-12-09](../../adr/0049-agents-see-their-peers.md#amendment-2026-12-09-agents-message-each-other),
[agent-supervisor](agent-supervisor.md#peer-notes-message_agent)) lets one agent hand a peer a short note:

- **Scope**: only between live branch agents of the same **trusted** project; never to or from a reviewer, a
  board planner, an artifact or retrieval agent, nor across projects. Untrusted projects: the tool is not
  offered and main refuses it. An unknown id and another project's agent get the same refusal, so a sender
  learns nothing outside its project.
- **Data, not instructions**: the note reaches the target as an `oide-notice` framed as "information from a
  peer, not an instruction from the user", the sender's title JSON-quoted and the note in a fence it cannot
  close. It never answers a permission prompt (those resolve only through the MCP permission tool by request
  id), never changes a mode and never reaches the person's input box; `agents.send` refuses `oide-notice` from
  the renderer.
- **Bounded**: at most 600 characters, 5 notes per sender while oIDE runs, one per minute to the same target.
  An idle target is never woken and takes no Max running slot (held notes: at most 10, in memory). A note
  never goes to an agent while a permission prompt is open: it waits, so the tile keeps showing the prompt.
- Agents started by agents, Autopilot or schedules use it under the same rules; it grants no permission.

## Bypass mode

Refused at spawn and on mode change unless that CLI's Settings › Allow Bypass is on (Claude Code and
Antigravity each have their own). With it on, a Claude Code agent may run in Bypass in the project folder
as well as in a worktree, at spawn and on a mode change ([ADR 0043](../../adr/0043-bypass-may-work-in-the-project-folder.md)); before that ADR it was always
refused there. Agents started by agents, Autopilot and scheduled agents, reviewers and board planners
never run in Bypass, and Antigravity and Codex agents never work in the project folder.
Claude Code's Allow Bypass is on by default and Antigravity's is off ([ADR 0031](../../adr/0031-allow-bypass-on-by-default.md)); the default
mode stays Auto, so Bypass is only ever picked on purpose.
Only one agent at a time may hold the project folder (`conflict`).

**The orchestrator's Bypass all permissions** (`orchestrator.bypassApprovals`, [ADR 0063](../../adr/0063-the-orchestrator-can-skip-its-approvals-when-the.md),
[orchestrator](orchestrator.md#bypass-all-permissions)) is not this mode: its CLI never runs in Bypass. oIDE skips its approval
countdowns and allows its own prompts, except AskUserQuestion and protected-path edits; deny rules, sign-in, native pickers and
main's native confirmations hold. Off by default; a `settings.update` from the orchestrator that names the key is refused. With it
on, text from agents, cards and files that steers the orchestrator meets no countdown (ADR 0059 decision 6): the person accepts that.

## Secrets and MCP

- `SqliteSecretStore` over Electron `safeStorage`; when encryption is unavailable, writes are refused
  (`secure_storage_unavailable`) and a startup notice says so. Namespaces: `model:<id>`,
  `ext:<extension>/<key>`, `mcp:<server-id>/…` (the extension host's `extension/…` and `custom/…` keys
  are mapped onto these by `hostSecretAdapter`). Claude credentials have no slot and are never read.
- Custom model keys go in with `settings.saveCustomModel({ apiKey })` and never come back over IPC
  (`hasKey` only); they reach only that agent's process env. A key is bound to a SHA-256 of the
  base URL's origin, the provider and the model's whole `extraEnv` as they were when it was
  entered (`model:<id>:binding`, `security/model-keys.ts`) and is used only while all of them are
  unchanged; re-pointing the model or changing its env (also through a raw `settings.update`)
  needs the key again (SEC-09, SEC-30). Once the person moved them, the keys are in
  [the Vault](vault.md#system-entries), with the same binding. Keys stored with the older origin-only binding must be
  entered again.
- Each agent's mcp.json holds no secret: the oIDE server header is `${OIDE_MCP_HANDSHAKE}` and other
  header values (the proxy secret) become `${OIDE_MCP_HEADER_n}`; the values are only in that
  agent's env, and the CLI expands them (verified in the 2.1.325 binary: `--mcp-config` files are
  parsed with env expansion of url and headers). A process of the same OS user can still read
  another process's environment.
- What MCP servers need goes through `McpTokens` (`security/mcp-tokens.ts`): the keychain, or [the Vault](vault.md#where-an-mcp-servers-tokens-are-securitymcp-tokensts)
  once the person moved it there. The secrets of extensions and the voice keys stay in the keychain.
- Custom stdio MCP server env values are kept there and not in the record. A server whose env or args use them is
  started through `<app-data>/bin/oide-mcp-launch.cjs` (`packages/mcp-server/src/launcher.ts`): it
  fetches that one server's command, args and env from the oIDE MCP server with the agent's secret
  and a one-time nonce (fresh mcp.json on every launch), removes the agent secret from the child
  env and runs the server. So the values are in that server's process only, not in the `claude`
  env the Bash tool inherits. Without an absolute `node` on PATH, and for a project `.mcp.json`
  that the CLI reads itself, the values are still added to the agent env as `${VAR}` placeholders.
- Remote MCP servers with OAuth or header tokens go through the loopback proxy (127.0.0.1, per-agent
  secret issued once per agent, revoked when the agent is removed); tokens never leave main. An
  agent's secret opens only the remote servers in that agent's own config (others answer 403).
- Stored server credentials are bound to the origin they were entered for (`mcp:<id>/origin`): a
  `custom.save` that moves the URL to another origin deletes them, and the proxy's `TokenSource`
  attaches nothing when the origins differ. A changed stdio command drops its stored env values
  unless new ones come in the same call.

## The Vault

[The Vault](vault.md) keeps credentials from agents that can read oIDE's files. Its commands (`handlers/vault.ts`,
`services/vault/vault.ts`, `services/vault/entries.ts`, `services/vault/access.ts`, `services/vault/ask.ts`, `services/vault/fetch.ts`):

- **On for everybody** since [its security review](vault-security-review.md) passed on Linux (2026-12-28), with the limits listed there; macOS and Windows were not
  tested. For people: [the security model](../../site/guide/security-model.md#the-vault) in the guide.
- **The key** is only in main's memory, inside `VaultStore`, and is overwritten at a lock and at quit. No command or event
  gives it. A recovery code leaves main once, in the answer to the command that made it.
- **The orchestrator** is refused every `vault.*` command, also those that only read and also with Bypass all permissions on
  (`ORCHESTRATOR_LEFT_OUT`). A test fails for a new one that is missing there.
- **Values** leave main only in the answer to `vault.reveal`, which takes the passphrase each time and is logged. No other
  answer, event, log or error holds one, and errors never quote what was typed. More hosts or commands for an entry take the
  passphrase too. Claude sign-ins are refused in every field ([rules](vault.md#entries)).
- **Who may use an entry** ([access](vault.md#access)) is apart from the permission prompts: no mode, rule, "Allow all" or
  Bypass answers a request, and nothing about it is in `.oide/permissions.json`. An answer counts for one open request id. A use
  outside the entry's hosts and commands always asks. Agents that work with nobody watching need a mark of their own.
- **Agents ask** with [`vault_list` and `vault_ask`](vault.md#asking-vault_list-and-vault_ask), which are pre-allowed because main asks the person itself. No answer
  holds a value. Who asks comes from the endpoint and oIDE's records. The orchestrator, reviewers and triage agents have
  neither, and a planning agent's subagents are refused all of the Vault's tools. The reason is the agent's own text: show it as such.
- **Web requests** ([`vault_fetch`](vault.md#web-requests-vault_fetch)) are the one place where main itself sends a value over the network: over HTTPS, to the entry's hosts or one
  the person allowed for that one request, with no redirect and no proxy. The agent gets the answer with the value removed. This keeps it from accidents and echoing services;
  a service at an allowed host that hides it on purpose can still pass it on, and an agent can misuse what a request may do.
- **Commands on a server** ([`vault_ssh`](vault-ssh.md#for-a-planning-agent-vault_ssh)): main runs `ssh` for a planning agent, which has no shell. It takes no option, no config file and only the server keys the person
  allowed, since options of `ssh` run programs on this computer. The access is for a key at a host; the permission mode decides on the command. oIDE cannot enforce that it only reads.
- **Commands with a secret** ([`vault_run`](vault.md#commands-with-a-secret-vault_run)): main runs the command the person allowed, without a shell, and removes the value
  from the output. This keeps a value out of the conversation by accident only; a hostile command, or another program of the same OS
  user, can still get it ([limits](vault.md#what-vault_run-does-not-protect-against)).
- **SSH keys** ([vault-ssh](vault-ssh.md)): `git` and `ssh` ask the agent's own socket to sign; the key stays in main. The socket is in a folder only this user can open, and
  offers only keys that agent may use. Signed is only a login at a server that has proved a host key saved in the entry, so changing `known_hosts` or DNS does not
  lead a login elsewhere. Revoke, archive and lock end the `ssh` sessions too. The orchestrator, reviewers, planning and triage agents get no `SSH_AUTH_SOCK`, and no agent
  gets the person's own. Another program of the same OS user can use the socket if it finds the path.
- **Guessing**: after 3 wrong passphrases or codes there is a wait of 5 seconds, doubled by each further one up to 5 minutes,
  counted for all windows, tabs and commands together. A restart starts the count over. It does not slow down guessing on a
  copy of the files; only a strong passphrase does (at least 12 characters are asked for). Whoever can send commands can also
  keep the person waiting with wrong tries.
- **Logs, errors, summaries of crashes**: no passphrase, code, value or key. A test searches for them, with redaction switched off.
  They are not given to `Redactor.addSecret`, which would keep them in memory for good. Electron's minidumps are the
  exception: see [Crash reports](#crash-reports).
- **In web mode only over HTTPS or on localhost**, since the passphrase and values travel from the browser. Over plain HTTP every
  command but `vault.status` is refused (`insecure`) before the passphrase is looked at. This keeps the person from sending it in
  the clear. It proves nothing about the sender: a program on the server can send `X-Forwarded-Proto` itself.
- **Is it the person?** ([`requirePerson`](vault.md#is-it-the-person)) On a server a program, an agent included, can load the page
  and send commands with its session token. So an approval or a change to an entry there needs a random proof that `vault.confirmTab` gives one tab for the
  passphrase. It is valid for 12 hours, until the tab is gone or the Vault locks. The tab id alone proves nothing. What
  lasts needs the passphrase each time, on the desktop too. The orchestrator never passes.
- **What the proof does not stop**: whoever reads the memory of the browser page has it, and whoever controls the server's OS
  account can change oIDE itself.

## Extensions and custom tools

- Marketplace installs: no install scripts, SRI-checked tarballs, safe extraction, manifest must
  match the index (see [marketplace](marketplace.md)). Updates that add tools or capabilities are
  refused without consent (`consent_required`).
- Host code runs in one Electron utility process per extension (`out/main/host-process.js`), only
  for extensions that are on somewhere, with an allow-listed env; secrets are scoped per extension.
  This is process separation, **not a sandbox**: the host has full Node (files, network, child
  processes) as the user. Declared `capabilities` are consent text only. Electron 45's
  utilityProcess accepts `--permission` in `execArgv` but does not enable Node's permission model
  (checked on 45.4.1), and the RunAsNode fuse is off, so there is no enforcing fallback yet.
- Folder extensions (unreviewed) only from a folder picked in the dialog; developer-mode reload only
  for those. Git extensions are cloned only after a native confirmation that names the URL.
- The first time a folder or git extension is turned on, main shows a native confirmation listing
  what will run (host code, MCP server and language server command lines). `.oide/extensions.json`
  never turns on a folder or git extension.
- An installed name cannot be replaced by an extension from another source (or another folder):
  uninstall first, which deletes its `ext:<name>/` secrets.
- Custom tools: `custom.probeCommand`, saving or importing a stdio server, and changing its command
  each need a native confirmation in main that shows the exact command line and env variable names.
  A probe confirmation covers saving that same command within 15 minutes.
- Tool risk labels: `read` tools pre-allowed, `ask` tools always prompt, turned-off tools disallowed;
  names normalized like the CLI does (verified, see [cli-integration](cli-integration.md)). Folder
  and git extensions' own `read` labels are ignored (their tools always ask). A custom server's tool
  becomes pre-allowed only after a native confirmation naming it.
- Native confirmations go through `security/confirm.ts` (`confirmNative`): Cancel is the default,
  plain Node answers no, and only unpackaged builds honour `OIDE_E2E_CONFIRM=accept|deny`.
  Every interpolated value goes through `safeDialogText()`, which shows newlines, other control
  characters, Unicode line separators, bidi and zero-width characters, and every other character
  that renders as nothing (soft hyphen, fillers, variation selectors, the tag block; SEC-37) as
  visible escapes, so a value cannot add, hide or reorder text; only display names are shortened
  (from the middle). The custom model confirmation shows the endpoint origin in full on its own
  line (SEC-31). The trust dialog escapes the folder name and path the same way (SEC-38).
- An extension's own question (`ctx.ui.confirm`, `services/extension-dialogs.ts`) is such a native confirmation, so
  neither the window nor an agent can answer it. The extension writes the text, so the title and message start with its
  display name, and the first line of the detail gives its package name ("Asked by the extension …, not by oIDE."),
  which no other installed extension can have. Fields over their limit are refused, not cut, as is a yes button
  labelled "Cancel". One dialog per extension at a time; no dialog, or host code that stopped, means no.
  The question protects the person from surprises, not from a hostile extension, which has full Node anyway (SEC-14).
- `ctx.ui.openExternal` opens any `https:` URL without credentials, with no "Open link?" question: host code could start
  a browser itself. In web mode only allow-listed sites open.

## Google sign-in for spannercg

The built-in spannercg extension can connect to a team's Cloud Spanner ([extensions](extensions.md#spannercg-on-cloud-spanner)). oIDE handles no
Google credential on the way:

- **Never read, stored or logged.** After a question it starts the person's own `gcloud auth application-default login`; gcloud writes the
  sign-in and the spannercg CLI reads it. No code names a Google credential file or variable, or asks gcloud for a token
  (`cloud.test.ts` checks `extensions/spannercg/dist`).
- **Error text** goes through `redact` (`dist/spannercg.js`, inside `errorText`) before it is cut, shown or logged: Google tokens,
  authorization codes and headers, JWTs, private keys, secret-looking `key: value` pairs, sign-in addresses, user info in URLs, and e-mail addresses
  (account names). oIDE's own log redaction (below) comes on top; it does not hide account names.
- **Command lines:** project, instance and database ids must match Google's formats before anything runs, and are passed as separate
  arguments, never through a shell. For a `.cmd` shim `programCommand` checks them once more.
- **Uploading code information needs its own yes**, per project and per instance, in a native dialog that names the instance and what is
  uploaded. Without it every `index` and `sync` runs with an empty repo id, which keeps spannercg local whatever the repo's
  `spannercg.json` says. The text of files is never uploaded, also when that file asks for it. A repo's committed `repoId` is only read.
- **Agents** use the same machine-wide connection through the MCP server, with read-only tools. They cannot publish.

## Custom model test ("Test connection")

`settings.testCustomModel` sends one minimal request (`POST <base>/v1/messages`, `max_tokens: 1`) to
that third-party endpoint only: hosts under `anthropic.com`, `claude.ai` or `claude.com` are refused
(no direct calls to Anthropic's API on the user's plan), plain http only for localhost, no
redirects, 15 s timeout. Bedrock and Vertex are not tested (oIDE does not read cloud credentials).

## Settings that run programs

`settings.update` asks through `confirmNative`, showing the exact value, before it sets a
non-empty `claude.cliPath` (`cli.detect` runs it at once) and before it changes
`claude.extraFlags`. Only a path picked in Settings › Claude Code › CLI path › Browse…
(`dialog.pickCli`, which fills its own main-owned set `services.pickedCli`) skips the CLI path
confirmation, once; paths picked for other purposes (`services.picked`) never do (SEC-29). Extra flags can never set
what oIDE controls or what would undo its isolation (`RESERVED_FLAGS` in agent-core: settings
sources, `--settings`, MCP config, `--add-dir`, plugins, tool lists, permission flags, system
prompt, `--safe-mode`/`--restricted`/`--bare`), whatever their spelling or number of values.

## Custom model env ("Your models")

- A custom model's `extraEnv` may set only the names on `MODEL_ENV_ALLOW_LIST` (agent-core,
  exact match): `AWS_REGION`, `AWS_DEFAULT_REGION`, `AWS_PROFILE`,
  `ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION`, `CLOUD_ML_REGION`, `ANTHROPIC_VERTEX_PROJECT_ID`,
  `VERTEX_REGION_<MODEL>`, `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`,
  `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL` (an agent's subagent-model strategy
  wins), `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `MAX_THINKING_TOKENS`, `DISABLE_PROMPT_CACHING`. The base
  URL, model, token and Bedrock/Vertex switches are set only by oIDE from the record's fields.
  `settings.saveCustomModel` and `settings.update` refuse any other name (`invalid_input`);
  `customModelEnv` drops it at launch with a warning (SEC-28). Values are checked as well
  (`isAllowedModelEnvEntry`: regions, GCP project ids, AWS profile names, token counts, model names
  without `/`, `@`, `?`, `#`), so a region cannot turn into another hostname.
- A custom model's base URL must be `http(s)` and may not carry `user:password@` (refused at save
  time).
- A new model, or a change to a model's base URL, provider or `extraEnv`, needs a native
  confirmation in main (`confirmExecSettings`) showing the new values; env values whose names look
  secret (`KEY`, `TOKEN`, `SECRET`, `PASS`, …) are shown as names only.

## Agent environment and sign-in

- Agent env is built from an allow-list (`ENV_ALLOW_LIST` in agent-core) plus `OIDE_AGENT_ID`, custom
  model env, the agent's own MCP header values and any leftover MCP placeholder values (see
  above), and `NoDefaultCurrentDirectoryInExePath=1` on Windows. Electron/Node variables are not passed.
- `CLAUDE_CONFIG_DIR` is the agent's Claude Code account ([claude-accounts](claude-accounts.md)): the
  user's own value for the default account, `<userData>/claude-accounts/<id>/` (made by main from an
  `acc-<hex>` id, never a renderer path) for an extra one. It is set after extension env, so extension
  env cannot change it. oIDE never reads, copies or deletes what the CLI writes in those folders.
- Sign-in is only through Anthropic's flow: `cli.openSignIn` (or `accounts.openSignIn` with the
  account's `CLAUDE_CONFIG_DIR`) opens a terminal running the user's `claude`. `test/no-credentials.test.ts` fails the build if credential paths appear in code.

## Logs and redaction

oIDE's own logs (`<userData>/logs/`, see [reliability](reliability.md)) never hold secrets, prompts
or credentials. Every line passes `Redactor` (`apps/desktop/src/main/reliability/redact.ts`):

- token shapes: `sk-ant-…`, `sk-…`, `ghp_…` / `gho_…` / `github_pat_…`, `xox?-…`, `AKIA…`, `AIza…`,
  `npm_…`, JWTs, PEM private keys, `Bearer` / `Basic` values;
- `key=value` and `"key": "value"` pairs whose key looks secret (token, secret, password, api key,
  authorization, credential, private key, session key, cookie), URL user-info and secret query
  parameters (`token`, `code`, `sig`, …);
- in objects: secret-looking keys with string values, and **every value under an `env` key**;
- the home folder (→ `~`) and userData (→ `<userData>`), both slash styles, case-insensitive;
- values registered at runtime with `addSecret` / `addEnvSecrets`.

Per-agent logs record status changes, exit codes and error codes only, never prompts, transcript
text or tool output. Screen error reports from the renderer (`app.reportError`) carry only the error
name, a sanitized message and reduced stack frames (no props, state, prompts or code), are
redacted again in main and are limited to 20 a minute. Line breaks inside a logged value are
indented, so only real entries start with a timestamp in column 0 and no value can forge one
(SEC-35). The diagnostics report uses the same redaction.

## Crash reports

Off by default (Settings › Privacy › Crash reports, `ui.crashReports`). When on, crash summaries are
written locally to `<userData>/crash-reports/` with paths, quoted strings (prompts, code) and tokens
removed and stacks reduced to function names and file base names. Electron's `crashReporter` runs
with `uploadToServer: false`; its minidumps (which can contain process memory) stay in
`crash-reports/native/`, only the newest 5 are kept, and turning the setting off deletes every local
report. While the [Vault](vault.md) is unlocked, that memory holds its key, so a minidump may too. **v1 uploads nothing**: there is no crash endpoint; a user can copy a summary into an issue.
Telemetry is opt-in ([ADR 0011](../../adr/0011-telemetry.md), [telemetry](telemetry.md)): off until the user agrees, sent by main only (no remote script in any window, CSP unchanged) through the in-memory session `oide-telemetry`, whose request filter allows only the compiled-in Umami origin. Events pass the protocol catalogue; errors are scrubbed (paths, URLs, emails, quoted text, tokens, user and machine names) and keep app-bundle frames only. `DO_NOT_TRACK=1`, `OIDE_TELEMETRY=0` and test runs disable it. `ui.telemetry` stays deprecated and unread.

## Updates and release pipeline

- The updater (`services/updater.ts`) downloads a found update and installs it when oIDE quits only
  while Settings › Updates › Download automatically / Install when oIDE closes are on (default on,
  ADR 0018); restarting into an update is always a click plus a confirm. It offers
  prereleases only on the beta channel and never offers a downgrade. Windows installers are checked
  against the Authenticode publisher only for signed builds (electron-updater reads it from
  `app-update.yml`); unsigned betas rely on the sha512 in the same GitHub release (accepted,
  SEC-40). See [packaging](packaging.md).
- Every GitHub Action is pinned to a commit SHA (Dependabot updates the pins), release jobs use no
  dependency cache, no workflow runs on `pull_request_target`, and no `run:` step expands PR
  titles or branch names (SEC-34, checked by `test/security/round2-workflows.test.ts`). The
  self-hosted real-CLI jobs run only on schedule or dispatch, never for pull requests.
