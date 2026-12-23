## [2026-12-23] build | The orchestrator's panel is one continuous thread

The panel showed the newest 300 events of one agent, most of them hidden notices, so the person's own messages of a few
hours ago were gone, and a session that could not be resumed took the whole thread with it. New command
`orchestrator.thread` pages through the events of every orchestrator agent, archived ones included; the panel loads
older lines as the person scrolls up and keeps their place, with small day separators. The quiet reply `NOTHING_TO_SAY`
makes no line. The orchestrator itself is refused the command.

The panel now follows new lines only while the person is at the end (or says something): before, every new line threw
someone reading further up back to the end.

Still open: startup retention deletes events older than 30 days of agents that are not archived, the orchestrator's
too (proposed as a card).

Telemetry: `orchestrator_panel` gains `older` (scrolled back to older messages, at most once per opening).

Pages: [orchestrator](../pages/orchestrator.md#one-continuous-thread), [protocol](../pages/protocol.md),
[telemetry](../pages/telemetry.md).
