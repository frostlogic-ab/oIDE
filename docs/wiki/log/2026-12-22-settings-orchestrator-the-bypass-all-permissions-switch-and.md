## [2026-12-22] build | Settings › Orchestrator: the Bypass all permissions switch and the panel's Bypass on badge

The person can now turn on the orchestrator's `bypassApprovals`
([ADR 0063](../../adr/0063-the-orchestrator-can-skip-its-approvals-when-the.md)) in Settings › Orchestrator › Approvals. While it
is on, the switch's description warns what can influence the orchestrator and lists what still waits for the person, and
Countdown is disabled with its number kept. The panel's header shows an amber "Bypass on" button that opens the setting (new
Settings anchor `orchestrator-approvals`), so a guard that is off stays visible.

`e2e/orchestrator-bypass.spec.ts` checks it in the built app with the fake CLI. No new telemetry: `orchestrator.bypassApprovals`
is already an allow-listed setting key, and skipped countdowns are already counted.

Pages: [orchestrator](../pages/orchestrator.md#bypass-all-permissions),
[screen-settings](../pages/screen-settings.md#settings--orchestrator). User guide: `docs/site/guide/security-model.md`.
