## [2026-12-01] build | Reviewer answers each acceptance criterion

Second half of the card "Acceptance criteria: from the card to the reviewer's verdict", now that the
reviewer agent (ADR 0034) is on `main`. `ReviewerService` takes the criteria of the builder's goal
(else of its card), lists them numbered as data in the reviewer's first message, and refuses a
`submit_verdict` that does not answer each one ("Answer criteria 1 to 4"). Any unmet criterion makes
the verdict fail; `ReviewVerdict.criteria` keeps the text as reviewed, `criteriaChanged` says the card
changed since the builder started. Send feedback puts the unmet criteria and the reviewer's notes
first. Review shows "3 of 4 criteria met", the Wall tile "Review: fail · 1 of 4 criteria unmet", the
card panel each answer. Telemetry: `review_agent_run` gains `criteria` and `unmet` count buckets. The
parser now also ends the list at a paragraph or `---` after it, so a goal's latest comments are never
read as criteria.

Pages: [../pages/verification.md](../pages/verification.md#acceptance-criteria),
[../pages/kanban-boards.md](../pages/kanban-boards.md#acceptance-criteria),
[../pages/mcp-server.md](../pages/mcp-server.md), [../pages/screen-review.md](../pages/screen-review.md),
[../pages/screen-wall.md](../pages/screen-wall.md), [../pages/telemetry.md](../pages/telemetry.md).
