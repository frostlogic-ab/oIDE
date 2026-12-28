## [2026-12-28] build | oIDE runs commands with a secret from the Vault

`vault_run` in oIDE's MCP server, joined to the Vault by `VaultRuns` (`services/vault/run.ts`). It asks through the access rules, where a
command now also has `secretIn` (standard input, a variable, two for a login, a temporary file), and a `once` counts for exactly both. No
shell, the program from the PATH only, the agents' environment, forbidden variable names, 10 minutes at most, and the whole process group
ends on revoke, removal, archive, lock, quit and a dropped call. `services/vault/redact.ts` removes the value from the output in several
forms. It protects against accidents only; [vault](../pages/vault.md#what-vault_run-does-not-protect-against) says against what not.
`VaultLogResult` has `stopped`. Not verified: a real run on Windows and macOS (the Windows start of `.cmd` programs is only tested as text).
Telemetry: `vault_command_run`. Updated [vault](../pages/vault.md), [mcp-server](../pages/mcp-server.md),
[security](../pages/security.md) and [telemetry](../pages/telemetry.md).
