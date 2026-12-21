## [2026-12-21] build | Autopilot waits for triage: triage conversations for new approvals, builders only for cards triaged ready

`AutopilotService` now gates dispatch on triage (ADR 0057) while `agents.autopilot.triage` is on: an approved card
also needs the triage agent's verdict `ready`; cards waiting for one count as `untriaged` and hold the board with
`triaging`, `needs_person` cards as `needsPerson`. Autopilot starts one triage conversation per board
(`ArtifactAgentService.triage`) or sends a live, idle one the next round (`sendTriageRound`), at most 20 cards,
after 30 s of quiet so several approvals make one round. It keeps Pause, the account lines and the pace but takes
no running slot; a busy, failed or verdict-less round sets `triageProblem` and waits 10 minutes per board, or for
`triageAgain`. A `needs_person` card is triaged again after the person edits or re-approves it. The fixer of a
failing main skips triage. Telemetry `autopilot_triage`; setting key `agents.autopilot.triage`.
Pages: [autopilot › How Autopilot drives triage](../pages/autopilot.md#how-autopilot-drives-triage),
[telemetry](../pages/telemetry.md).
