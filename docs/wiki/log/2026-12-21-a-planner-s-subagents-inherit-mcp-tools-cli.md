## [2026-12-21] ingest | A planner's subagents inherit MCP tools (CLI 2.1.333)

Recorded a planner session with `Agent` added to its tool flags (`record.mjs --planner`, CLI 2.1.333). Its
`general-purpose` and `Explore` subagents got only Read, Grep, Glob and ToolSearch as built-in tools. Both still
loaded and called `mcp__oide__board_update`, and the Auto classifier accepted both calls. So a planner's subagent
is not strictly read-only. The user accepted that (main's `checkPlanningOps` limits a subagent's board updates as
it limits the planner's), and planners now get `Agent` (`PLANNER_TOOLS`) with their own
`PLANNER_DISALLOWED_TOOLS`; reviewers still deny `Agent` and `Task`. Written up in
[cli-integration](../pages/cli-integration.md) › A planner's subagents and
[kanban-boards](../pages/kanban-boards.md) › Plan with an agent.
