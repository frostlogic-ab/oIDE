## [2026-12-22] decision | A turn that asked nothing ends as Turn ended

`has-question` was the fallback for every turn without a submit, so "All done." counted as Needs you. New status
`turn-ended` ([ADR 0064](../../adr/0064-a-turn-that-asked-nothing-ends-as-turn.md)): idle like a question (reply, archive),
but neutral, not in Needs you or on the badge, and told as "ended its turn". `has-question` now needs a final message that
asks something. Pages: [agent supervisor](../pages/agent-supervisor.md), [Wall](../pages/screen-wall.md),
[desktop shell](../pages/desktop-shell.md), [orchestrator](../pages/orchestrator.md), [Autopilot](../pages/autopilot.md),
[artifacts](../pages/artifacts.md).
