## [2026-12-22] build | Drive mode shows the orchestrator's card approvals

`cards_approve` does not run through `oide_invoke`, so drive mode did not show it and the panel said "Used cards
approve". It now uses `OrchestratorDriveService` itself, with an optional `mode`: the board opens on the first card to
approve before the countdown, that card pulses once approved, and while the person has the window the call is refused
(telemetry outcome `paused`). Background mode never moves the window. The panel says "Approved *Fix login*" or "Approved
*3 cards*"; a call that approved nothing shows as failed.

`apps/desktop/e2e/orchestrator-approve.spec.ts` covers the whole path with the fake CLI (`fake-cards-approve:` lines):
the person asks, the countdown runs out, the card is approved, and Autopilot starts its agent; Cancel starts nothing.

Pages: [orchestrator](../pages/orchestrator.md#drive-or-background), [mcp-server](../pages/mcp-server.md),
[telemetry](../pages/telemetry.md).
