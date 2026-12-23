## [2026-12-23] build | What fills the orchestrator's context, measured per source

The orchestrator is one conversation resumed for days, and nothing said what its context is made of. Now
`contextReport` (agent-core) counts it from the stored events and `tools/orchestrator-context/report.mjs` prints it from
`oide.db`, opened read-only: numbers, tool names and command names only.
[orchestrator](../pages/orchestrator.md#what-fills-its-context-toolsorchestrator-contextreportmjs) holds the baseline of a
real session: 42k to 285k tokens in a day and a half, about 41% of the growth from notices (estimate), 67% of the notice
turns quiet, three full cache rewrites.

[telemetry](../pages/telemetry.md): `orchestrator_turn` gains a `context` bucket (`contextBucket`, finer than
`tokenBucket`), and the new `orchestrator_notice_turn` says whether a turn a notice woke ended quiet or told. It is its
own event because `orchestrator_turn` counts the person's turns only.
