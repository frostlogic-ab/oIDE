## [2026-12-28] build | A Vault call cut off by a quit waits on after the restart

An agent whose `vault_ask`, `vault_fetch` or `vault_run` still waited when oIDE quit was not shown as waiting after the restart. The MCP server's `close` returns before
its cut-off calls hear of it, and `Supervisor.shutdown` had marked every working agent `stopped` by then, so `VaultAsks.end` took the quit for the person's stop and
dropped the wait. `VaultAsks.dispose` now ends those calls just before the agents are stopped, while a stop by the person can still be told apart. Tests: a quit and a
restore on the real supervisor (`waiting.test.ts`), and a restart of the built web server (`web-vault.spec.ts`). No new telemetry: `vault_ask_waited` already counts
these calls as `dropped`. Page: [vault](../pages/vault.md#after-a-restart).
