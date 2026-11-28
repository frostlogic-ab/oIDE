## [2026-11-28] build | Usage page scrolls in its own pane

Scrolling the Usage page scrolled the whole window: the header went off screen and the status bar
moved up, leaving an empty band below it. The page's screen-reader-only heading and tables are
absolutely positioned and had no positioned ancestor inside the page's scroller, so they escaped it
and made the document taller than the window. The scroller and the app frame are now `relative`.
See [screen-usage](../pages/screen-usage.md#layout).
