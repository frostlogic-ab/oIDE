## [2026-12-22] build | The orchestrator approves cards when asked, and a move says it approved nothing

The orchestrator had `cards_approve`, but its instructions pointed elsewhere: every card request went to the board's
agent, which cannot approve, and the feature map named `artifacts.boardApprove`, whose hash it cannot get. Its contract
now has an `approving` rule (read the cards, call the tool itself, only for cards the person asked for, say why nothing
starts yet), with Bypass on or off, and the feature files, the worked example and its own `board_update` description
name the tool. `board_update` also answers with a `note` when a card it put into the queue stays there: it is not
approved, and who can approve it ([orchestrator](../pages/orchestrator.md#approving-cards-cards_approve),
[mcp-server](../pages/mcp-server.md#tools), [kanban-boards](../pages/kanban-boards.md#approval-by-a-person)).
