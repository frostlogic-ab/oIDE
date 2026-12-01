## [2026-12-01] build | Teaching tips for board approvals, Blocked by and column roles

Five one-time teaching tips (`OnceTip`, no new component, store or setting) teach the board rules that
shipped with [ADR 0037](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md) the first time
a person meets them: `board.queue-approves` ("Approved by you" in the card panel), `board.not-approved`
(the chip on a queue card an agent or a pull put there), `board.changed-since-approved` (Approve on a
card changed since its approval), `board.blocked` (the Blocked chip) and `board.roles` (the first role
select in board settings › Columns, `inDialog`). The queue tips need a queue role, so a board without
roles shows none of them. Pages: [design-system](../pages/design-system.md#current-tips),
[kanban-boards](../pages/kanban-boards.md#approval-by-a-person),
[screen-artifacts](../pages/screen-artifacts.md). Telemetry: `tip_closed` covers the new ids through
`TIP_IDS`; no new event.
