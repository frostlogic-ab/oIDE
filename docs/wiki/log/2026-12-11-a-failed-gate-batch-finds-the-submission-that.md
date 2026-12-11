## [2026-12-11] build | A failed gate batch finds the submission that broke it

Card "Failed gate batch: find which submission broke it (main first, then bisection) and send each builder only its own
failures" ([ADR 0050 amendment](../../adr/0050-gate-batches-check-several-submissions-together-on-one.md#amendment-2026-12-11-finding-the-culprit)).
A failed batch used to cost every member a run of its own. Now its failed checks run on the target first (all fail there:
everyone `base-failing`, nothing sent), then the one member whose changes touch the failing test files runs alone, then
halves (`BatchHunt`, `gate-batch-hunt.ts`), at most 2·⌈log2 n⌉ runs. A builder only ever hears of its own run. Work that
fails only together passes the gate, gets a comment on its card and lands one at a time (`landsAlone`). New:
`ChecksRun.batch.mainFails`, `BaseChecksService.compare({ sha })`, `GitService.changedFilesOf`, `gate_batch.part` and
`main_fails`. Pages: [verification](../pages/verification.md#gate-batch-attribution), [telemetry](../pages/telemetry.md).
