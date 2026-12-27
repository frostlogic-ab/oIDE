## [2026-12-27] build | The orchestrator panel keeps a half-written message

A click outside the panel, or pinning and unpinning it, threw away what the person was typing: the draft was the panel's
own state, and the panel is mounted only while it shows. The draft is now in the window's orchestrator store, shared by
the popover and the pinned sidebar. Opened again, the box shows the start of the text with the cursor at its end. Only a
message that was sent leaves it; a failed send keeps it, and a panel opened again during a send cannot send it twice. It
is kept in memory only. No telemetry change: the text is never sent, and `orchestrator_panel` already counts opening and
pinning. See [the orchestrator](../pages/orchestrator.md#the-top-bar-button).
