## [2026-12-14] build | Focus: an expanded tool line shows the full command it ran

A Focus tool line showed a label clipped to 120 characters, and expanding it showed only the output, so the
command the agent wrote was never visible in full. `toolInputDetail` (`model/transcript.ts`) now returns what a
call asked for, unclipped. For a command (Claude Code Bash / PowerShell, Codex's translated `Bash`, agy
`run_command`) that is the command with its description, cwd, timeout and background flag. Grep / Glob, WebFetch,
WebSearch and MCP calls get their inputs; MCP arguments are pretty JSON capped at 4,000 characters. `ToolLineView`
shows it as a Command / Input block with a Copy button above the output. A line that has a block can be expanded
while it is still running. Labels and subagent steps carry their full text as a tooltip. Markdown export writes
commands in full in a fence. No telemetry: this only shows data the renderer already holds.
See [screen-focus](../pages/screen-focus.md).
