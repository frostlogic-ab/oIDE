## [2026-12-21] build | Say so when a permission prompt expired, and let the CLI wait longer

The orchestrator said oIDE "timed out". Measured on CLI 2.1.354: the CLI drops a call to an HTTP MCP server after 60
seconds, so every prompt nobody answered within a minute died, for every Claude Code agent. oIDE now passes the
documented per-server `timeout` (100000000 ms, the CLI's own default for a whole call) on its `oide` entry
([cli-integration.md](../pages/cli-integration.md), "Permission prompt tool contract"; `record.mjs --unanswered`).

A prompt whose call the CLI drops anyway ends with `permission-resolved.reason: 'expired'`
([mcp-server.md](../pages/mcp-server.md), [protocol.md](../pages/protocol.md)). Before this, a dropped `permission_prompt`
call was not noticed at all: its prompt stayed on screen and answering it did nothing. The orchestrator's panel
([orchestrator.md](../pages/orchestrator.md)) and Focus ([screen-focus.md](../pages/screen-focus.md)) each show one line
naming what was asked. New event `permission_expired` ([telemetry.md](../pages/telemetry.md)): tool category and wait only.
