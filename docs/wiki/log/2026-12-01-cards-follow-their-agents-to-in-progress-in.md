## [2026-12-01] build | Cards follow their agents to In progress, In review and Shipped

Main now moves a kanban card linked to an agent as the agent works, instead of relying on the agent
calling `board_update` (Autopilot needs the board to be the true queue).

- `BoardFollowService` (`apps/desktop/src/main/services/board-follow.ts`): an agent id → card index
  built from the boards and refreshed on `artifacts.changed`; on the supervisor's `summary`,
  `archived` and `removed` events it moves the card to in progress (first start), in review (each
  submit, with an oIDE comment quoting the start of the summary), the first done column (merged, with
  "Merged (pull request #N)" or the short commit) and comments "The agent was discarded". Never
  backwards; one batch per step through `ArtifactStore.updateBoard` with author `oide`; what was done
  is kept per agent in `ui_state`, so a restart repeats nothing.
- `goalForCard` no longer asks the agent to move the card or comment on a board with work roles.
- Board UI and `board_read` label `oide` comments **oIDE** (`BOARD_OIDE_AUTHOR`).
- Telemetry: `board_card_followed { step, moved }`.

Pages: [kanban-boards](../pages/kanban-boards.md#cards-follow-their-agents),
[screen-artifacts](../pages/screen-artifacts.md), [telemetry](../pages/telemetry.md).
