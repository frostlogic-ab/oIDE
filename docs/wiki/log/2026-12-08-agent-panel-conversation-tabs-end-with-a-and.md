## [2026-12-08] build | Agent panel conversation tabs end with a × and a middle click

An artifact's Agent panel no longer has the square `Conversation menu` button (⋯ › End conversation) next
to its conversation tabs. Each live tab now ends the way a Files tab closes: a × beside it (always shown on
the selected tab, on hover or keyboard focus on the others; it does not select the tab and is not in the
← / → ring) and a middle click on the tab (mousedown cancelled so autoscroll does not start). Both go
through the same end path as before, so a conversation on a turn still asks "Stop it and end the
conversation?" first and an idle one ends at once with the Undo toast. The draft "New conversation" tab has
no ×. The cap message (`artifactConversationCapMessage`) now points at "the × on its tab at the top of the
Agent panel". Pages: [artifacts](../pages/artifacts.md), [screen-artifacts](../pages/screen-artifacts.md),
[kanban-boards](../pages/kanban-boards.md).
