## [2026-11-30] build | Read the login shell's PATH when oIDE is opened from the Dock

A user on macOS had to type the full path to `claude` in Settings, and saw git tools such as `gh` as
missing, although a terminal ran them all. oIDE opened from the Dock runs with launchd's PATH
(`/usr/bin:/bin:/usr/sbin:/sbin`), so `~/.local/bin` (claude), `/opt/homebrew/bin` (gh, pnpm) and
nvm's `node` were not on it. Agents got the same PATH (`command not found: pnpm`), and the
browser-preview MCP server (`node …/mcp.js`) did not start. `/usr/bin/git` itself was on it.

Packaged macOS and Linux builds now ask the user's login shell for its PATH at startup
(`apps/desktop/src/main/shell-path.ts`, ADR 0028). Only PATH is read, and it is applied before any
service resolves a tool or restores an agent. The answer is saved in userData. The first start
waits for the shell (at most 5 s); later starts wait at most 1.5 s, then use the saved PATH and take
the fresh answer when it comes. `detectCli` also tries the installers' folders (`knownCliPaths`) after PATH. Settings ›
Diagnostics gains a Shell PATH row, and `app_started` gains `shell_path`, `shell_path_saved` and
`cli_path_set`. A review
pass added the saved PATH, the 250 ms grace after the shell exits, csh/tcsh login through `argv[0]`,
an alias-proof probe and ADR 0028.
Pages: [desktop-shell](../pages/desktop-shell.md), [security](../pages/security.md),
[reliability](../pages/reliability.md), [agent-supervisor](../pages/agent-supervisor.md),
[telemetry](../pages/telemetry.md).
