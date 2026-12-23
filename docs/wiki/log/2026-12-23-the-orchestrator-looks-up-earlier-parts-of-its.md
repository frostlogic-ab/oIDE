## [2026-12-23] build | The orchestrator looks up earlier parts of its thread

The orchestrator got two read-only tools, `thread_search` and `thread_read`, over the stored events of every orchestrator
agent of this computer ([orchestrator](../pages/orchestrator.md#looking-up-the-thread),
[mcp-server](../pages/mcp-server.md#tools)). The panel's line builder moved to
`packages/protocol/src/orchestrator-transcript.ts` so both show the same lines; it now also leaves out the quiet reply
(`NOTHING_TO_SAY`), which the panel used to show. The request being answered now is left out of a look-up, because every
answer says that what it holds was already handled. New telemetry event: `orchestrator_thread`.
