# ADR 0041: Evidence in the gate: oIDE opens project pages in a hidden window

- Status: accepted
- Date: 2026-12-01
- Departs from: the build brief, where oIDE never renders a project's own pages (only artifact
  previews, which are oIDE's own `oide-artifact://` pages, and Browser preview's status-and-title
  check); builds on ADR 0034 (reviewer agents) and ADR 0036 (the verification gate)

## Context
For work on a user interface, a picture answers "does it look right?" faster than a diff or a
verdict. An agent could not see what it built, and neither could the reviewer or the person in
Review. The Browser preview extension's `preview_url` reports a local page's HTTP status and title,
nothing more.

Showing a page means rendering it. The page is the project's own code, possibly written by the agent
a minute ago, possibly steered by a prompt injection. It runs in an oIDE process, on the user's
machine, next to the app's own session, sign-ins and IPC.

## Decision
oIDE's MCP server gains `capture_page { url, width?, height?, fullPage?, caption? }`, backed by main
(`PageCaptureService`, `apps/desktop/src/main/services/page-capture.ts`). `submit_for_review` gains
`evidence: [{ id, caption }]` (at most 10). Review shows the screenshots; the reviewer agent receives
them as images on its first message.

### What is allowed
- **Loopback pages only:** `http://localhost`, `http://127.0.0.1` or `http://[::1]` with an explicit
  port (`loopbackPageUrl` in `@oide/protocol`), checked in the MCP server and again in main. No https,
  no other host, no `127.1`, no credentials in the URL.
- **Navigation within the first origin:** a SPA may redirect to its own `/login`. Any navigation or
  redirect of the top page to another origin (another site, another port, `about:`, `data:`) cuts the
  capture off and is reported to the agent as refused.
