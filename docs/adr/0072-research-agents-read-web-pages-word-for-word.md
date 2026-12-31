# ADR 0072: Research agents read web pages word for word

- Status: accepted
- Date: 2026-12-31
- Departs from: nothing in the build brief, which knows no research agents; builds on ADR 0056 (research agents) and ADR 0062
  (their browser, and who may read a page)

## Context
A research record cites its sources with quotes. The tool its subagents read pages with is WebFetch, which answers a question about a
page: what comes back was written by a model, so a "quote" from it may not be on the page. `web_capture` (ADR 0062) shows the page itself,
but needs a browser window, so web mode has none, and it gives at most 20,000 characters of a page without its headings and tables.

In research conversations on a server, single pages also failed in WebFetch: "Too many redirects (exceeded 10)", "No data for 30s" and an unknown
host. We do not know why, nor whether another reader would have got them.

## Decision
oIDE's MCP server gains `web_read { url, from?, find? }`. Main fetches the page itself, without a browser, and gives back its own words as
Markdown, so it works on the desktop and in web mode.

1. **Who.** Only the subagents of a research agent, by the rule of ADR 0062 (amendment 2026-12-31). The lead, a call of unknown origin and every other
   agent are refused. `web-researcher` and `fact-checker` have it in their `tools` list, before WebFetch.
2. **Where.** Public https pages by host name (`publicPageUrl`). Main looks the name up itself, refuses unless every address is public
   (`isPublicAddress`), and connects to the addresses it checked. Every redirect (at most 10) goes through the same checks.
3. **What is sent.** One GET with fixed headers, and a user agent that says it is oIDE. No cookies or sign-in of the person, no proxy, nothing
   the agent chooses but the address. Cookies a site sets go back to it within the same call only: some sites redirect in circles without.
4. **What comes back.** Headings, lists, tables, code and links survive. Comments, scripts, invisible characters and elements the page hides are left
   out, and oIDE says how many characters it left out. The page stands between `<page>` tags as data and cannot write such a tag itself.
5. **Long pages** come in parts of up to 20,000 characters, cut between paragraphs where possible. The page is kept in memory until the turn ends, so the
   parts fit together and `find` needs no second request. A plain call reads it anew.
6. **It never retries.** An error says what happened and what to try next, in oIDE's own words, never the page's.
7. **Limits:** 5 MB unpacked, 1,000,000 characters, 30 seconds with redirects, 200 calls per turn for the agent with all its subagents.
8. **Permission** as for WebFetch: no prompt in Edit automatically and Auto; Manual and Plan ask for each call, with no "Always".

### Why in main's own process
Working on a stranger's HTML in main could block all of oIDE. `parse5` is fed in pieces, and writing the Markdown is a generator that yields after
20 ms. Both pause after each piece, where a timeout or a cancel takes effect, and each stops after 3 seconds of work, the parser also at a depth of
512 or 300,000 elements. Nothing can stop a regular expression once it runs, so each one used on a page must take linear time on any text; where that
is not plain to see, the code scans with `indexOf` or `trimEnd`. In the 18 pages of up to 5 MB built to be costly in `web-read.test.ts`, the longest
hold-up measured was under 0.1 seconds. Plain text and `find` are not sliced: the worst built for them took 0.37 and 0.46 seconds. A process of its
own (ADR 0071) would add a start and a protocol for no more safety: the parser is JavaScript and runs nothing of the page.

### Rejected
- **Making `web_capture` do it.** A hidden browser is heavier, shows cookie walls first, and a web server may have none.
- **The shared research proxy** (ADR 0062). It exists because Chromium makes the connections. Here main makes them and can check and connect in one place.
- **Following stylesheets** to find hidden text. A class such as `hidden md:block` hides on one screen only, so words a reader sees would get lost.

## Consequences
- Quotes in a research record can be the page's own words, and a long page can be read to its end.
- Pages drawn by script give little or no text, and the tool says so. Sites behind a sign-in or a bot check stay closed. On a computer that reaches
  the web only through a proxy it does not work. WebFetch stays as the fallback.
- Text hidden by a stylesheet or by its colour does come through, marked as data like the rest.
- A page now reaches a subagent unfiltered, where WebFetch put a model in between. The barrier is what ADR 0062 set up: that subagent has no
  shell and no Vault ([security](../wiki/pages/security.md#web-reader-the-words-of-a-page)).
- Telemetry `web_page_read { outcome, how }`; never a URL, a host or the text looked for.
