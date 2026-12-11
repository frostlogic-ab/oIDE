## [2026-12-11] build | Gate batches run: several submissions checked together in an oIDE-owned worktree

Card "Gate batches: check several submitted agents together on one stacked tree in an oIDE-owned worktree"
([ADR 0050](../../adr/0050-gate-batches-check-several-submissions-together-on-one.md)). `GateBatchService`
(`apps/desktop/src/main/services/gate-batch.ts`) is wired into `ChecksService`'s queue: when a gate run is next, the
planner may take it with the project's other waiting gate runs. Members are stacked with `GitService.stackForBatch`
(fixers, person-gated diffs and conflicting members left out) and every check runs once in
`<userData>/gate-batches/<projectId>` (a `LandingChecksService` with its own folder and the new `all` option). Passed:
each member's run ends with the batch's rows, `batch`, its own fingerprint and output. Failed or no answer: each
member runs alone, and nothing reaches a builder from the batch. A member that changes stops the batch; the others are
batched again. History `gate-batch:history:<projectId>`; telemetry `gate_batch`. Pages:
[verification](../pages/verification.md#gate-batches), [git-worktrees](../pages/git-worktrees.md#the-gate-batch-worktree),
[telemetry](../pages/telemetry.md).
