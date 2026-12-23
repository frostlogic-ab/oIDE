## [2026-12-23] build | The supervisor can give the orchestrator a fresh CLI session

`Supervisor.renewSession(agentId)` starts a new CLI session behind the orchestrator: same agent, events, totals and panel, an
empty context. The next message opens it, never the old goal; if it cannot start, the old session is resumed and the caller
is told. New event `session-renewed` and `AgentSummary.freshSession`. Works on Claude Code, Codex and Antigravity. Nothing calls
it yet, so there is no telemetry: that comes with the card that decides when to renew.

Checked on the real CLI (2.1.354, no turn run): a session that took no message cannot be resumed ("No conversation found"),
but the same `--session-id` can be started again; an idle process answers `interrupt` in 0.4 s.

Pages: [agent-supervisor](../pages/agent-supervisor.md#a-new-session-behind-the-same-agent), [protocol](../pages/protocol.md).
