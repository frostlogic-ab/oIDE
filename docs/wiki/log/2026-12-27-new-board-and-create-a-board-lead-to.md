## [2026-12-27] build | New board… and Create a board… lead to the first board

Autopilot needs a kanban board, but nothing led to one. The Command bar now has **New board…** (board, kanban, cards,
tickets, backlog), and the Autopilot screen without a board says what a board is for and offers **Create a board…**, both
under "No Autopilot runs" and in the inspector's Approved stage. Both open New artifact with Board and the project
chosen (`newArtifactStore.ts`, `NewArtifactDialogHost`; the Artifacts screen hosts it while it is on), and the new board
opens. + New artifact still starts on Doc; "Go to Artifacts" is found by boards and kanban. New event `new_board_opened`.
Pages: [screen-artifacts](../pages/screen-artifacts.md#new-board-from-anywhere),
[screen-autopilot](../pages/screen-autopilot.md#past-runs), [telemetry](../pages/telemetry.md).
