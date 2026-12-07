## [2026-12-07] build | Plan with an agent says before Start that it replaces the board's conversation

Starting a plan on a board whose Agent panel already had a conversation ended that conversation (it stays
in History), but the person learned it only afterwards, from a toast. `PlanDialog` now reads the board's
live conversation (`useArtifactAgent`) and says so before Start, in a plain `role="status"` note above
the footer: idle, it names the conversation, says planning ends it and starts a new one, and the button
reads **Start new conversation**; working or waiting on a permission, "<title> is working now." with
**Stop and plan** (`stop: true`). A `busy` answer from main (it started a turn after the dialog opened)
switches to the working note instead of showing main's message. Without a conversation the dialog is
unchanged (Start planning). `PlanDialog.test.tsx` covers the three states and the `busy` race.

Pages: [kanban-boards.md](../pages/kanban-boards.md) (Plan with an agent).
