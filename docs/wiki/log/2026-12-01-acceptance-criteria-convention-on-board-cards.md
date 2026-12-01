## [2026-12-01] build | Acceptance criteria convention on board cards

First half of the card "Acceptance criteria: from the card to the reviewer's verdict". A card's
description (or a goal) can carry an `## Acceptance criteria` list; `acceptanceCriteria(markdown)` in
`packages/protocol/src/board.ts` reads it (any heading level and case, checkbox stripped, code fences
ignored, at most 30 items of 500 characters). The card panel gets **Add acceptance criteria** (heading
and one empty item, cursor on it, once), and `goalForCard` tells the builder "The acceptance criteria
above are how this work will be judged." when there are some. The reviewer's per-criterion verdict
waits for the reviewer agent (its `ReviewerService` and `submit_verdict` are not on `main` yet).

Pages: [../pages/kanban-boards.md](../pages/kanban-boards.md#acceptance-criteria),
[../pages/screen-artifacts.md](../pages/screen-artifacts.md).
