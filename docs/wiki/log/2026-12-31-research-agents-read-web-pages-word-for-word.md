## [2026-12-31] decision | Research agents read web pages word for word

WebFetch answers with what a model says about a page, so a research record could not quote pages reliably, and web mode had no web tool of oIDE's own.

- New tool `web_read { url, from?, find? }` for the subagents of a research agent: the page's own words as Markdown, in parts, with its date. No
  browser, so on the desktop and in web mode ([ADR 0072](../../adr/0072-research-agents-read-web-pages-word-for-word.md), [research](../pages/research.md#the-reader-web_read)).
- Public https pages only, connected to at the addresses that were checked, on each redirect too ([security](../pages/security.md#web-reader-the-words-of-a-page)).
- `web-researcher` and `fact-checker` read with it first and fall back to WebFetch. Telemetry `web_page_read` ([telemetry](../pages/telemetry.md)).
- Seen on the way: `https.request` with a `createConnection` of its own takes port 80 for the usual one and sends `Host: example.com:80`, unless `defaultPort` is given.
- The review found pages that held main up for good: a regular expression with a lazy part inside a repeated group (exponential), `\s+$` on a long run of
  spaces (quadratic), and Markdown written in one go, which no timeout could end. Writing now runs in slices with a time limit, and the test of costly
  pages measures the longest hold-up. A time limit on a page means nothing while one regular expression runs.

Tried by hand on 14 public addresses (Wikipedia, MDN, GitHub, Hacker News, excalidraw.com, localtest.me, a PDF, an expired certificate, a redirect that sets a
cookie): each gave its words or the right error. Not tried yet: a real research by an agent with it. The tests never reach the network.
