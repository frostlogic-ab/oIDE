## [2026-12-23] build | The person can ask the orchestrator to report on work it did not start

Routine events no longer wake the orchestrator, so "tell me when the login card is merged" went unanswered for agents
Autopilot started. The new orchestrator-only tool `work_follow { agentId? | boardId?, on }` follows one agent, or every agent on one
board (looked up when the event comes, so later agents count), at most 20 items, kept in `ui_state`
(`orchestrator-followed`). The answer lists what is followed and says when a setting or a followed board makes "I'll tell
you" or "I stopped" untrue. A dispatch rule in the contract says when to follow and when to stop.

"A board stays until it is switched off" was read as the follow being switched off (`on: false`): agents already at
work go on after Autopilot is turned off, so turning it off does not end the follow.

Telemetry: `orchestrator_agent_tool` gains the tool `work_follow` and the target `board`; no new event.

Pages: [orchestrator](../pages/orchestrator.md#told-now-or-kept), [mcp-server](../pages/mcp-server.md),
[telemetry](../pages/telemetry.md).
