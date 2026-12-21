## [2026-12-21] build | Orchestrator agent tools: artifact_agent_start, agent_send, agent_read

The orchestrator (ADR 0059) can now do the last step of "create a design, then tell its agent what to build": three
MCP tools offered to `kind: 'orchestrator'` only (any other agent is refused). `artifact_agent_start` opens a
conversation on an artifact through the Agent panel's own path (three live conversations at most, never Bypass);
`agent_send` writes into any live agent's chat as the person (`AgentsService.send`, a `text` message that wakes an idle
agent, not a peer `oide-notice`); `agent_read` hands back an agent's status and last messages, capped by the server.
The orchestrator's `agents_start` skips the setting and the live limit (mode cap Auto), `agents_list` lists every live
agent, and its artifact tools see every project. New telemetry event `orchestrator_agent_tool`.

Pages: [mcp-server](../pages/mcp-server.md), [orchestrator](../pages/orchestrator.md), [telemetry](../pages/telemetry.md).
