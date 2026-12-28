## [2026-12-28] build | Who may use a Vault entry

`VaultAccess` (`services/vault/access.ts`): an agent's request, the person's answer (once, session, always for the agent or its project, denied), access
given in advance, and revoke. Commands `vault.listRequests`, `answerRequest`, `listAccess`, `giveAccess` and `revokeAccess`, event
`vault.accessChanged`. Always access is encrypted in `vault_grants`; the rest is in memory. Access for a project covers unattended agents only with
its own mark. A use outside the entry's hosts and commands is allowed once or not at all. Nothing goes through the permission prompts. Agents
cannot ask yet: that is the next card. Telemetry: `vault_request_decided`. Updated [vault](../pages/vault.md), [security](../pages/security.md),
[storage](../pages/storage.md), [telemetry](../pages/telemetry.md) and [ADR 0068](../../adr/0068-the-vault.md).
