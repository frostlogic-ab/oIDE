## [2026-11-29] decision | Agents can start other agents (agents_start, ADR 0026)

An agent, in particular a board's artifact agent, can now start other oIDE agents when the user asks,
through two new oIDE MCP tools: `agents_start` (goal, optional title, mode, model, base, board card) and
`agents_list` (the agents it started, with status and review). Main's `AgentStarterService` keeps it
safe: Settings › Agents › "Agents can start agents" (on by default), one level only (`startedBy`), the
caller's own project and account, a mode no looser than the caller's and never Bypass, at most 8 live
per agent, card links only on a board the caller may see. Decision:
[ADR 0026](../../adr/0026-agents-start-agents.md). Pages: [agent-supervisor](../pages/agent-supervisor.md),
[mcp-server](../pages/mcp-server.md), [kanban-boards](../pages/kanban-boards.md),
[artifacts](../pages/artifacts.md), [screen-settings](../pages/screen-settings.md),
[screen-focus](../pages/screen-focus.md), [telemetry](../pages/telemetry.md) (`agent_started_by_agent`).
