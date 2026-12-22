## [2026-12-22] build | Event notices to the orchestrator say how Autopilot stands

The orchestrator heard "20 approved cards passed triage" in an event notice and added "Autopilot is off" from memory.
Every event notice now carries the Autopilot state as it is when the notice is sent (`HeardEventsNotice.autopilot`):
paused or not, the boards that are on (at most 10, the rest counted) with their project and last known hold. It comes
from the new `AutopilotService.switches()`, which reads the saved switches, so it is right before the first evaluation
too. The notice says it in one line after the events; when it could not be read, the line says to call
`autopilot.status`. The contract says it replaces anything remembered.

`AUTOPILOT_HOLD_REASONS` moved to `packages/protocol/src/autopilot-holds.ts` (still exported from `autopilot.ts`):
`agent.ts` needs it, and `autopilot.ts` imports `agent.ts`. No new telemetry: `orchestrator_notice` counts notices.

Pages: [orchestrator](../pages/orchestrator.md#what-the-orchestrator-hears-mainservicesorchestrator-heardts),
[autopilot](../pages/autopilot.md).
