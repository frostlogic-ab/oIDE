## [2026-12-21] build | Start triage button under the board's plan column

The board's plan column (`boardPlanColumn`, Proposed on a new board, whatever it is renamed to) has a
**Start triage** button under its New card row. It calls `artifacts.triageProposed`, selects the new triage
conversation in the Agent panel and says so in a toast; it is disabled with the reason when the column is
empty or the board is in no project, and reads **Triaging…** (opening that conversation) while a proposed
triage is live. The dev build's mock supports `artifacts.triageProposed`. Pages:
[kanban-boards › Triage proposed cards](../pages/kanban-boards.md#triage-proposed-cards), linked from
[autopilot › Triage of proposed cards](../pages/autopilot.md#triage-of-proposed-cards).
