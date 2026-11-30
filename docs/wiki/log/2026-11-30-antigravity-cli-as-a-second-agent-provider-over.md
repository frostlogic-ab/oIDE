## [2026-11-30] decision | Antigravity CLI as a second agent provider, over ACP

oIDE now runs Antigravity agents on the user's own `agy`, Google's Antigravity CLI, as well as Claude Code agents.
The decision is [ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md). Codex and Cursor can follow on the same driver.

**Why ACP and not `agy -p`.** `agy -p --output-format stream-json` cannot hand permission prompts to another program.
`agy acp` (the Agent Client Protocol) can: it sends `session/request_permission`, takes MCP servers per session, and supports resume, cancel, mode and model switching.

**How it was checked.** Against the real, signed-in agy 1.5.20.
- Every shape oIDE relies on was recorded, scrubbed and kept in `tools/agy-fixtures`.
- Tests replay only those recordings.
- An opt-in test drives the live agy (`OIDE_REAL_AGY=1`).

**Findings from the recordings:**
- **Modes** `default` / `accept-edits` / `auto` / `plan` map onto oIDE's modes.
- **Models:** `session/set_model` takes an `agy models` slug, which carries the thinking level.
- **System prompt:** `_meta.antigravity.systemPrompt.append` applies the oIDE contract.
- **Tool names:** MCP tools are `mcp_<server>_<tool>`, and todos come from the `update_steps` tool.
- **Sign-in:** a fresh app-data folder is still signed in, so there is one Antigravity sign-in.
- **Edits:** agy edited workspace files without asking and ignored the client's file-system capability.
  So Antigravity agents work only in worktrees, and an untrusted project with `.agents/hooks.json` or `mcp_config.json` cannot start them.

**Settings.** The nav is now grouped Agent CLIs / Work / App. Models moved into Claude Code as a tab.

**Pages:**
- New: [antigravity](../pages/antigravity.md).
- Updated: [screen-settings](../pages/screen-settings.md), [screen-spawn](../pages/screen-spawn.md), [agent-supervisor](../pages/agent-supervisor.md),
  [cli-integration](../pages/cli-integration.md), [mcp-server](../pages/mcp-server.md), [claude-accounts](../pages/claude-accounts.md),
  [security](../pages/security.md), [constraints](../pages/constraints.md), [telemetry](../pages/telemetry.md), [testing](../pages/testing.md),
  [protocol](../pages/protocol.md), [screen-wall](../pages/screen-wall.md), [screen-focus](../pages/screen-focus.md),
  [desktop-shell](../pages/desktop-shell.md), [open-questions](../pages/open-questions.md) (question 21: Google's terms).
