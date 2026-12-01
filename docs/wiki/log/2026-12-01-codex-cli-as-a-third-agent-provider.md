## [2026-12-01] build | Codex CLI as a third agent provider

Ingested the user's own `codex-cli 0.172.0` (help output saved as `raw/codex-cli-help-0.172.0.txt`). Codex has no
ACP of its own but its own app-server protocol (JSON-RPC over stdio), with approval requests a client answers, MCP
servers per thread as config overrides, `thread/resume`, per-turn mode and model, `turn/interrupt` and plan usage.
So no adapter is needed: ADR 0040 adds `codex` as a provider with a new `CodexDriver` (`packages/agent-core/src/codex/`).
Codex's calls are shown with Claude Code's tool names, so the permission rules and "Always" apply as written; Plan
declines file changes in oIDE because Codex's read-only sandbox lets an accepted change through. Main gets a
`CodexCliService` (`codex login status`, `codex debug models`), sign-in through `codex login`, plan usage windows;
the renderer gets Settings › Codex, Spawn's Codex option, the Wall badge, the Focus model menu and a status-bar chip.
Tests replay real recordings (`tools/codex-fixtures`); the opt-in conformance test passed against the real Codex.

Pages: [codex](../pages/codex.md) (new), [agent-supervisor](../pages/agent-supervisor.md),
[screen-spawn](../pages/screen-spawn.md), [screen-settings](../pages/screen-settings.md),
[constraints](../pages/constraints.md), [telemetry](../pages/telemetry.md).
