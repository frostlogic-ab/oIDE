## [2026-12-22] decision | oide_invoke approves cards only in the person's turn

`cards_approve` refused a turn one of oIDE's notices woke, but `oide_invoke` did not: with `artifacts.boardApprove`, or an
`artifacts.boardApply` batch that adds a card to the queue, text in a notice could steer the orchestrator into starting
work nobody asked for, with no countdown at all while Bypass all permissions is on. `OrchestratorCommandsService` now
asks `OrchestratorService.turnFromPerson` and refuses both (`not-asked`) before the window moves or a countdown shows.
A batch that approves nothing still runs, and so does every other command. No new telemetry: the refusal counts as
`orchestrator_invoke` with `ok: false`.

ADR 0037 is amended. Pages: [orchestrator](../pages/orchestrator.md#every-command-oide_commands-and-oide_invoke),
[security](../pages/security.md#board-card-approvals).
