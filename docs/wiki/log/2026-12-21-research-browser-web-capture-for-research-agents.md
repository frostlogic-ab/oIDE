## [2026-12-21] build | Research browser: web_capture for research agents

Research agents get `mcp__oide__web_capture { url, width?, height?, fullPage? }` on the desktop
([ADR 0062](../../adr/0062-research-agents-open-public-web-pages-in-a.md)): a public https page rendered in a hidden
window with a session of its own (`oide-research`) whose every connection goes through a new research proxy in main
(CONNECT to port 443 only, every resolved address must be public, connects to the address it checked). The tool
returns the screenshot and, between `<page>` tags marked as data, the final URL, title, visible text (20,000
characters) and up to 100 links. Permission: asked in Manual and Plan, answered like a WebFetch in Edit automatically
and Auto. Telemetry `page_captured.source` gains `web`.

Pages touched: [research](../pages/research.md) (The browser, Checking a real capture),
[security](../pages/security.md) (Research browser), [mcp-server](../pages/mcp-server.md),
[telemetry](../pages/telemetry.md).

Manual check (research.md › Checking a real capture), run 2026-12-21 on Windows 11 with the branch's real
`capturePublicPage` driven by a scratch Electron script (Electron from the repo, `hardenApp` applied):

| Page | Result |
| --- | --- |
| `https://example.com/` | ok in 1.2 s; title "Example Domain", 911 characters of text, 1 link (iana.org); screenshot shows the page |
| `https://wikipedia.org/` | ok in 1.7 s; redirected to `https://www.wikipedia.org/`, title "Wikipedia", 100 links (cut); screenshot shows the portal |
| `https://excalidraw.com/` | ok in 1.5 s; drawn by script: screenshot shows the toolbar and welcome screen, title "Excalidraw Whiteboard", 3 links |
| `https://localtest.me/` | refused: the name resolves to 127.0.0.1, the proxy answered 403 (`ERR_TUNNEL_CONNECTION_FAILED`), "oIDE refused to connect" |
| `http://example.com/` | refused before rendering: "This URL is not https" |

Not checked by hand: macOS, and a full research agent run in the app (the tool, permission and transcript paths are
covered by the unit tests named in research.md and security.md).
