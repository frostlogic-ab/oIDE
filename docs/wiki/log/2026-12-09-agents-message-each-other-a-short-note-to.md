## [2026-12-09] build | Agents message each other: a short note to a peer in the same project (message_agent)

Sometimes two agents of one project must agree ("I am renaming `fooBar` in utils.ts, please use the new
name"). New MCP tool `message_agent` (`{agentId, text}`): main's `AgentMessageService` (next to the peer
service) accepts a target only when it is a live branch agent of the same trusted project that `peers` lists
(not a reviewer, planner, artifact agent, another project's agent or the sender), text 1 to 600 characters,
at most 5 notes per sender while oIDE runs and one per minute to the same target; refusals say why in one
sentence. Delivery is an `oide-notice` of `notice: 'message'` framed as a peer's information, not the user's
instruction, through the new `supervisor.sendOrHold`: mid-turn to a working target, held for an idle one
(never woken, no Max running slot) and sent right after its next message. Focus shows a small oIDE line in
both transcripts (`supervisor.recordNotice` on the sender). The contract of worktree agents gets one line;
the tool is pre-allowed. Telemetry `agent_message_sent` (`delivered` now/held/refused, `refused` reason enum).
ADR 0049 gained an amendment.

Pages: [mcp-server](../pages/mcp-server.md), [agent-supervisor](../pages/agent-supervisor.md#peer-notes-message_agent),
[screen-focus](../pages/screen-focus.md), [security](../pages/security.md#agents-messaging-each-other),
[telemetry](../pages/telemetry.md).
