## [2026-12-21] build | Orchestrator parity: oide_commands and oide_invoke over the IPC command set

The orchestrator can now do everything the person can in oIDE. `oide_commands` lists the IPC `Commands` registry by
area or search, with each command's JSDoc and the JSON Schema of its input. `oide_invoke` runs one command through the
window's own router, so it gets the same validation, handler, output, error and live events. There is no allow-list.
The only commands left out are the native pickers, sign-in, the countdown's own buttons and the person's own channel.
A command in `CONFIRM_COMMANDS` waits for the approval countdown. That map now also covers Bypass through
`agents.setMode`, project permission rules, every command whose handler or service opens a native confirmation, and
typing into a terminal. A new confirmation-coverage test fails when a handler that confirms is not in the map. All
102 commands that had no JSDoc in `ipc.ts` now have one, and a test fails for any new command without a JSDoc. Pages:
[orchestrator](../pages/orchestrator.md#every-command-oide_commands-and-oide_invoke),
[mcp-server](../pages/mcp-server.md#tools), [telemetry](../pages/telemetry.md) (`orchestrator_invoke` is sent now).
