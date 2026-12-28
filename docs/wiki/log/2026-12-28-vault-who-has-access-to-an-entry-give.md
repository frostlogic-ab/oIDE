## [2026-12-28] build | Vault: who has access to an entry, give it in advance and revoke it

An entry in the Vault's panel has a tab Access, on desktop and phone: which agents and projects may use it, since when, when they last did
and whether they do now. The person gives one agent (this session or always) or a project (always; Autopilot and scheduled agents only with
a tick that is off at first) access before it asks, and revokes it at once; the message says what was closed. `vault.listAccess` answers
`usedAt` and `open` for that, and the log says which access let an agent in (`access` on the row of a use). New events `vault_access_given`
and `vault_access_revoked`. Messages with the name of an entry go when the Vault locks (`vaultToast`). Updated
[screen-vault](../pages/screen-vault.md), [vault](../pages/vault.md) and [telemetry](../pages/telemetry.md).
