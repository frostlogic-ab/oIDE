## [2026-12-21] ingest | A planner's subagents inherit MCP tools (CLI 2.1.333)

Recorded a planner session with `Agent` added to its tool flags (`record.mjs --planner`, CLI 2.1.333). Its
`general-purpose` and `Explore` subagents got only Read, Grep, Glob and ToolSearch as built-in tools. Both still
loaded and called `mcp__oide__board_update`, and the Auto classifier accepted both calls. So the flags alone do not
keep a planner's subagent off the board: main now refuses a planner's board_update whose
`claudecode/toolUseId` belongs to a subagent (`ToolUseOrigins`, telemetry reason `subagent`). Planners get `Agent`
(`PLANNER_TOOLS`) with their own `PLANNER_DISALLOWED_TOOLS`; reviewers still deny `Agent` and `Task`. Written up in
[cli-integration](../pages/cli-integration.md) › A planner's subagents and
[kanban-boards](../pages/kanban-boards.md) › Plan with an agent.
