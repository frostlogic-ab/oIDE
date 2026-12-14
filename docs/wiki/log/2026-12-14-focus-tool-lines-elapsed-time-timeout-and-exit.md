## [2026-12-14] build | Focus tool lines: elapsed time, timeout and exit code for commands

Focus command lines (Bash, PowerShell, Codex commands, agy `run_command`) now read `running 1m 12s · times out in 3m 48s`
while they run (their own once-a-second clock, so finished lines never re-render), `exit N` once finished when the
result reports it, and `in the background` once a background launch result arrives. Claude Code's failed-command
result was not recorded yet, so `record.mjs --background exit` adds `real-background-exit.jsonl` (CLI 2.1.333:
`Exit code 2` first line). Pages: [screen-focus](../pages/screen-focus.md), [cli-integration](../pages/cli-integration.md).
