## [2026-12-28] build | Agents carry on when the Vault is locked or nobody answers

A `vault_ask` call waits 10 minutes at most, also for a locked Vault. Then the agent goes on with other work or ends its turn, so it holds no running slot. Its request stays
open, and the later answer or the unlock reaches it as one message through `send`. Agents over budget, stopped or at their plan limit are not woken; the request then says why.
`vault.unlock` answers with how many agents carry on and how many still need an answer. Requests made while the Vault was unlocked survive a restart, encrypted in
`vault_requests` (migration 22). New event `vault_agent_told`.

Pages: [vault](../pages/vault.md), [telemetry](../pages/telemetry.md), [mcp-server](../pages/mcp-server.md), [agent-supervisor](../pages/agent-supervisor.md),
[storage](../pages/storage.md), [ADR 0068](../../adr/0068-the-vault.md).