- **Requests:** the page and its frames only from the first origin; other subresources (scripts,
  styles, images, fetch, the dev server's websocket) only from loopback, so an API on another local
  port still answers. The session's proxy is the dead proxy of the app's own session (SEC-33), so
  nothing reaches past this computer even if a rule were missed.
- **Size and time:** 15 seconds to load and settle; at most 2000 x 8000 pixels; a PNG above the
  per-image attachment limit (5 MB) is scaled down so the reviewer can be shown it.
- **Count:** at most 20 captures per agent turn (the count starts again when the turn ends).

### What is not
- **The window** (`apps/desktop/src/main/services/page-capture-window.ts`): offscreen, never shown,
  `contextIsolation`, `sandbox`, no Node (also not in workers or subframes), `webSecurity` on, no
  preload, no devtools, no `<webview>`. It is destroyed after the capture, on a crash, on a hang, on
  a cancelled tool call and at quit.
- **Its session:** an in-memory partition of its own (`session.fromPartition('oide-capture')`, no
  `persist:`, cache off), used by nothing else, and wiped before and after every capture (storage,
  including cookies and service workers; cache; auth; host cache; open connections). Captures run one at
  a time, so nothing is shared with the app, an extension, an artifact preview or another capture. One
  partition is reused because Electron never frees one; a new partition per capture would leak. Every permission request and
  check is denied (camera, microphone, notifications, clipboard, devices); every download is
  cancelled.
- **Service workers:** their script requests (`Service-Worker: script`) are cancelled, because a
  response a worker builds never passes through webRequest and would carry no CSP sandbox. Dialogs are
  also off in the window itself (`disableDialogs`).
- **Dialogs and popups:** every response of the page gets a second CSP, `sandbox allow-scripts
  allow-same-origin` (the page's own CSP still applies), so `alert`, `confirm`, `prompt`, `print`,
  popups, downloads and forms are off. `window.open` is refused and nothing opens in the system
  browser (`allowCaptureOrigin` in `security/hardening.ts`).
- **Not the dev server's start:** oIDE never starts a server for the agent. Not clicking through the
  app, not video, not pages off loopback.
- **Web mode** (`apps/desktop/src/server/`): no Electron, so no capture backend; the tool is not
  listed and the contract does not mention it.

### Where screenshots live
The PNG (checked by its magic bytes and IHDR, and its size) and a small JSON with the caption are
stored under `<app-data>/agents/<agent id>/evidence/`, never in the worktree. The folder is the
agent's own: it goes when the agent is archived or removed (`OideMcpServer.unregisterAgent`).
Evidence ids are random (`ev-` and 24 hex characters). A review carries ids and captions only.
`submit_for_review` refuses an id this agent did not capture (another agent's, a made-up one, a path),
and `review.evidence` serves only an id on that agent's own review. Nothing is uploaded; no URL,
caption, image or page content reaches telemetry or logs (`page_captured { outcome }` and
`review_agent_run.evidence` are counts and enums only).

### Permission
`capture_page` is not a read-only tool: it is not pre-allowed, so in the modes that ask it goes
through the normal permission prompt ("Capture http://localhost:5173/settings"). Auto mode leaves
the decision to the CLI, as for any other MCP tool.

## Consequences
- An agent sees the page it built (the tool returns the image as MCP image content) and can fix what
  looks wrong before it submits. The oIDE contract asks for screenshots when the task changes what a
  user sees and a local dev server can run.
- A screenshot can show secrets from a development database. It stays on this computer, in the
  agent's folder, and is shown to the person in Review and to the reviewer agent (through the user's
  own CLI, as any message image is).
- The reviewer's first message carries the images like any message image, so the reviewer agent's own
  transcript keeps a copy until that reviewer is deleted. The PNG files themselves go with the builder.
- An agent that is archived loses its screenshot files; if it is unarchived, its old review still names
  the ids, and Review shows "no longer available" in their place (a reviewer started then is told how
  many are missing). It captures again when it next submits.
- At most 100 screenshots are kept per agent (the oldest go first, never one on its current review),
  and the per-turn count starts again when a turn ends (its result) or the agent's process ends.
- Pages that load fonts or images from a CDN render without them: the capture session has no route
  off loopback. That is the price of rendering hostile code next to the app.
- A page may still render anything it likes inside its own pixels, including text written to look
  like instructions. The reviewer's first message labels the captions as data, and the rubric asks
  only whether the screenshots show what the goal asks for.

## Amendment (2026-12-08): a design's agent sees its own design (`artifact_capture`)

A design's artifact agent ([ADR 0017](0017-artifact-agents.md)) wrote HTML and JSX blind: broken
layouts, overflowing text, poor contrast and missing images reached the person, who pointed them out
pin by pin. `capture_page` did not help: it opens only loopback dev-server URLs, and the artifact
contract never mentioned it.

oIDE's MCP server gains `artifact_capture { page?, width?, height?, fullPage? }`, listed only for the
artifact agent of a **design**, on the desktop (main's `CaptureBackend.ownsDesign`; never for doc,
whiteboard or board agents, a board's planning agent, worktree agents, reviewers, retrieval agents or
in web mode).

- **The agent names a page, never an artifact or a URL.** `page` is a file path of the design's
  current version (the entry when left out), checked with `isSafeArtifactPath` on the server (so
  `../x`, `.versions/1/index.html` and `artifact.json` are refused with a reason). Main finds the
  artifact from the agent's own spec (`artifactId`, set by main when it started the agent), checks the
  page is an `.html` or `.svg` file of the current version (`ownDesignPageUrl`,
  `apps/desktop/src/main/services/artifact-capture.ts`) and builds `oide-artifact://<own id>/<page>`
  (`previewUrlOf` for the entry, so a React design opens on its generated page). An agent cannot
  capture another artifact, a past version or oIDE's own files.
- **Rendered like a design thumbnail.** `captureArtifactPage` (`page-capture-window.ts`) uses the same
  hardened hidden window (`HIDDEN_PAGE_PREFERENCES`) on the default session, so the page is served by
  the `oide-artifact://` handler with the artifact's own CSP (`cspFor(id)`: no network but the hosts
  the user allowed for it, `sandbox allow-scripts`). It may not navigate, redirect, open windows or
  attach a webview, and it refuses any URL that is not `oide-artifact:`. No new network access.
- **Same limits and storage as `capture_page`.** `PageCaptureService.captureArtifact` shares the
  per-turn cap (`EVIDENCE_LIMITS.perTurn`, counted across both tools), the size limits, the PNG check
  and the agent's evidence folder; the tool returns the PNG as MCP image content. The transcript shows
  the image under the call (`agents.capture`, from that agent's own folder).
- **Pre-allowed.** Unlike `capture_page`, it runs no project code and reaches nothing new: it renders
  the design the user is already looking at in the preview, with the same CSP. It joins the oIDE
  tools that never ask (`OIDE_READ_TOOLS`, and agy's and Codex's auto-allow lists).
- **The contract asks for it.** The design artifact contract (only where captures are offered) asks the
  agent, after a visual change, to capture each changed page at desktop width and at 390px, look at
  the images and fix what is wrong before it ends its turn.
- Telemetry: `page_captured` gains `source` (`dev-server` or `artifact`); still never a path, page,
  URL or image.

## Amendment (2026-12-08): Review compares the screenshots with the linked design

When work came in for review, the person checked the evidence screenshots, then opened the card's
design ([kanban-boards](../wiki/pages/kanban-boards.md#designs)) separately and compared from memory.

- **Review renders the design, never the agent.** `review.designShot { agentId, artifactId, width, page? }`
  renders a design at a screenshot's width as a PNG through `captureArtifactPage`: the same hidden,
  hardened window and the `oide-artifact://` handler with the artifact's own CSP, so no new network
  access and no project code. The URL is built in main (`designPageUrl`, shared with `artifact_capture`);
  `page` is checked as an `.html` or `.svg` file of the design's current version.
- **Only a design linked on the agent's card.** Main reads the cards the agent is linked to (the
  board-follow index) and its Autopilot card, now; any other artifact id is refused (`forbidden`), as is a
  linked design that was deleted or that the board's project may not see (another project, a repo
  design of an untrusted project; the same rule as the builder's context, SEC-26). `review.designs` lists
  the linked designs with that status for the screen.
- **Cached** in memory per design version, width and page (24 images), so moving between screenshots
  does not render again and a new design version does.
- **The same width and page as the screenshot.** Each capture now keeps the CSS width it was rendered at
  beside its PNG (`pageWidth`); Review renders the design at that width, not at the PNG's pixel width
  (which a scaled display doubles and the size limit can shrink). Review renders the design page the
  screenshot's caption names, else its entry, and the person can pick another page of the design.
- **The builder is asked for comparable screenshots.** When the card links designs and `capture_page`
  is offered, the oIDE contract asks the builder to capture the pages that implement them at the
  design's widths and caption each with the design page it matches (`designCaptureContract`).
- Telemetry: `review_design_compare_opened { mode }` (side by side or overlay); never the design, the
  screenshot or the card.
