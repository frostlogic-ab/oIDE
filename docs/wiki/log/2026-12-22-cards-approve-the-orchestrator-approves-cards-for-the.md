## [2026-12-22] decision | cards_approve: the orchestrator approves cards for the person

The orchestrator could not approve a card when asked: `board_update` approves nothing, and the window's commands need a
hash it never sees. `cards_approve { boardId, cardIds, version, asIs? }` (orchestrator only) does it for the person: only in
a turn the person's words started, only for cards that still read as they did at the version it read, and after one
countdown that names them. The window's own `artifacts.boardApply` and `artifacts.boardApprove` write the approvals. The
answer says per card what happened and whether Autopilot starts it. New event `orchestrator_cards_approve`.

ADR 0037 is amended: it said no MCP tool writes an approval. `board_update` still approves nothing for any agent.

Pages: [orchestrator](../pages/orchestrator.md#approving-cards-cards_approve), [mcp-server](../pages/mcp-server.md),
[kanban-boards](../pages/kanban-boards.md#approval-by-a-person), [security](../pages/security.md#board-card-approvals),
[telemetry](../pages/telemetry.md).
