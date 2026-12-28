## [2026-12-28] build | Model keys can move into the Vault

On a server an agent can read `SecretStore`, so the unlocked Vault now offers to take the keys of custom models. New: system entries (`vault_system`, migration 24), apart
from the person's entries, so no agent sees or gets one; the move (`services/vault/move.ts`), one transaction that writes, reads back, compares and deletes; `ModelKeys`
(`security/model-keys.ts`), the only code that knows where a key is, held to it by `test/model-keys-one-place.test.ts`. An agent whose model key is in the locked Vault waits in the
queue without a slot and starts after the unlock, with its session when it had worked before, also over a restart (`AgentSummary.started`). The same move is meant for the tokens of MCP servers. Security review: no open finding of high or medium severity; an old backup may
still hold a moved key. Telemetry: `vault_system_moved`. Updated [vault](../pages/vault.md), [vault-security-review](../pages/vault-security-review.md),
[screen-vault](../pages/screen-vault.md), [screen-settings](../pages/screen-settings.md), [storage](../pages/storage.md), [security](../pages/security.md),
[agent-supervisor](../pages/agent-supervisor.md), [telemetry](../pages/telemetry.md), the guide and ADR 0068 (amendment).
