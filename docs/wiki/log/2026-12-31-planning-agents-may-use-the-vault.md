## [2026-12-31] decision | Planning agents may use the Vault

A board's planning agent now has `vault_list`, `vault_ask`, `vault_fetch` and `vault_run`, for example to read an API that needs a token while it plans
([ADR 0068](../../adr/0068-the-vault.md), second amendment of 2026-12-31; [vault](../pages/vault.md#asking-vault_list-and-vault_ask), [kanban-boards](../pages/kanban-boards.md#plan-with-an-agent)).
The person answers each request. It still has no Bash, edits, web tools or MCP servers.

Its subagents see the same tools, so main refuses them all four (`services/vault/planner.ts`); the MCP server passes on the tool use id for that.
SSH keys come later: `mayUseVaultSsh` leaves planners out, and `vault_ask` for a key says so without asking anyone ([vault-ssh](../pages/vault-ssh.md)).
