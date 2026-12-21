## [2026-12-21] build | The orchestrator's everyday oIDE tools no longer ask

`ui_open` went through the CLI's permission prompt while `oide_invoke`, which can do far more, did not. The orchestrator's
launch now pre-allows `ui_open`, `set_presentation`, `agent_read`, `agent_send`, `artifact_agent_start` and
`artifacts_create` on Claude Code, Antigravity and Codex, from one list (`ORCHESTRATOR_EVERYDAY_TOOLS`), for
`kind: 'orchestrator'` only. `board_update` and `artifacts_write` still ask: they can delete content with no countdown.
Deny and ask rules still win. The two orchestrator e2e specs no longer set Always allow for these tools.

Pages: [orchestrator](../pages/orchestrator.md#tools-that-do-not-ask), [mcp-server](../pages/mcp-server.md),
[antigravity](../pages/antigravity.md), [codex](../pages/codex.md).
