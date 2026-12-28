## [2026-12-28] build | The Vault's commands

`VaultService` and the commands `vault.status`, `create`, `unlock`, `lock`, `recover` and `replaceRecoveryCode`, with the event
`vault.changed`. Off without `OIDE_VAULT_PREVIEW=1`, until the security review. Locked at every start; a growing wait after 3
wrong tries, counted for all callers; each step in the audit log. The orchestrator is refused every one of them. Telemetry:
`vault_created`, `vault_unlocked`. Updated [vault](../pages/vault.md), [security](../pages/security.md),
[telemetry](../pages/telemetry.md) and [ADR 0068](../../adr/0068-the-vault.md).
