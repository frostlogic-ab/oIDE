## [2026-12-21] build | Orchestrator MCP tool ui_open

The orchestrator can move the window for the person: `ui_open { target: screen | artifact | card | agent | settings }`,
offered to and accepted from the orchestrator agent only. Main checks every id against live state and sends the
window the user used last a `ui.open` event, which the renderer opens with its router (an artifact agent in its
artifact's Agent panel); an unknown id or no open window is refused with a reason. Schemas in
`packages/protocol/src/ui-open.ts`; the contract names the tool in drive mode; new telemetry event
`orchestrator_ui_open`. Pages: [orchestrator](../pages/orchestrator.md#showing-the-person-something-ui_open),
[telemetry](../pages/telemetry.md).
