## [2026-12-15] build | agent-core recognises Auto mode blocks (autoBlocked)

Card c_q5zgyxovc0. agent-core's parser now turns a Claude Code Auto-mode classifier block (an `is_error` tool_result
with `tool_result_meta` `non_execution_kind:"automode-blocked"`) into an `auto-denied` event with the tool and the
permission prompt's summary (`summarizeTool`, moved to `@oide/protocol`). The reducer sets `AgentSummary.autoBlocked`
when a turn ends with blocks the agent never got done, and clears it on the person's next message or a mode change.
A person's deny, a rule deny and a prompt denied at quit are not counted. Codex and Antigravity are unchanged.
Pages: [agent-supervisor](../pages/agent-supervisor.md#status-derivation-reducer),
[protocol](../pages/protocol.md#additions-log), [cli-integration](../pages/cli-integration.md#auto-mode-denials).
Showing it (Agent panel, Focus, notifications) is left to the cards it blocks.
