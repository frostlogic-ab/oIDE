## [2026-12-12] build | Telemetry catalogue split into one file per section

`packages/protocol/src/telemetry.ts` (1,747 lines, one 1,250-line `TELEMETRY_EVENTS` object) was the
file parallel agent branches conflicted on most, because every change adds its event there. It is now
the folder `packages/protocol/src/telemetry/`: `buckets.ts`, `values.ts`, `screens.ts`, `define.ts`
(`def`, `Ms`, `SmallCount`, internal), `ipc.ts`, `catalogue.ts` (spreads the sections into
`TELEMETRY_EVENTS`, plus validation) and `events/<section>.ts` for `app`, `agents`, `source-control`,
`files`, `artifacts`, `design`, `boards`, `autopilot` and `workspace`. A pure move: the same 159
events byte for byte and the same public names from `@oide/protocol`. A new test fails when an event
name is declared in two sections (the spread would silently keep only one). Settings › Privacy now
lists events grouped by section. Updated [telemetry](../pages/telemetry.md) (source of truth,
Adding an event, Testing), CLAUDE.md, CONTRIBUTING.md and an amendment note on ADR 0011.
