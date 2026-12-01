## [2026-12-01] build | Board cards: Blocked by, column roles and a person's approval

The first step of Autopilot dispatch: the board model now knows which column is the queue and which
columns mean in progress, in review and done (`roles`, set only by the user with `set_roles`), which
cards wait for others (`card.blockedBy`, set by the user or agents; loops, self-blocks and unknown ids
refused; `isBlocked` / `blockersOf`), and whether a **person on this machine** approved a queue card.
Approvals live in oIDE's database (`ui_state`, `BoardApprovals`), never in `board.json`, because a
repo board is a file an agent can edit and a pull can rewrite (SEC-26). Only the user's path in main
writes one (`artifacts.boardApply` moving or adding a card into the queue, `artifacts.boardApprove`);
it ends when the card leaves the queue, whoever moved it, and it no longer holds once the card's
title, body or blockers change ("Changed since you approved it"). Nothing starts agents yet.

Board model still `version: 1`; older builds drop `roles` and `blockedBy` on their next write. New
IPC `artifacts.boardApprovals`, `artifacts.boardApprove`; `artifacts.changed` gains
`change: 'approval'`; telemetry `board_changed.area` gains `roles` and `blockers`, new event
`board_card_approved`. New ADR [0037](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md).
Pages: [kanban-boards](../pages/kanban-boards.md), [screen-artifacts](../pages/screen-artifacts.md),
[security](../pages/security.md), [storage](../pages/storage.md), [telemetry](../pages/telemetry.md).
