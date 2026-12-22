## [2026-12-22] build | Autopilot records why each approved card waited

Dispatch held 97% of the runs' time last week and oIDE could not say why. `DispatchWaits`
(`services/dispatch-waits.ts`, `ui_state` key `autopilot:waits`) now keeps, per approved queue card, the one reason it
waits on and the time of each reason before: the board's hold, a blocker, triage sending it back, Autopilot off, oIDE
closed or the computer asleep. When Autopilot starts the card, the times go on its `card_approved` flow event
(`flow_events.dispatch`, migration 19) and add up to approval → start. Usage › Flow's numbers are unchanged.
Telemetry: `autopilot_start` gets `waited` and `waited_most` on a start. Showing the reasons and warning about long
waits are other cards. Updated: [autopilot](../pages/autopilot.md#why-a-card-waited), [storage](../pages/storage.md),
[telemetry](../pages/telemetry.md).
