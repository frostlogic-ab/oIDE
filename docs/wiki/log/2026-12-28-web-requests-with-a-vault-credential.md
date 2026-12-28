## [2026-12-28] build | Web requests with a Vault credential

`vault_fetch` in oIDE's MCP server: the agent describes a web request, the person allows it (method and full URL shown), and `VaultFetches`
(`services/vault/fetch.ts`) sends it with a token or login added. The agent gets the answer with the value removed (`services/vault/redact.ts`). HTTPS to the
entry's hosts only, no redirects, no proxy; ended by a revoke, archive or lock, and logged with method, host, path and status or why it was stopped. A host that is not the
entry's, also a look-alike one, asks the person and can only be allowed once. Known limits: networks that need a proxy cannot be used, and the request the person sees does not
show the agent's body or headers. Telemetry: `vault_fetch_ended`. Updated [vault](../pages/vault.md), [mcp-server](../pages/mcp-server.md),
[security](../pages/security.md) and [telemetry](../pages/telemetry.md).
