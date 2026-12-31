## [2026-12-31] decision | Research agents may use the Vault

A research agent that had to check a server had no SSH agent and no Vault tool. It now has the same as a code agent: `vault_list`, `vault_ask`, `vault_fetch`,
`vault_run` and its own socket ([ADR 0068](../../adr/0068-the-vault.md), amendment 2026-12-31; [vault](../pages/vault.md#asking-vault_list-and-vault_ask),
[research](../pages/research.md#the-launch-and-its-rules)).

Who may use the Vault was written down in several places. It is now one rule, `mayUseVault` in `@oide/protocol`, and which agents get MCP servers is a rule of its own
(`getsServers`), with the result it had. The research contract has lines for the Vault when there is one. Always for a whole project now covers its research
agents too; the guide says so.
