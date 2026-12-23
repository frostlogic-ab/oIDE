## [2026-12-23] build | The orchestrator's heaviest reads and commands answer in a short form

A few answers filled most of the orchestrator's context, and most of each was never used (`agents_list` 9,100 tokens,
`artifacts.boardApply` 7,000 for the whole board after one change).

- `ORCHESTRATOR_SHORT_ANSWERS` (`packages/protocol/src/orchestrator-short-answers.ts`): `oide_invoke` answers
  `artifacts.boardApply`, `agents.list`, `agents.spawn`, `extensions.index`, `extensions.installed`, `artifacts.list` and
  `settings.get` in short, after the drive's highlight has read the whole output. `full: true` answers everything, and
  `path` one part of `settings.get`. The window's own calls are unchanged.
- `agents_list` for the orchestrator: agents that need the person first, then the working ones; idle ones are counted
  unless `all` or `projectId` asks for them. `board_read` of a whole board only counts done cards. Other agents get the
  answers they had.
- `AgentsBackend.list` now answers `{ agents, idle?, short? }`, not a bare list.
- `artifacts.list` saves about half, not four fifths: most of an artifact's meta is what the short form keeps.

Telemetry: `orchestrator_invoke` gets an optional `full`, to see how often a short answer is not enough.

Pages: [orchestrator](../pages/orchestrator.md), [mcp-server](../pages/mcp-server.md),
[telemetry](../pages/telemetry.md).
