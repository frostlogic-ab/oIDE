## [2026-12-25] build | SpannerCG's tools load from the start (alwaysLoad)

Claude Code defers MCP tools, and 31 of 71 Autopilot agents never loaded `spannercg_explore`. A built-in extension's MCP server can now
set `alwaysLoad` in its manifest, and spannercg does. It goes into the agent's `mcp.json`, also through oIDE's launcher. Other extensions
get a warning instead, and Antigravity and Codex get the same servers as before.

Checked with real sessions on CLI 2.1.354: agents started by oIDE called `spannercg_explore` without `ToolSearch` first. It costs about
860 tokens in the first request. Whether agents use the tool more is counted after release, together with the sister card.

See [cli-integration](../pages/cli-integration.md) and [extensions](../pages/extensions.md). No new telemetry: the option is fixed in the
manifest, so there is nothing to count per user.
