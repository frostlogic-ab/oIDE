## [2026-12-11] build | Gate batches shown: Wall tile, Review, status bar, board card line and the project setting

Card "Show gate batches: Wall tile, Review, board card line and the project setting"
([ADR 0050](../../adr/0050-gate-batches-check-several-submissions-together-on-one.md)). Settings › Projects › Checks has
**Check submitted work together** (Auto, Off, Up to 2…10; `agents.verification.gateBatch`, now an allow-listed setting
key). `checksRun` carries what a person needs to see: `waiting: 'batch'` with `waitingUntil`, `together`, and
`failedBatch` with its `culprits`; the words live in `packages/protocol/src/gate-batch.ts`. The Wall tile's checks step,
Review's "Checked together" card (members as links, stacked commit, whose failure it was), the status bar's "Checks · 3
together · 2 waiting" and one oIDE line per batch on each member's card read it. A failure is pinned on a member only
once the gate compared it with main (`settleFailure`). Until the bisection card lands, "finding
which change failed" covers the members' runs alone after a failed batch. Pages:
[verification](../pages/verification.md#gate-batches), [screen-wall](../pages/screen-wall.md),
[screen-review](../pages/screen-review.md), [screen-settings](../pages/screen-settings.md),
[kanban-boards](../pages/kanban-boards.md), [desktop-shell](../pages/desktop-shell.md),
[telemetry](../pages/telemetry.md).
