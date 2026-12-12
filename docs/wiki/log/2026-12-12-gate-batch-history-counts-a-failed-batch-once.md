## [2026-12-12] build | Gate batch history counts a failed batch once, not its hunt

The planner's member failure rate (`memberFailureRate` over `gate-batch:history:<projectId>`) counted a failed batch and
then everything its hunt checked: the parts that passed and every member's own run, the culprit's failing run included.
Those parts are not random samples (they were chosen because they hold the failure), so one culprit in 10 read as about
20 %, the "no batches" row, and a young project stopped batching (soak seed 63: 11-12 runs for 10 submissions, invariant
`batches-save-runs`).

Now `GateBatchService.noteOutcome` skips a run alone whose agent is still in a hunt (ChecksService passes the agent id),
and a hunt group that passes is not noted either. The failed batch stays one outcome. Pages:
[verification](../pages/verification.md) (Gate batches › History) and ADR 0050 › Batch size (amended).
