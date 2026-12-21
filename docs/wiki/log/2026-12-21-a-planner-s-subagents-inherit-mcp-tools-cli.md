## [2026-12-21] ingest | A planner's subagents inherit MCP tools (CLI 2.1.333)

Recorded a planner session with `Agent` added to its tool flags (`record.mjs --planner`, CLI 2.1.333). Its
`general-purpose` and `Explore` subagents got only Read, Grep, Glob and ToolSearch as built-in tools. Both still
loaded and called `mcp__oide__board_update`, and the Auto classifier accepted both calls. A planner's subagent is
therefore not read-only, so planners keep `Agent`/`Task` denied for now. Written up in
[cli-integration](../pages/cli-integration.md) › A planner's subagents.
