## [2026-12-31] build | Research agents read PDFs from the web

Many primary sources are PDFs, and nothing in a research could read one: WebFetch, tried on three, gave the raw bytes and no text.

- `web_read` gives a PDF's text page by page with page numbers, its title and number of pages, and `find` names the page
  ([research](../pages/research.md#the-reader-web_read), [ADR 0072](../../adr/0072-research-agents-read-web-pages-word-for-word.md), amendment).
- pdf.js runs in a process of its own for each PDF, with no files, network or programs, and limits on time, memory, size and pages
  ([security](../pages/security.md#pdfs)). What it adds to the installers: [packaging](../pages/packaging.md#what-ships).
- Telemetry `web_page_read` says `kind` and has five new outcomes ([telemetry](../pages/telemetry.md)).
- Seen on the way: Electron's `utilityProcess` ignores Node's `--permission` and takes V8's flags only as one `--js-flags=…`; Node 24's `--permission` does not cover the
  network. pdf.js skips a form it has seen without text, so a PDF that never ends needs a letter in each. A plain join of pdf.js's text turns 10²⁰ into 1020.

Tried by hand on eight public PDFs (arXiv, NIST, RFC Editor, Adobe, Texas Instruments, IRS, the Japanese Ministry of Internal Affairs, archive.org): seven gave their text with
the right pages, archive.org answered 503. The built reader ran in Electron, from inside an asar, and in Node. Not tried: an installed app, the Docker image, Windows, macOS, and a real research by an agent with it.
