# ADR 0062: Research agents open public web pages in a hidden window

- Status: accepted
- Date: 2026-12-21
- Departs from: ADR 0041, which renders only loopback pages ("not pages off loopback"); builds on ADR 0056
  (research agents) and on SEC-33 (the default session's dead proxy)

## Context
A research agent ([research](../wiki/pages/research.md), ADR 0056) reads the web with WebSearch and
WebFetch. WebFetch returns a page's text as the CLI fetched it, not what a person sees: a competitor's
interface, a pricing table drawn by script, a docs site that renders only in a browser. Research needs a
browser.

oIDE already renders pages in a hardened hidden window (`capture_page`, ADR 0041), but only on loopback, on
purpose: the window's session can reach nothing else. Research needs the opposite: pages of the open web,
and nothing local reachable from them (no dev server, no router admin page, no cloud metadata address, no
other program listening on this computer).

## Decision
oIDE's MCP server gains `web_capture { url, width?, height?, fullPage? }`, listed only for a research agent
on the desktop (the capture backend's `research(ctx)`) and refused for every other agent on the call.

### What is allowed
- **Public https pages by host name** (`publicPageUrl` in `@oide/protocol`): https, the default port, no
  user name or password, a DNS host name of two labels at least (no IP literal, no `localhost`, no `.local`,
  `.internal`, `.lan`, `.home.arpa` or `.localdomain`), at most 2000 characters. Checked in the MCP server,
  again in main, and on every navigation and redirect of the top page.
- **Navigation to other public https pages**: the page may redirect (`example.com` to `www.example.com`)
  and navigate; anything else cuts the capture off.
- **Subresources over https and wss** (and `data:`, `blob:` inside the page), all through the research proxy.

### What is not
- **Nothing local, whatever the name says.** Every connection of the research session goes to the research
  proxy in main (`security/research-proxy.ts`), with loopback not bypassed (`<-loopback>`). The proxy takes
  only `CONNECT <host>:443`, resolves the host itself, refuses unless every resolved address is public (not
  loopback, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, fc00::/7, fe80::/10, multicast, unspecified,
  documentation, or an IPv4-mapped or NAT64 form of those), and connects to the address it checked, so a
  name that resolves inside (DNS rebinding included) is refused. It answers only while a web capture runs,
  and drops its tunnels when the capture ends. Plain http and any port but 443 are refused.
- **No state, no identity.** The session (`oide-research`) is in memory, used by nothing else, and wiped
  before and after every capture. Every permission is denied, downloads are cancelled, service workers
  cannot register, no client certificate is ever sent, and WebRTC is limited to proxied traffic.
- **No escape from the window.** The same hidden window as `capture_page` (`HIDDEN_PAGE_PREFERENCES`:
  `contextIsolation`, `sandbox`, no Node, `webSecurity` on, no preload, no devtools, no dialogs), the
  capture CSP `sandbox` on every page and frame, `window.open`, webviews and the system browser refused.
- **No other agent.** Builders capture loopback (`capture_page`); a design's agent its design
  (`artifact_capture`). Web mode has no capture backend: the tool is not offered there.

### What the agent gets
The PNG (stored in the agent's evidence folder like any capture, counted toward the 20 captures per turn),
and beside it the final URL, the title (300 characters), the visible text (`innerText`, whitespace
collapsed, cut at 20,000 characters with a note) and up to 100 links (text and absolute https `href`), read
in an isolated world. The tool hands them back between `<page>` tags, after a line saying they are data.

### Permission
Asked in Manual and Plan ("Open https://example.com/pricing"; never an "Always" rule); in Edit
automatically and Auto the supervisor's `researchWebRead` answers it like a WebFetch.

## Why a page of the open web may be rendered next to the app
The page runs in a sandboxed renderer process of its own, with no Node, no preload and no IPC to main;
its session shares nothing with the app's (no cookies, storage, sign-ins or permissions). Its only way out is
a proxy that reaches public addresses on port 443, which the page could reach from any browser anyway. What it
could still do is show the agent misleading text, which the contract and the tool output mark as data, as
they do for WebFetch. Chromium renders untrusted pages for a living; the extra exposure is Electron's lag
behind Chrome's security fixes, which oIDE's update cadence keeps short.

## Consequences
- Research agents see pages as a person does; the transcript shows each image under the call.
- One more listening socket in main (127.0.0.1, random port), useless to other local programs.
- Sites that need a sign-in, a cookie banner click or a client certificate show what an anonymous visitor
  sees. Pages behind bot checks may show the check.
- Telemetry `page_captured.source` gains `web`; never a URL or a host.

## Amendment (2026-12-31): only its subagents open pages

Research agents may use the Vault and SSH since today (ADR 0068, amendment 2026-12-31). The page's text went straight to the
agent that has them, and "it is data" is only a request to the model.

- `web_capture` is accepted only from a **subagent** of the research agent. The lead is told to start `web-researcher`; a call whose
  origin main cannot tell is refused too. The tool stays listed for the whole session, since the CLI has one list for the lead and its subagents.
- `web-researcher` and `fact-checker` get a fixed `tools` list: search, fetch and `web_capture`, and for `fact-checker` also Read,
  Grep and Glob. No shell, no edits, no Agent. A recording of the real CLI shows that such a list keeps MCP tools out as well.
- The Vault's tools are refused to every subagent of a research agent.

The cost: the lead no longer looks at a page itself; it gets a report, and the screenshot is in the subagent's transcript. Rejected:
taking the shell or the Vault from the lead, which research needs to look at a server. What this does not stop is in
[security](../wiki/pages/security.md#web-pages-in-a-research).

## Amendment (2026-12-31): web mode opens pages too, in the server's sandboxed Chromium

"Web mode has no capture backend: the tool is not offered there" no longer holds. The web server can already start a headless
Chromium for a design's Export (ADR 0025, amendment 2026-12-08), so `web_capture` runs in it (`server/web-capture.ts`,
`Platform.capturePublicPage`), with the desktop's input, limits, result and rules.

- **Only with Chromium's own sandbox on.** The page is a stranger's code. With `--no-sandbox` a page that broke out of the renderer
  would run as oIDE's own user, next to the CLI's sign-in and the projects. With `OIDE_WEB_CHROMIUM_SANDBOX=off` (the Docker image's
  default) or without a Chromium the tool is not listed, and no contract, subagent prompt or tools list names it (`webCapture`
  in `args.ts`, apart from `capturePages`: `capture_page` stays desktop only).
- **A new browser and profile per capture**, deleted afterwards, also after a timeout, a cancel or the server's stop.
- **Every connection through the research proxy**, loopback and WebRTC included. The browser resolves no name itself. The proxy
  answers only from the navigation to the end of the capture, so what Chrome asks its maker for at start goes nowhere.
- **The page rules on every request**, paused at browser level (`Fetch`), which also covers frames of other sites, workers and the
  scripts of service workers. The capture's CSP `sandbox` is added to every document. What `Fetch` does not see (WebSocket, WebRTC,
  WebTransport) meets the proxy.

**Found on the way:** Chrome ignores `--force-webrtc-ip-handling-policy` (seen on 159): WebRTC sent UDP straight to loopback, past the proxy.
The name that works is `--webrtc-ip-handling-policy`; both are passed now, for a design's Export too.

**What stays open:** whether the sandbox can start is known only when a Chromium runs. On a server that has it on but cannot (Ubuntu 23.10+
for a binary without an AppArmor profile, root), the tool is offered and each call fails with a sentence that sends the agent to WebFetch
and the operator to the guide. Rejected: starting a browser at every server start to find out. The browser says it is headless in its
User-Agent, so some sites show it a bot check.
