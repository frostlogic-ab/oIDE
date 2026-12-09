## [2026-12-08] build | Colour swatches in rendered Markdown

`renderMarkdown` (`lib/markdown.ts`) now puts a small colour swatch before every hex, `rgb()` and `hsl()`
value in text, inline code and table cells, so a design-rules doc or style guide shows its palette. The pass
(`lib/colourSwatches.ts`) runs on DOMPurify's output and writes only a parsed `#rrggbbaa` into the swatch's
style; code blocks, links, issue numbers (`#123`) and anchors (`#fix-this`) get none. Clicking a swatch copies
the value. It reaches doc previews, thumbnails, comments, card bodies, Files › Markdown preview and What's new.
No telemetry event: copying a colour answers no product question. Pages:
[screen-artifacts](../pages/screen-artifacts.md) › Doc preview, [screen-files](../pages/screen-files.md).
