## [2026-12-28] build | MCP tokens can move into the Vault

The second kind of [system entry](../pages/vault.md#where-an-mcp-servers-tokens-are-securitymcp-tokensts), after the model keys: OAuth tokens, header tokens and secret variables of the person's MCP
servers, with an offer of their own. New: `McpTokens` (`security/mcp-tokens.ts`), the only code that knows where they are; `packages/extension-host` still sees only its `SecretStore` interface, which can now be
locked (`SecretsLockedError`). An agent that gets such a server waits in the queue without a slot while the Vault is locked (`vaultWait.mcpTokens`), one that gets none starts. A token renewed while it is locked is
kept in memory until the unlock, and lost if oIDE stops first. The proxy answers 423 and names the Vault. Signing in and adding a token say to unlock first. The secrets of extensions and the voice keys stay in
`SecretStore`. Renamed: the supervisor's `modelKeysChanged` is `keysChanged`. Telemetry: `vault_system_moved` has the kind `mcp-tokens`. Security review by a second agent: two high and four medium findings, all fixed, none open. Among them, also without a Vault:
parallel refreshes no longer lose a sign-in, and a token that lives under a minute is no longer refreshed without end.
Updated [vault](../pages/vault.md), [vault-security-review](../pages/vault-security-review.md), [marketplace](../pages/marketplace.md), [extensions](../pages/extensions.md),
[security](../pages/security.md), [storage](../pages/storage.md), [agent-supervisor](../pages/agent-supervisor.md), [screen-vault](../pages/screen-vault.md),
[screen-marketplace](../pages/screen-marketplace.md), [screen-focus](../pages/screen-focus.md), [screen-wall](../pages/screen-wall.md), [telemetry](../pages/telemetry.md), the guide and ADR 0068 (amendment).
