## [2026-12-11] build | Gate batches: fast checks first

A gate run that may join a gate batch now first runs only its fast checks (typical duration at most 60 s; a check with
no typical duration yet is slow), alone in its own worktree. One that fails gets its answer and `check-failure` round
from that run and never joins a batch; one that passes is queued for the batch, which still runs the whole list on the
stacked tree. `ChecksRun` gains `fastOnly` and `pre` so Review can show the rows that passed alone apart from the batch's;
`checks_run` gains `fast_first`. Batching off, a fixer of a failing main, or a list that is all fast or all slow: one run
of the whole list, as before. Pages: [verification](../pages/verification.md#gate-batches),
[telemetry](../pages/telemetry.md).
