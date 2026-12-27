## [2026-12-27] build | The line and Focus in narrow and zoomed windows

At 200% zoom a 1100px window has room for 550px, where the Line and Focus cut their columns off. Both now have the
design's narrow layouts, as container queries on the screen: [the line](../pages/screen-wall.md#the-line-in-narrow-and-zoomed-windows)
scrolls as a page with the answer cards above stacked columns, and [Focus](../pages/screen-focus.md#narrow-and-zoomed-windows)
opens the Inspector (window up to 1100px) and the agent list (up to 760px) over the session. Esc closes an open panel
before it leaves Focus and returns the focus to the panel's button.

- The design's back button at 760px goes to the line. Here it opens the agent list first, whose own first row goes to the
  line: the list also has the open agent's subagents and commands.
- The rail stays on the left: 56 of 550px is fine, and moving it down changes every screen.
- No new usage event: these are layouts of screens that are already counted.
