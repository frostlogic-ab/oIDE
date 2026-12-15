## [2026-12-14] build | Focus: background commands in the sidebar, their view and Stop

Focus shows the agent's background commands (`AgentSummary.backgroundCommands`, ADR 0054) like subagents: rows
under the lead and its subagents in the sidebar (finished ones fade into a "Finished" disclosure), a command view
in the main pane (route param `commandId`: command, folder, started at, timeout countdown, status, exit code,
output tail, Stop), a Background commands section in Inspector › Subagents (Open, Stop; the tab label counts them),
and an Open link under the Bash line that launched one. Every Stop asks "Stop this command? The agent keeps
running." before `agents.stopBackgroundCommand`; a failed stop shows its error inline and as a toast. The Wall is
unchanged. Telemetry: none added; `background_command_stopped` is already recorded in main for every stop.

Pages: [screen-focus](../pages/screen-focus.md#background-commands).
