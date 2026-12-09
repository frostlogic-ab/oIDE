## [2026-12-08] build | Doc artifacts read better: tables in their own box, wrapping paths, an Outline

Long reference docs (the "Design rules" doc) were hard to read in the doc Preview: wide tables ran off
the right edge and scrolled the whole page, paths in inline code never wrapped, and there was no way
to move between sections.

- `lib/markdown.ts` wraps each table in `.oide-md-table > .oide-md-table-scroll` (docs and card
  bodies), adds `<wbr>` break points to inline code (after `/` and `_`, before `.`), and gives
  headings stable ids (`oide-h-<slug>`, numbered on repeats); `docHeadings` lists the same ids.
- `artifacts.css`: the table box is never wider than the Preview and scrolls sideways when it must;
  sticky header row in a box capped at 70% of the window; zebra rows from four rows; cells break
  between words. Compact thumbnails clip instead of scrolling.
- An **Outline** menu (`DocOutline.tsx`) beside Preview | Code | Compare for docs with three or more
  headings scrolls to the heading picked; `#heading` links in a doc do too. New renderer event
  `doc_outline_jump` (heading count bucket only).
- Comment pins on a table now sit on its outer box (`pinTarget` in `Comments.tsx`).

Pages: [screen-artifacts](../pages/screen-artifacts.md), [telemetry](../pages/telemetry.md).
