## [2026-12-28] build | Agents see the Vault's entries and ask to use one

`vault_list` and `vault_ask` in oIDE's MCP server, joined to the Vault by `VaultAsks` (`services/vault/ask.ts`). `vault_ask` waits for the
person in every mode, Auto and Bypass too; no answer holds a value. While it waits the agent is `needs-permission` with `vaultWait` in its
summary. A dropped call leaves its request open. Not offered to the orchestrator, reviewers, planning, triage, research, video export and
retrieval agents, nor while the Vault is off or not made. An agent that got a yes cannot use the entry yet, and the answer says so: the SSH
agent, web requests and commands are the next cards. Not verified: how long the real Codex and Antigravity CLIs keep a waiting call open.
Telemetry: `vault_ask_waited`. Updated [vault](../pages/vault.md), [mcp-server](../pages/mcp-server.md),
[agent-supervisor](../pages/agent-supervisor.md), [security](../pages/security.md) and [telemetry](../pages/telemetry.md).
