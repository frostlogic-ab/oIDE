## [2026-12-23] build | The orchestrator's thread keeps its transcript past 30 days

The clean-up at startup deleted every event older than 30 days of an agent that is not archived. An orchestrator is
normally never archived, so the start of the person's one continuous thread went away. `EventsRepo.compactOlderThan` now
treats orchestrator agents like archived ones: the words, replies and tool calls stay, bookkeeping events go into a
summary row, raw lines are dropped and long tool output is cut ([storage](../pages/storage.md#events),
[orchestrator](../pages/orchestrator.md#one-continuous-thread)). What an earlier start deleted does not come back.

`tools/orchestrator-context/report.mjs` says so too: with old `usage` events gone and the text kept, messages and turns
go back further than calls and tokens. No telemetry: nothing the person does changed.
