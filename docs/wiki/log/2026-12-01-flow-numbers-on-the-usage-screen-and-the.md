## [2026-12-01] build | Flow numbers on the Usage screen and the board header

The Usage screen showed what the agents consumed, not what came out. Main now records the moments of
each branch agent's flow in a local `flow_events` table (migration 6, `FlowRepo`): started, submitted,
the verification gate's end with its rounds, the user's feedback, a PR opened, merged (with the agent's
tokens) or discarded, and the card it was started on with the time a person approved that card. Ids,
kinds, times and small numbers only; the rows go with the agent on "Delete permanently" and stay when it
is archived.

`usage.stats` gains a `flow` part (`usage-flow.ts`): lead time (approval or start → merge, median and
90th percentile), working time, waiting time (ready → the person's feedback or merge), first-pass yield,
fix rounds, outcome and tokens per merged change, per project and overall, plus weekly lead time and
yield. The Usage screen shows them in a Flow section (tiles only for numbers with data, two single-hue
weekly charts with screen-reader tables, "No data" weeks), and the board header shows one quiet line
from the new `usage.boardFlow`. Autopilot will pass the approval time it spends to
`AgentsService.noteCardStarted`. Local only: no telemetry event carries any of it.

Pages: [screen-usage](../pages/screen-usage.md), [storage](../pages/storage.md),
[verification](../pages/verification.md), [telemetry](../pages/telemetry.md).
