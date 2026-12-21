## [2026-12-21] build | Start a board's triage agent: brief, read-only contract and launch

Main can now start a board's triage agent (ADR 0057) in the board's Agent panel and send a live one its next
round: `ArtifactAgentService.triage` / `sendTriageRound` (`busy` at the live-conversation cap), the brief
`boardTriageBrief` / `boardTriageRoundMessage` in `@oide/protocol`, and `boardTriageContract` with a read-only
launch in agent-core (Read, Grep, Glob, ToolSearch; the project folder as `--add-dir`; no subagents, web,
techniques or extensions). Triage agents never start agents, take pool worktrees or show up as peers. New event
`board_triage_started`. Pages: [autopilot](../pages/autopilot.md#triage-before-dispatch),
[kanban-boards](../pages/kanban-boards.md), [telemetry](../pages/telemetry.md).
