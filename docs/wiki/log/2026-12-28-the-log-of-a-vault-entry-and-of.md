## [2026-12-28] build | The log of a Vault entry and of the whole Vault

The Vault's screen has a tab Log, and so has each entry (`screens/Vault/VaultLog.tsx`): by day, one row for each ask of an agent with its
reason, decision and result, which opens to the rest, Open agent and Revoke access. The whole log has filters for agent and project and
says whether a row was changed or is missing. New commands `vault.readLog` and `vault.checkLog`, event `vault.logChanged`. Rows of an agent's
use now carry `ask`, which joins them, and `access`, what let the agent in. A request that access given meanwhile covers is now always logged,
and an "always for the project" answer keeps the agent on its row. Telemetry: `vault_log_checked`. Updated [screen-vault](../pages/screen-vault.md),
[vault](../pages/vault.md) and [telemetry](../pages/telemetry.md).
